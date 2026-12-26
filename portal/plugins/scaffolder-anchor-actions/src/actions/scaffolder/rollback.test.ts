import { registerMswTestHooks } from '@backstage/backend-test-utils';
import { ScmIntegrations } from '@backstage/integration';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  config,
  mockContext,
  recordRequests,
  writes,
} from '../../__testUtils__';
import { createPreflightAction } from './preflight';
import { createRollbackAction } from './rollback';

const KC = 'https://keycloak.test';
const GF = 'https://grafana.test';
const GH = 'https://api.github.com';

const appConfig = config({
  integrations: { github: [{ host: 'github.com', token: 'gh-token-value' }] },
  anchor: {
    keycloak: { baseUrl: KC, clientSecret: 'kc-secret-value' },
    grafana: { baseUrl: GF, token: 'gf-token-value' },
    gitops: { repoUrl: 'github.com?owner=acme&repo=gitops' },
  },
});
const integrations = ScmIntegrations.fromConfig(appConfig);
const githubCredentialsProvider = {
  getCredentials: async () => ({
    token: 'gh-token-value',
    type: 'token' as const,
  }),
};
const options = {
  config: appConfig,
  integrations,
  githubCredentialsProvider,
};

const server = setupServer();
registerMswTestHooks(server);
const requests = recordRequests(server);
beforeEach(() => {
  requests.length = 0;
});

const repoUrl = 'github.com?owner=acme&repo=orders-api';
const input = {
  name: 'orders-api',
  passed: true,
  repoUrl,
  env: 'dev',
  keycloak: true,
  dashboard: true,
};
const notFound = () => new HttpResponse(null, { status: 404 });
const noContent = () => new HttpResponse(null, { status: 204 });

const unmerged = http.get(`${GH}/repos/acme/gitops/contents/*`, notFound);

/** What exists upstream, all of it marked as created by `owner`. */
function upstream(owner: string) {
  server.use(
    unmerged,
    http.get(`${GH}/repos/acme/gitops/compare/:range`, () =>
      HttpResponse.json({
        commits: [
          { commit: { message: `feat(dev): add\n\nAnchor-Task: ${owner}` } },
          { commit: { message: 'chore: bump the image tag' } },
        ],
      }),
    ),
    http.get(`${GH}/repos/acme/gitops/pulls`, () =>
      HttpResponse.json([{ number: 7 }]),
    ),
    http.patch(`${GH}/repos/acme/gitops/pulls/7`, () => HttpResponse.json({})),
    http.delete(`${GH}/repos/acme/gitops/git/refs/*`, noContent),
    http.get(`${GF}/api/dashboards/uid/orders-api`, () =>
      HttpResponse.json({ dashboard: { tags: [`task:${owner}`] } }),
    ),
    http.delete(`${GF}/api/dashboards/uid/orders-api`, () =>
      HttpResponse.json({}),
    ),
    http.post(`${KC}/realms/anchor/protocol/openid-connect/token`, () =>
      HttpResponse.json({ access_token: 'kc-token' }),
    ),
    http.get(`${KC}/admin/realms/anchor/clients`, () =>
      HttpResponse.json([
        {
          id: 'uuid-1',
          clientId: 'orders-api',
          attributes: { 'anchor.task-id': owner },
        },
      ]),
    ),
    http.delete(`${KC}/admin/realms/anchor/clients/uuid-1`, noContent),
    http.get(`${GH}/repos/acme/orders-api`, () =>
      HttpResponse.json({ topics: [`task-${owner}`] }),
    ),
    http.delete(`${GH}/repos/acme/orders-api`, noContent),
  );
}

const run = async (extra: object = {}) => {
  const mock = mockContext({ ...input, ...extra });
  const action = createRollbackAction(options);
  await action.handler({ ...mock.ctx, task: { id: 'task-1' } });
  return mock;
};
const removed = () =>
  writes(requests)
    .filter(r => !r.path.endsWith('/token'))
    .map(r => `${r.method} ${r.path}`);

describe('anchor:scaffolder:rollback', () => {
  it('removes everything this task created', async () => {
    upstream('task-1');
    await run();
    expect(removed()).toEqual([
      'PATCH /repos/acme/gitops/pulls/7',
      'DELETE /repos/acme/gitops/git/refs/heads%2Fadd-orders-api-dev',
      'DELETE /api/dashboards/uid/orders-api',
      'DELETE /admin/realms/anchor/clients/uuid-1',
      'DELETE /repos/acme/orders-api',
    ]);
  });

  it('removes nothing that another task created, and reports the repository', async () => {
    upstream('someone-else');
    await expect(run()).rejects.toThrow(
      'Check by hand, see the log above: repository',
    );
    expect(removed()).toEqual([]);
  });

  it('leaves a branch that another run also committed to', async () => {
    upstream('task-1');
    server.use(
      http.get(`${GH}/repos/acme/gitops/compare/:range`, () =>
        HttpResponse.json({
          commits: [
            { commit: { message: 'a\n\nAnchor-Task: task-1' } },
            { commit: { message: 'b\n\nAnchor-Task: task-2' } },
          ],
        }),
      ),
    );
    await run();
    expect(removed().filter(r => r.includes('gitops'))).toEqual([]);
  });

  it('removes nothing once the pull request is merged', async () => {
    upstream('task-1');
    server.use(
      http.get(`${GH}/repos/acme/gitops/contents/*`, () =>
        HttpResponse.json({ type: 'file' }),
      ),
    );
    await expect(run()).rejects.toThrow('nothing was removed');
    expect(removed()).toEqual([]);
  });

  it('refuses to run with task recovery on', async () => {
    const recovering = config({
      scaffolder: { taskRecovery: { enabled: true } },
    });
    const mock = mockContext(input);
    for (const action of [
      createRollbackAction({ ...options, config: recovering }),
      createPreflightAction({ ...options, config: recovering }),
    ]) {
      await expect(action.handler(mock.ctx)).rejects.toThrow('taskRecovery');
    }
    expect(requests).toEqual([]);
  });

  it.each([false, undefined])(
    'removes nothing when the first check did not pass (%s)',
    async passed => {
      upstream('task-1');
      await run({ passed });
      expect(requests).toEqual([]);
    },
  );

  it('removes only a dashboard with its own uid when there is no repository', async () => {
    upstream('task-1');
    const url = `${GF}/api/dashboards/uid/byo-users-1`;
    server.use(
      http.get(url, () =>
        HttpResponse.json({ dashboard: { tags: ['task:task-1'] } }),
      ),
      http.delete(url, () => HttpResponse.json({})),
    );
    const mock = mockContext({
      name: 'users',
      passed: true,
      dashboard: true,
      dashboardUid: 'byo-users-1',
    });
    await createRollbackAction(options).handler({
      ...mock.ctx,
      task: { id: 'task-1' },
    });
    expect(removed()).toEqual(['DELETE /api/dashboards/uid/byo-users-1']);
  });

  it('never deletes the GitOps repository', async () => {
    upstream('task-1');
    await expect(
      run({ repoUrl: 'github.com?owner=acme&repo=gitops' }),
    ).rejects.toThrow('Check by hand, see the log above: repository');
    expect(removed()).not.toContain('DELETE /repos/acme/gitops');
  });

  it('carries on when one removal fails, without logging secrets', async () => {
    upstream('task-1');
    server.use(
      http.delete(
        `${GF}/api/dashboards/uid/orders-api`,
        () => new HttpResponse('gf-token-value', { status: 500 }),
      ),
    );
    const mock = mockContext(input);
    const action = createRollbackAction(options);
    await expect(
      action.handler({ ...mock.ctx, task: { id: 'task-1' } }),
    ).rejects.toThrow('Check by hand, see the log above: Grafana dashboard');
    expect(removed()).toContain('DELETE /repos/acme/orders-api');
    expect(mock.logged()).not.toMatch(/token-value|secret-value/);
  });

  it('makes no calls in a dry run', async () => {
    const mock = mockContext(input, { isDryRun: true });
    await createRollbackAction(options).handler(mock.ctx);
    expect(requests).toEqual([]);
  });
});

describe('anchor:scaffolder:preflight', () => {
  const check = (extra: object = {}) =>
    createPreflightAction(options).handler(
      mockContext({ name: 'orders-api', repoUrl, ...extra }).ctx,
    );

  it('passes when nothing is in the way, writing nothing', async () => {
    server.use(
      http.get(`${GH}/repos/acme/orders-api`, notFound),
      unmerged,
      http.get(`${GH}/repos/acme/gitops/git/ref/*`, notFound),
    );
    await check({ env: 'dev' });
    expect(writes(requests)).toEqual([]);
  });

  it('passes only once per task', async () => {
    server.use(http.get(`${GH}/repos/acme/orders-api`, notFound));
    const first = mockContext({ name: 'orders-api', repoUrl });
    await createPreflightAction(options).handler(first.ctx);
    expect(first.outputs()).toEqual({ passed: true });

    const retry = mockContext({ name: 'orders-api', repoUrl });
    await expect(
      createPreflightAction(options).handler({
        ...retry.ctx,
        checkpoint: async () => 'remembered-from-the-first-attempt' as never,
      }),
    ).rejects.toThrow('cannot be retried');
    expect(retry.outputs()).toEqual({});
  });

  it.each([
    [
      'another owner',
      'github.com?owner=someone-else&repo=orders-api',
      'only be created in acme',
    ],
    [
      'a name GitHub rewrites',
      'github.com?owner=acme&repo=orders%20api',
      'not a valid repository name',
    ],
    [
      'a .git suffix',
      'github.com?owner=acme&repo=orders-api.git',
      'not a valid repository name',
    ],
  ])('refuses %s before calling GitHub', async (_what, badUrl, message) => {
    await expect(check({ repoUrl: badUrl })).rejects.toThrow(message);
    expect(requests).toEqual([]);
  });

  it('takes the allowed owners from the config, whatever the case', async () => {
    server.use(http.get(`${GH}/repos/Other-Org/orders-api`, notFound));
    const mock = mockContext({
      name: 'orders-api',
      repoUrl: 'github.com?owner=Other-Org&repo=orders-api',
    });
    await createPreflightAction({
      ...options,
      config: config({
        integrations: {
          github: [{ host: 'github.com', token: 'gh-token-value' }],
        },
        anchor: {
          repositories: { allowedOwners: ['other-org'] },
          gitops: { repoUrl: 'github.com?owner=acme&repo=gitops' },
        },
      }),
    }).handler(mock.ctx);
    expect(mock.outputs()).toEqual({ passed: true });
  });

  it('refuses a repository name that is taken', async () => {
    server.use(
      http.get(`${GH}/repos/acme/orders-api`, () => HttpResponse.json({})),
    );
    await expect(check()).rejects.toThrow('already exists');
  });

  it('refuses a team without a Keycloak group', async () => {
    server.use(
      http.post(`${KC}/realms/anchor/protocol/openid-connect/token`, () =>
        HttpResponse.json({ access_token: 'kc-token' }),
      ),
      http.get(`${KC}/admin/realms/anchor/groups`, () => HttpResponse.json([])),
    );
    await expect(check({ team: 'acme' })).rejects.toThrow('Keycloak group');
  });

  it('refuses a name that is already deployed', async () => {
    server.use(
      http.get(`${GH}/repos/acme/orders-api`, notFound),
      http.get(`${GH}/repos/acme/gitops/contents/*`, () =>
        HttpResponse.json({ type: 'file' }),
      ),
    );
    await expect(check({ env: 'dev' })).rejects.toThrow('already deployed');
  });

  it('refuses a name whose pull request is still open', async () => {
    server.use(
      http.get(`${GH}/repos/acme/orders-api`, notFound),
      unmerged,
      http.get(`${GH}/repos/acme/gitops/git/ref/*`, () =>
        HttpResponse.json({ object: { sha: 'abc' } }),
      ),
    );
    await expect(check({ env: 'dev' })).rejects.toThrow('already has a branch');
  });

  it('refuses a name that Keycloak already has', async () => {
    server.use(
      http.post(`${KC}/realms/anchor/protocol/openid-connect/token`, () =>
        HttpResponse.json({ access_token: 'kc-token' }),
      ),
      http.get(`${KC}/admin/realms/anchor/groups`, () =>
        HttpResponse.json([{ id: 'g', name: 'team-orders' }]),
      ),
      http.get(`${KC}/admin/realms/anchor/clients`, () =>
        HttpResponse.json([{ id: 'c', clientId: 'orders-api' }]),
      ),
    );
    await expect(check({ team: 'team-orders' })).rejects.toThrow(
      'already has a client',
    );
  });
});
