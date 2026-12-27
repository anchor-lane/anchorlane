import { InputError } from '@backstage/errors';
import { mockCredentials, mockServices } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { NotAllowedError } from '@backstage/errors';
import { ScmIntegrations } from '@backstage/integration';
import { pullSecretName } from '@internal/plugin-anchor-byo-node';
import express from 'express';
import { AddressInfo } from 'net';
import { ByoAccessService } from './byoAccess';
import { createRouter } from './router';
import { DEFAULT_LIMITS } from './validation';

jest.setTimeout(20_000);

const CANARY = 'canary-TOKEN-51c09e';

function setup(
  options: {
    sourceBranches?: any;
    refs?: string[];
    gitopsRepoUrl?: string;
    appToken?: string;
    checkGitLogin?: () => Promise<unknown>;
    writeError?: Error;
  } = {},
) {
  const lines: string[] = [];
  const sink = (...a: unknown[]) => lines.push(JSON.stringify(a));
  const logger = mockServices.logger.mock({
    info: sink,
    error: sink,
    warn: sink,
    child: () => logger,
  } as never);
  const written: any[] = [];
  const repoCredentials = { put: jest.fn(async () => ({} as never)) };
  const checkGitLogin = jest.fn(options.checkGitLogin ?? (async () => {}));
  const byoAccess = new ByoAccessService({
    cluster: {
      getTeam: async name =>
        name === 'acme'
          ? {
              name,
              gitopsRepoUrl:
                options.gitopsRepoUrl ?? 'https://gitlab.com/acme/gitops.git',
              registries: ['ghcr.io/acme', 'docker.io/acme'],
              sourceRepos: [
                'https://github.com/platform/charts.git',
                'https://gitlab.com/acme/gitops.git',
                'https://gitlab.com/acme/*',
              ],
              members: ['ann'],
            }
          : undefined,
      listTeams: async () => [],
      readSecret: async (ns, name) =>
        written.find(w => w.namespace === ns && w.name === name)?.values,
    },
    secrets: {
      write: async s => {
        if (options.writeError) throw options.writeError;
        written.push(s);
      },
      status: async t => ({
        exists: written.some(
          w => w.namespace === t.namespace && w.name === t.name,
        ),
      }),
    },
    repoCredentials,
    integrations: ScmIntegrations.fromConfig(new ConfigReader({})),
    githubCredentialsProvider: {
      getCredentials: async () => ({ type: 'app', token: options.appToken }),
    },
    checkGitLogin,
    sourceBranches: options.sourceBranches,
  });
  const app = express();
  app.use(
    createRouter({
      httpAuth: mockServices.httpAuth({
        defaultCredentials: mockCredentials.none(),
      }),
      userInfo: {
        getUserInfo: async () => ({
          userEntityRef: 'user:default/ann',
          ownershipEntityRefs: options.refs ?? ['group:default/acme'],
        }),
      },
      logger,
      store: { put: jest.fn(), status: jest.fn() },
      platformGroup: 'platform',
      limits: DEFAULT_LIMITS,
      byoAccess,
    }),
  );
  const call = async (path: string, body?: unknown, auth = true) => {
    const server = app.listen(0);
    try {
      const res = await fetch(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
        {
          method: body ? 'POST' : 'GET',
          headers: auth
            ? { authorization: mockCredentials.user.header('user:default/ann') }
            : {},
          body: body ? JSON.stringify(body) : undefined,
        },
      );
      const text = await res.text();
      expect(text).not.toContain(CANARY);
      expect(lines.join('\n')).not.toContain(CANARY);
      return { status: res.status, text };
    } finally {
      server.close();
    }
  };
  return { call, written, repoCredentials, checkGitLogin };
}

const gitops = { username: 'bot', token: CANARY };

describe('/:team/byo', () => {
  it('stores the GitOps login for the portal and for Argo CD', async () => {
    const t = setup();
    expect(JSON.parse((await t.call('/acme/byo/access')).text)).toEqual({
      team: { members: ['ann'], sources: ['https://gitlab.com/acme/*'] },
      gitops: {
        url: 'https://gitlab.com/acme/gitops.git',
        host: 'gitlab',
        access: 'missing',
      },
      registries: [
        { registry: 'ghcr.io/acme', login: false, push: false },
        { registry: 'docker.io/acme', login: false, push: false },
      ],
    });
    expect((await t.call('/acme/byo/gitops-login', gitops)).status).toBe(200);
    expect(t.written).toEqual([
      {
        namespace: 'byo-acme-build',
        name: 'gitops-write',
        team: 'acme',
        type: 'Opaque',
        values: { url: 'https://gitlab.com/acme/gitops.git', ...gitops },
      },
    ]);
    expect(t.repoCredentials.put).toHaveBeenCalledWith(
      'acme',
      { url: 'https://gitlab.com/acme/gitops.git', ...gitops },
      'user:default/ann',
    );
    expect((await t.call('/acme/byo/access')).text).toContain(
      '"access":"token"',
    );
  });

  it('stores nothing when the Git host refuses the login', async () => {
    const t = setup({
      checkGitLogin: async () => {
        throw new NotAllowedError('refused');
      },
    });
    const res = await t.call('/acme/byo/gitops-login', gitops);
    expect(res.status).toBe(403);
    expect(t.written).toEqual([]);
    expect(t.repoCredentials.put).not.toHaveBeenCalled();
  });

  it('needs no token where the GitHub App is installed', async () => {
    const t = setup({
      gitopsRepoUrl: 'https://github.com/acme/gitops.git',
      appToken: CANARY,
    });
    expect((await t.call('/acme/byo/access')).text).toContain('"access":"app"');
  });

  it('stores a registry login as a pull secret in dev and prod', async () => {
    const t = setup();
    const body = { registry: 'ghcr.io/acme', ...gitops };
    expect((await t.call('/acme/byo/registry-login', body)).status).toBe(200);
    expect(t.written.map(w => [w.namespace, w.name, w.type])).toEqual(
      ['byo-acme-dev', 'byo-acme-prod'].map(ns => [
        ns,
        pullSecretName('ghcr.io/acme'),
        'kubernetes.io/dockerconfigjson',
      ]),
    );
    expect(
      JSON.parse(t.written[0].values['.dockerconfigjson']).auths['ghcr.io']
        .password,
    ).toBe(CANARY);
    expect((await t.call('/acme/byo/access')).text).toContain(
      '{"registry":"ghcr.io/acme","login":true,"push":false}',
    );
  });

  it('refuses a registry that is not on the list', async () => {
    const t = setup();
    for (const registry of ['ghcr.io', 'evil.test', 'ghcr.io/acme/']) {
      const res = await t.call('/acme/byo/registry-login', {
        registry,
        ...gitops,
      });
      expect(res.status).toBe(400);
    }
    expect(t.written).toEqual([]);
  });

  it('refuses outsiders, anonymous calls, unknown teams and bad bodies', async () => {
    const outsider = setup({ refs: ['group:default/other'] });
    expect((await outsider.call('/acme/byo/access')).status).toBe(403);
    expect((await outsider.call('/acme/byo/gitops-login', gitops)).status).toBe(
      403,
    );
    const t = setup({ refs: ['group:default/platform'] });
    expect((await t.call('/acme/byo/access', undefined, false)).status).toBe(
      401,
    );
    expect((await t.call('/nobody/byo/access')).status).toBe(404);
    for (const body of [
      { username: 'a:b', token: CANARY },
      { username: 'a', token: `${CANARY}\n` },
      { ...gitops, password: CANARY },
      { username: 'a' },
    ]) {
      expect((await t.call('/acme/byo/gitops-login', body)).status).toBe(400);
    }
    expect(t.written).toEqual([]);
  });

  it('hides an unexpected error', async () => {
    const t = setup({ writeError: new Error(`boom ${CANARY}`) });
    const res = await t.call('/acme/byo/gitops-login', gitops);
    expect(res.status).toBe(500);
    expect(res.text).toContain('Internal error');
  });

  it('stores a push login for builds as well', async () => {
    const t = setup();
    const body = { registry: 'ghcr.io/acme', username: 'u', token: CANARY };
    await t.call('/acme/byo/registry-login', body);
    expect(t.written.map(w => w.namespace)).toEqual([
      'byo-acme-dev',
      'byo-acme-prod',
    ]);
    await t.call('/acme/byo/registry-login', { ...body, push: true });
    expect(t.written.at(-1)).toMatchObject({
      namespace: 'byo-acme-build',
      name: 'registry-logins',
      keepOthers: true,
    });
    const { registries } = JSON.parse((await t.call('/acme/byo/access')).text);
    expect(registries[0]).toEqual({
      registry: 'ghcr.io/acme',
      login: true,
      push: true,
    });
  });

  it('knows whether a source repository needs a login, and stores it', async () => {
    const url = 'https://gitlab.com/acme/users';
    const branches = {
      branches: new Map([['main', 'a']]),
      defaultBranch: 'main',
    };
    const sourceBranches = jest.fn(async (_: string, login?: any) => {
      if (login?.password !== CANARY) throw new InputError('private');
      return branches;
    });
    const t = setup({ sourceBranches });
    const source = async () =>
      JSON.parse((await t.call('/acme/byo/source', { url })).text);
    expect(await source()).toMatchObject({ login: 'missing', branches: [] });
    const login = { url, username: 'u', token: CANARY };
    expect(
      (await t.call('/acme/byo/source-login', { ...login, token: 'wrong' }))
        .status,
    ).toBe(400);
    expect(t.written).toEqual([]);
    expect((await t.call('/acme/byo/source-login', login)).status).toBe(200);
    expect(await source()).toEqual({
      url: `${url}.git`,
      login: 'stored',
      branches: ['main'],
      defaultBranch: 'main',
    });
    // Only addresses on the team's list, whoever asks.
    const other = await t.call('/acme/byo/source', {
      url: 'https://10.0.0.1/a/b',
    });
    expect(other.status).toBe(400);
    expect(other.text).toContain('not on the list');
    const stranger = setup({ refs: ['group:default/other'], sourceBranches });
    expect((await stranger.call('/acme/byo/source', { url })).status).toBe(403);
  });
});
