import { mockServices, TestDatabases } from '@backstage/backend-test-utils';
import { ConfigReader } from '@backstage/config';
import { ScmIntegrations } from '@backstage/integration';
import path from 'path';
import YAML from 'yaml';
// eslint-disable-next-line @backstage/no-relative-monorepo-imports
import { startGitServer } from '../../anchor-byo-node/src/gitServer.testutil';
import { BuildState } from './engine';
import { BuildService } from './service';
import { BuildStore } from './store';

jest.setTimeout(30_000);

const LOGIN = { username: 'bot', password: 'git-token' };
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const BUILD = `source: { repo: https://git.test/acme/users.git }
kind: service
image: ghcr.io/acme/users
`;
const VALUES = `# by hand
kind: service
image:
  repository: ghcr.io/acme/users
port: 3000 # keep
`;

describe('BuildService', () => {
  const databases = TestDatabases.create({ ids: ['SQLITE_3'] });
  let git: Awaited<ReturnType<typeof startGitServer>>;
  let service: BuildService;
  let store: BuildStore;
  let head: string;
  let time: number;
  let states: Map<string, Omit<BuildState, 'id'>>;
  let started: string[];

  beforeEach(async () => {
    git = await startGitServer(LOGIN);
    git.commit({
      'dev/users/build.yaml': BUILD,
      'dev/users/values.yaml': VALUES,
      'dev/bad/build.yaml': BUILD.replace('git.test', 'evil.test'),
      'dev/other/values.yaml': VALUES,
    });
    const db = await databases.init('SQLITE_3');
    await db.migrate.latest({
      directory: path.resolve(__dirname, '../migrations'),
    });
    store = new BuildStore(db);
    head = A;
    time = Date.parse('2026-01-01T00:00:00Z');
    states = new Map();
    started = [];
    const team = {
      name: 'acme',
      gitopsRepoUrl: git.url,
      registries: ['ghcr.io/acme'],
      sourceRepos: ['https://git.test/acme/*'],
    };
    service = new BuildService({
      cluster: {
        getTeam: async name => (name === 'acme' ? team : undefined),
        listTeams: async () => [team],
        readSecret: async (_, name) =>
          name === 'gitops-write'
            ? { username: LOGIN.username, token: LOGIN.password }
            : undefined,
      },
      engine: {
        async start({ app }) {
          const id = `${app}-${started.length + 1}`;
          started.push(id);
          states.set(id, { status: 'queued' });
          return id;
        },
        state: async (_, id) =>
          states.has(id) ? { id, ...states.get(id)! } : undefined,
        log: async (_, id, step) => `${id} ${step}`,
      },
      store,
      integrations: ScmIntegrations.fromConfig(new ConfigReader({})),
      githubCredentialsProvider: {
        getCredentials: async () => ({ type: 'app' }),
      },
      logger: mockServices.logger.mock(),
      pollSeconds: 120,
      now: () => new Date(time),
      sourceBranches: async () => ({
        branches: new Map([['main', head]]),
        defaultBranch: 'main',
      }),
    });
  });
  afterEach(() => git.close());

  const tick = async () => {
    time += 121_000;
    await service.tick();
  };
  const done = (id: string, commit: string) =>
    states.set(id, {
      status: 'succeeded',
      commit,
      tag: commit.slice(0, 12),
      digest: `sha256:${commit}`,
    });
  const show = (file: string, ref = 'trunk') =>
    git.git('show', `${ref}:${file}`);
  const values = () => YAML.parse(show('dev/users/values.yaml'));

  it('builds a new commit once, and deploys it', async () => {
    await tick();
    expect(started).toEqual(['users-1']);
    await tick();
    expect(started).toHaveLength(1);
    states.set('users-1', { status: 'running', step: 'scan' });
    await tick();
    expect((await store.list('acme', 'users'))[0]).toMatchObject({
      status: 'running',
      step: 'scan',
      commit: A,
      trigger: 'push',
    });

    done('users-1', A);
    await tick();
    expect(values()).toEqual({
      ...YAML.parse(VALUES),
      image: {
        repository: 'ghcr.io/acme/users',
        tag: 'aaaaaaaaaaaa',
        digest: `sha256:${A}`,
      },
    });
    expect(show('dev/users/values.yaml')).toContain('port: 3000 # keep');
    expect(YAML.parse(show('dev/users/config.yaml'))).toEqual({
      name: 'users',
    });
    expect(git.git('log', '-1', '--format=%s', 'trunk')).toBe(
      'feat(dev): deploy users aaaaaaaaaaaa',
    );
    expect((await store.list('acme', 'users'))[0]).toMatchObject({
      status: 'succeeded',
      step: undefined,
      deploy: 'committed',
    });

    // Our own commit in the GitOps repository starts nothing.
    await tick();
    expect(started).toHaveLength(1);
    head = B;
    await tick();
    expect(started).toEqual(['users-1', 'users-2']);
  });

  it('builds again when build.yaml changes', async () => {
    await tick();
    done('users-1', A);
    await tick();
    git.commit({ 'dev/users/build.yaml': `${BUILD}env: { MODE: x }\n` });
    await tick();
    expect(started).toEqual(['users-1', 'users-2']);
  });

  it('runs one build of a team at a time', async () => {
    git.commit({
      'dev/zeta/build.yaml': BUILD,
      'dev/zeta/values.yaml': VALUES,
    });
    await tick();
    await tick();
    expect(started).toEqual(['users-1']);
    states.set('users-1', { status: 'failed', step: 'build' });
    await tick();
    expect(started).toEqual(['users-1', 'zeta-2']);
  });

  it('does not repeat a build that failed, and deploys nothing', async () => {
    await tick();
    states.set('users-1', { status: 'failed', step: 'scan' });
    await tick();
    await tick();
    expect(started).toHaveLength(1);
    expect(values().image.tag).toBeUndefined();
    const { builds, problem } = await service.overview('acme', 'users');
    expect(problem).toBeUndefined();
    expect(builds[0]).toMatchObject({ status: 'failed', step: 'scan' });
    // By hand it can run again.
    await service.buildNow('acme', 'users', 'user:default/ann');
    expect(started).toHaveLength(2);
    await expect(
      service.buildNow('acme', 'users', 'user:default/ann'),
    ).rejects.toThrow('still running');
    expect((await store.list('acme', 'users'))[0]).toMatchObject({
      trigger: 'manual',
      requestedBy: 'user:default/ann',
    });
  });

  it('keeps a version that someone set by hand after the deployment', async () => {
    await tick();
    done('users-1', A);
    await tick();
    git.commit({ 'dev/users/values.yaml': VALUES });
    await tick();
    expect(values().image.tag).toBeUndefined();
  });

  it('proposes the version when a branch rule forbids commits', async () => {
    git.git('config', 'receive.denyCurrentBranch', 'refuse');
    const hook = `#!/bin/sh\nwhile read old new ref; do [ "$ref" != refs/heads/trunk ] || exit 1; done\n`;
    const fs = jest.requireActual('fs');
    fs.writeFileSync(path.join(git.bare, 'hooks/pre-receive'), hook, {
      mode: 0o755,
    });
    await tick();
    done('users-1', A);
    await tick();
    const branch = 'deploy-users-dev-aaaaaaaaaaaa';
    expect((await store.list('acme', 'users'))[0]).toMatchObject({
      deploy: 'proposed',
      deployNote: `Merge the branch ${branch}`,
    });
    expect(YAML.parse(show('dev/users/values.yaml', branch)).image.tag).toBe(
      'aaaaaaaaaaaa',
    );
    expect(values().image.tag).toBeUndefined();
  });

  it('marks a build that disappeared, and explains a wrong build.yaml', async () => {
    await tick();
    states.clear();
    await tick();
    expect((await store.list('acme', 'users'))[0]).toMatchObject({
      status: 'failed',
      message: 'The build disappeared before it ended',
    });
    expect((await service.overview('acme', 'bad')).problem).toMatch(
      'not on the list',
    );
    await expect(service.buildNow('acme', 'bad', 'u')).rejects.toThrow(
      'build.yaml',
    );
    await expect(service.overview('acme', 'other')).rejects.toThrow(
      'does not build',
    );
    await expect(service.overview('nobody', 'users')).rejects.toThrow(
      'no team',
    );
    await expect(
      service.log('acme', 'other', 'users-1', 'build'),
    ).rejects.toThrow('no such build');
    expect(await service.log('acme', 'users', 'users-1', 'build')).toBe(
      'users-1 build',
    );
  });
});
