/** @jest-environment node */
import { JsonObject } from '@backstage/types';
import { ByoTeam } from '@internal/plugin-anchor-byo-node';
import { http, HttpResponse, passthrough } from 'msw';
import { setupServer } from 'msw/node';
import YAML from 'yaml';
// eslint-disable-next-line @backstage/no-relative-monorepo-imports
import { startGitServer } from '../../../../anchor-byo-node/src/gitServer.testutil';
import { config, mockContext } from '../../__testUtils__';
import {
  createByoAddTeamAction,
  createByoCheckTeamAction,
  createByoUpdateTeamAction,
} from './team';

jest.setTimeout(30_000); // runs real Git servers

const LOGIN = { username: 'x-access-token', password: 'app-token' };
const CONFIG = 'https://github.com/platform/config';
const FILE = `name: acme
members: [ann]
gitopsRepoURL: https://github.com/acme/gitops.git
sourcePatterns: [https://gitlab.com/acme/*]
registries: [ghcr.io/acme]
`;

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

describe('teams', () => {
  let platform: Awaited<ReturnType<typeof startGitServer>>;
  let old: typeof platform;
  let fresh: typeof platform;
  let teams: ByoTeam[];
  let pulls: any[];

  beforeEach(async () => {
    [platform, old, fresh] = await Promise.all(
      [1, 2, 3].map(() => startGitServer(LOGIN)),
    );
    // Larger than a team's repository may be.
    platform.commit({ 'teams/acme.yaml': FILE, 'big.bin': 'x'.repeat(3e6) });
    old.commit({ 'dev/users/config.yaml': 'name: users\n' });
    fresh.commit({ 'README.md': 'hi' });
    pulls = [];
    teams = [
      {
        name: 'acme',
        gitopsRepoUrl: 'https://github.com/acme/gitops.git',
        registries: ['ghcr.io/acme'],
        sourceRepos: [],
      },
    ];
    const at = (from: string, to: string) =>
      http.all(`https://github.com/${from}/*`, async ({ request }) => {
        const url = new URL(request.url);
        const answer = await fetch(
          `${to}${url.pathname.slice(
            `/${from}`.length +
              (url.pathname.includes('.git/') && !from.endsWith('.git')
                ? 4
                : 0),
          )}${url.search}`,
          {
            method: request.method,
            headers: Object.fromEntries(request.headers),
            body:
              request.method === 'POST'
                ? await request.arrayBuffer()
                : undefined,
          },
        );
        return new HttpResponse(await answer.arrayBuffer(), {
          status: answer.status,
          headers: answer.headers,
        });
      });
    server.resetHandlers(
      http.all(/^http:\/\/127\.0\.0\.1:/, () => passthrough()),
      at('platform/config', platform.url),
      at('platform/gitops', old.url),
      at('acme/gitops.git', old.url),
      at('acme/new.git', fresh.url),
      http.post(
        'https://api.github.com/repos/platform/config/pulls',
        async r => {
          pulls.push(await r.request.json());
          return HttpResponse.json({ html_url: 'https://github.com/pr/1' });
        },
      ),
    );
  });
  afterEach(() => Promise.all([platform, old, fresh].map(s => s.close())));

  function run(
    which: 'check' | 'add' | 'update',
    input: object,
    group = 'acme',
  ) {
    const action = {
      check: createByoCheckTeamAction,
      add: createByoAddTeamAction,
      update: createByoUpdateTeamAction,
    }[which]({
      config: config({
        anchor: {
          byo: { configRepo: CONFIG },
          gitops: { repoUrl: 'github.com?owner=platform&repo=gitops' },
        },
      }),
      githubCredentialsProvider: {
        getCredentials: async () => ({
          type: 'app' as const,
          token: LOGIN.password,
        }),
      },
      cluster: {
        getTeam: async name => teams.find(t => t.name === name),
        listTeams: async () => teams,
        readSecret: async () => undefined,
      },
    }) as ReturnType<typeof createByoCheckTeamAction>;
    const c = mockContext(input as JsonObject);
    const ctx = {
      ...c.ctx,
      task: { id: 'task-123456' },
      user: {
        ref: 'user:default/ann',
        entity: {
          apiVersion: 'backstage.io/v1alpha1',
          kind: 'User',
          metadata: { name: 'ann' },
          spec: { memberOf: [group] },
        },
      },
    };
    return {
      done: action.handler(ctx as any),
      outputs: () => c.outputs() as Record<string, any>,
    };
  }

  const request = (over: object = {}) => ({
    name: 'shop',
    description: 'The shop',
    members: ['user:default/ann'],
    sources: ['https://bitbucket.org/shop'],
    registries: ['docker.io/shop'],
    gitopsRepoUrl: 'https://github.com/acme/new',
    ...over,
  });

  it('proposes a team, whoever asks', async () => {
    const check = run('check', request(), 'nobody');
    await check.done;
    expect(check.outputs().createRepoUrl).toBe('');
    const add = run('add', { team: check.outputs().team }, 'nobody');
    await add.done;
    expect(add.outputs().pullRequestUrl).toBe('https://github.com/pr/1');
    expect(platform.git('diff', '--name-only', 'trunk', 'team-shop')).toBe(
      'teams/shop.yaml',
    );
    expect(
      YAML.parse(platform.git('show', 'team-shop:teams/shop.yaml')),
    ).toEqual({
      name: 'shop',
      description: 'The shop',
      members: ['ann'],
      gitopsRepoURL: 'https://github.com/acme/new.git',
      sourcePatterns: ['https://bitbucket.org/shop/*'],
      registries: ['docker.io/shop'],
      quota: 'small',
    });
    expect(pulls[0]).toMatchObject({
      title: 'Set up team shop',
      base: 'trunk',
    });
    expect(pulls[0].body).toContain(
      'user:default/ann asks for the team **shop**',
    );
    expect(pulls[0].body).toContain('`*.shop.anchor.localtest.me`');
    // Asked again while it waits.
    await expect(run('check', request()).done).rejects.toThrow(
      'already waiting',
    );
  });

  it('names the repository that is created for a team without one', async () => {
    const check = run('check', request({ gitopsRepoUrl: '' }));
    await check.done;
    expect(check.outputs().createRepoUrl).toMatch(
      /\?owner=platform&repo=shop-gitops$/,
    );
    expect(check.outputs().team.gitopsRepoURL).toMatch(/\/shop-gitops\.git$/);
  });

  it('refuses what cannot work', async () => {
    const cases: [object, string][] = [
      [{ name: 'acme' }, 'There is a team acme already'],
      [{ name: 'platform' }, 'belongs to the platform'],
      [{ members: [] }, 'needs a member'],
      [{ sources: [] }, 'where the code'],
      [{ registries: [] }, 'where the images'],
      [{ registries: ['ghcr.io'] }, 'shared by everyone'],
      [{ gitopsRepoUrl: 'https://github.com/acme/gitops' }, 'of team acme'],
      [{ gitopsRepoUrl: CONFIG }, 'belongs to the platform'],
      [{ sources: ['https://*.test/a'] }, 'is not an'],
      [{ sources: ['https://169.254.169.254/latest'] }, 'not a public address'],
      [{ sources: ['https://argocd-server.argocd.svc/x'] }, 'not a public'],
      [{ sources: ['https://argocd-server/x'] }, 'not a public address'],
      [{ name: 'keycloak' }, 'belongs to the platform'],
      [{ name: 'dev' }, 'belongs to the platform'],
      [{ name: 'users' }, 'A service named users'],
      [{ registries: ['ghcr.io:443'] }, 'shared by everyone'],
      [{ registries: ['index.docker.io'] }, 'shared by everyone'],
      [{ description: 'a\nb' }, 'must be one line'],
      [
        { gitopsRepoUrl: 'https://github.com/platform/gitops' },
        'can only use https://github.com/platform/shop-gitops.git',
      ],
    ];
    for (const [over, message] of cases) {
      await expect(run('check', request(over)).done).rejects.toThrow(message);
    }
    // The second action does not trust the first.
    await expect(
      run('add', {
        team: {
          name: 'platform',
          members: ['ann'],
          gitopsRepoURL: 'https://github.com/a/b.git',
          sourcePatterns: ['https://github.com/a/*'],
          registries: ['ghcr.io/a'],
        },
      }).done,
    ).rejects.toThrow('belongs to the platform');
    expect(pulls).toEqual([]);
  });

  it('changes a team for its members only', async () => {
    const update = (over: object, group?: string) =>
      run('update', { team: 'acme', ...over }, group);
    await update({
      addRegistries: ['docker.io/acme'],
      removeRegistries: ['ghcr.io/acme'],
      addSources: ['https://bitbucket.org/acme'],
    }).done;
    const [branch] = platform
      .git('branch', '--format=%(refname:short)')
      .split('\n')
      .filter(b => b.startsWith('team-acme-'));
    expect(
      YAML.parse(platform.git('show', `${branch}:teams/acme.yaml`)),
    ).toEqual({
      ...YAML.parse(FILE),
      registries: ['docker.io/acme'],
      sourcePatterns: [
        'https://gitlab.com/acme/*',
        'https://bitbucket.org/acme/*',
      ],
    });
    await expect(update({ description: 'x' }, 'other').done).rejects.toThrow(
      'not a member',
    );
    await expect(update({}).done).rejects.toThrow('Nothing to change');
  });

  it('moves the settings only when no app would be lost', async () => {
    const move = () =>
      run('update', {
        team: 'acme',
        gitopsRepoUrl: 'https://github.com/acme/new',
      });
    await expect(move().done).rejects.toThrow('Missing: dev/users/config.yaml');
    // A copy that Argo CD would not deploy.
    fresh.commit({ 'dev/users/values.yaml': 'a: 1\n' });
    await expect(move().done).rejects.toThrow('Missing: dev/users/config.yaml');
    fresh.commit({ 'dev/users/config.yaml': 'name: users\n' });
    await move().done;
    expect(pulls[0].body).toContain(
      '`https://github.com/acme/gitops.git` → `https://github.com/acme/new.git`',
    );
  });

  it('warns when it cannot check the new place', async () => {
    await run('update', {
      team: 'acme',
      gitopsRepoUrl: 'https://git.test/acme/gitops',
    }).done;
    expect(pulls[0].body).toContain('**Not checked:**');
    expect(pulls[0].body).toContain('`dev/users/config.yaml`');
  });
});
