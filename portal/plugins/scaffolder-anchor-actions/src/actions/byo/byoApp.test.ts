/** @jest-environment node */
import { InputError } from '@backstage/errors';
import { JsonObject } from '@backstage/types';
import {
  dockerConfig,
  loginKey,
  pullSecretName,
  readValues,
} from '@internal/plugin-anchor-byo-node';
import { http, HttpResponse, passthrough } from 'msw';
import { setupServer } from 'msw/node';
import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod/v3';
// eslint-disable-next-line @backstage/no-relative-monorepo-imports
import { startGitServer } from '../../../../anchor-byo-node/src/gitServer.testutil';
import { config, mockContext } from '../../__testUtils__';
import { createByoAddAppAction } from './addApp';
import { appShape, buildByoValues } from './app';
import { createByoCheckAppAction } from './checkApp';
import { applyChange, createByoUpdateAppAction } from './updateApp';

jest.setTimeout(30_000); // runs a real Git server

const TOKEN = 'canary-git-token';
const login = { username: 'bot', password: TOKEN };
const REGISTRY = 'ghcr.io/acme';

const app = (over: object = {}) => ({
  team: 'acme',
  name: 'users',
  description: 'Users of acme',
  system: 'system:default/shop',
  sourceUrl: 'https://git.acme.test/acme/users',
  image: { repository: 'ghcr.io/acme/users', tag: '1.0.0' },
  port: 3000,
  healthPath: '/health',
  dev: { plain: { LOG_LEVEL: 'info' }, secretKeys: ['DATABASE_URL'] },
  ...over,
});

const member = (group: string) => ({
  ref: 'user:default/ann',
  entity: {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'User',
    metadata: { name: 'ann' },
    spec: { memberOf: [group] },
  },
});

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

describe('a team’s own app', () => {
  let git: Awaited<ReturnType<typeof startGitServer>>;
  let secrets: Record<string, Record<string, string>>;
  let registries: string[];

  beforeEach(async () => {
    git = await startGitServer(login);
    git.commit({ 'README.md': 'hi', 'dev/billing/values.yaml': 'a: 1\n' });
    registries = [REGISTRY];
    secrets = {
      'byo-acme-build/gitops-write': { username: 'bot', token: TOKEN },
      'byo-acme-dev/users-env': { DATABASE_URL: 'canary-secret-value' },
    };
    server.resetHandlers(
      http.all(/^http:\/\/127\.0\.0\.1:/, () => passthrough()),
      // The real Git server behind the https addresses of two hosts.
      ...['git.acme.test', 'gitlab.com'].map(host =>
        http.all(`https://${host}/team/gitops.git/*`, async ({ request }) => {
          const url = new URL(request.url);
          const answer = await fetch(
            `${new URL(git.url).origin}${url.pathname}${url.search}`,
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
        }),
      ),
      http.head('https://ghcr.io/v2/acme/users/manifests/1.0.0', () =>
        HttpResponse.text(''),
      ),
    );
  });
  afterEach(() => git.close());

  function run(
    which: 'check' | 'add' | 'update',
    input: object,
    o: { host?: string; user?: unknown; dry?: boolean; team?: boolean } = {},
  ) {
    const options = {
      config: config({ anchor: { domain: 'example.test' } }),
      githubCredentialsProvider: {
        getCredentials: async () => ({ type: 'app' as const }),
      },
      cluster: {
        getTeam: async (name: string) =>
          name === 'acme'
            ? {
                name,
                gitopsRepoUrl: `https://${
                  o.host ?? 'git.acme.test'
                }/team/gitops.git`,
                registries,
                sourceRepos: ['https://gitlab.com/team/*'],
              }
            : undefined,
        listTeams: async () => [],
        readSecret: async (ns: string, name: string) => {
          const values = secrets[`${ns}/${name}`];
          return name === 'gitops-write' && values
            ? {
                url: `https://${o.host ?? 'git.acme.test'}/team/gitops`,
                ...values,
              }
            : values;
        },
      },
    };
    const action = {
      check: createByoCheckAppAction,
      add: createByoAddAppAction,
      update: createByoUpdateAppAction,
    }[which](options) as ReturnType<typeof createByoAddAppAction>;
    const c = mockContext(
      (which === 'update' ? input : { app: input }) as JsonObject,
      { isDryRun: o.dry },
    );
    const ctx = {
      ...c.ctx,
      user: 'user' in o ? o.user : member('acme'),
      task: { id: 'task-1' },
    } as typeof c.ctx;
    const done = (async () => action.handler(ctx))().finally(() => {
      expect(c.logged()).not.toContain('canary');
      expect(JSON.stringify(c.outputs())).not.toContain('canary');
    });
    return { ...c, done };
  }
  const show = (ref: string) => git.git('show', ref);

  it('is checked, then proposed on a branch', async () => {
    const check = run('check', app());
    await check.done;
    expect(check.outputs()).toMatchObject({
      passed: true,
      namespace: 'byo-acme-dev',
    });

    const add = run('add', check.outputs().app as object);
    await add.done;
    expect(add.outputs()).toEqual({
      branch: 'add-users',
      pullRequestUrl: '',
      appUrl: 'https://users.dev.acme.example.test',
      nextStep:
        'Merge the branch add-users in https://git.acme.test/team/gitops.git to deploy the app to dev.',
    });
    expect(
      git.git('diff', '--name-status', 'trunk', 'add-users').split('\n'),
    ).toEqual([
      'A\tdev/users/catalog-info.yaml',
      'A\tdev/users/config.yaml',
      'A\tdev/users/values.yaml',
    ]);
    expect(YAML.parse(show('add-users:dev/users/config.yaml'))).toEqual({
      name: 'users',
    });
    const values = show('add-users:dev/users/values.yaml');
    expect(values).toContain('holds: DATABASE_URL.');
    expect(YAML.parse(values)).toEqual({
      kind: 'service',
      system: 'shop',
      image: { repository: 'ghcr.io/acme/users', tag: '1.0.0' },
      port: 3000,
      probes: { livenessPath: '/health' },
      env: { LOG_LEVEL: 'info' },
      envFromSecret: ['users-env'],
      ingress: { host: 'users.dev.acme.example.test' },
    });
    expect(git.git('log', '-1', '--format=%B', 'add-users')).toBe(
      'feat(dev): add users\n\nAnchor-Task: task-1',
    );
    // A second time the name is taken.
    await expect(run('check', app()).done).rejects.toThrow(
      'already waiting to be merged',
    );
    await expect(run('add', app()).done).rejects.toThrow(
      'already waiting to be merged',
    );
  });

  it('writes the prod settings without deploying them', async () => {
    secrets[`byo-acme-dev/${pullSecretName(REGISTRY)}`] = {
      '.dockerconfigjson': dockerConfig(REGISTRY, login),
    };
    await run(
      'add',
      app({
        image: { ...app().image, registry: REGISTRY },
        prod: { plain: { LOG_LEVEL: 'warn' } },
      }),
    ).done;
    const files = git.git('ls-tree', '-r', '--name-only', 'add-users');
    expect(files).toContain('prod/users/values.yaml');
    expect(files).not.toContain('prod/users/config.yaml');
    expect(YAML.parse(show('add-users:prod/users/values.yaml'))).toMatchObject({
      env: { LOG_LEVEL: 'warn' },
      imagePullSecrets: [{ name: pullSecretName(REGISTRY) }],
      ingress: { host: 'users.acme.example.test' },
    });
  });

  it('opens a merge request, and removes the branch when that fails', async () => {
    const url =
      'https://gitlab.com/api/v4/projects/team%2Fgitops/merge_requests';
    server.use(http.post(url, () => new HttpResponse(null, { status: 403 })));
    await expect(
      run('add', app(), { host: 'gitlab.com' }).done,
    ).rejects.toThrow('GitLab did not open the pull request (HTTP 403)');
    expect(git.git('branch', '--list', 'add-users')).toBe('');

    server.use(
      http.post(url, () =>
        HttpResponse.json({
          web_url: 'https://gitlab.com/team/gitops/-/merge_requests/1',
        }),
      ),
    );
    const add = run('add', app(), { host: 'gitlab.com' });
    await add.done;
    expect(add.outputs().pullRequestUrl).toContain('/merge_requests/1');
  });

  it('refuses what cannot work, before anything is created', async () => {
    const image = app().image;
    const cases: [object, string][] = [
      [{ name: 'billing' }, 'already has an app named billing'],
      [{ team: 'other' }, 'You are not a member of team other'],
      [
        { image: { ...image, repository: 'evil.test/acme/users' } },
        'is not in a registry of this team',
      ],
      [
        { image: { ...image, registry: 'evil.test' } },
        'evil.test is not a registry of acme',
      ],
      [{ image: { ...image, registry: REGISTRY } }, 'No login is stored'],
      [{ prod: { secretKeys: ['API_KEY'] } }, 'not stored in prod: API_KEY'],
    ];
    for (const [over, message] of cases) {
      await expect(run('check', app(over)).done).rejects.toThrow(message);
    }
    delete secrets['byo-acme-build/gitops-write'];
    await expect(run('check', app()).done).rejects.toThrow(
      'no login for the GitOps repository of team acme',
    );
    expect(git.git('branch', '--format=%(refname:short)')).toBe('trunk');
  });

  it('refuses invalid input in both actions', async () => {
    const image = app().image;
    for (const over of [
      { name: 'a--b' },
      { name: '../x' },
      { team: 'byo-acme' },
      { port: 80 },
      { system: '' },
      { system: 'system:other/shop' },
      { healthPath: 'health' },
      { image: { ...image, tag: 'latest' } },
      { image: { ...image, repository: 'ghcr.io/acme/users:1.0.0' } },
      { image: { ...image, repository: 'users' } },
      { sourceUrl: 'https://me:pw@git.acme.test/x' },
      { sourceUrl: 'http://git.acme.test/x' },
      { dev: { plain: { DB_PASSWORD: 'canary' } } },
      { dev: { plain: { DB: 'postgres://u:canary@db/x' } } },
      { dev: { plain: { PORT: '3000' } } },
      { dev: { plain: { A: '1' }, secretKeys: ['A'] } },
      { dev: { storedFor: 'acme/users/prod' } },
      { extra: 1 },
    ]) {
      for (const which of ['check', 'add'] as const) {
        const failed = run(which, app(over)).done;
        await expect(failed).rejects.toThrow(InputError);
        await expect(failed).rejects.not.toThrow('canary');
      }
    }
  });

  it('is for members of the team and the platform group only', async () => {
    for (const user of [undefined, member('other')]) {
      for (const which of ['check', 'add'] as const) {
        await expect(run(which, app(), { user }).done).rejects.toThrow(
          'You are not a member of team acme',
        );
      }
    }
    await run('check', app(), { user: member('platform') }).done;
  });

  it('writes values that the chart accepts', () => {
    const chart = path.resolve(
      __dirname,
      '../../../../../../charts/anchor-app/values.schema.json',
    );
    const validate = new Ajv({ strict: false }).compile(
      JSON.parse(readFileSync(chart, 'utf8')),
    );
    const settings = { plain: { A: '1' }, secretKeys: ['B'] };
    const full = {
      image: { ...app().image, registry: REGISTRY },
      readinessPath: '/ready',
      metricsPath: '/metrics',
      dev: settings,
      prod: settings,
    };
    for (const over of [{}, full]) {
      const parsed = appShape(z).parse(app(over));
      for (const env of ['dev', 'prod'] as const) {
        validate(buildByoValues(parsed, env, 'example.test'));
        expect(validate.errors).toBeNull();
      }
    }
  });

  it('has a dry run that calls nothing', async () => {
    server.resetHandlers();
    const o = { dry: true, user: undefined };
    const check = run('check', app(), o);
    await check.done;
    const add = run('add', check.outputs().app as object, o);
    await add.done;
    expect(add.logged()).toContain('dev/users/values.yaml');
  });

  describe('built by Anchorlane', () => {
    const built = (over: object = {}, build: object = {}) =>
      app({
        image: undefined,
        sourceUrl: undefined,
        dev: { plain: { LOG_LEVEL: 'info' } },
        build: {
          source: { repo: 'https://gitlab.com/team/gitops', branch: 'trunk' },
          image: 'ghcr.io/acme/users',
          registry: REGISTRY,
          ...build,
        },
        ...over,
      });
    let pushes: string[];
    beforeEach(() => {
      pushes = [];
      const key = loginKey(REGISTRY);
      secrets['byo-acme-build/registry-logins'] = {
        [key]: dockerConfig(REGISTRY, { username: 'p', password: 'push' }),
      };
      const source = loginKey('https://gitlab.com/team/gitops');
      secrets['byo-acme-build/source-logins'] = {
        [`${source}.username`]: 'bot',
        [`${source}.password`]: TOKEN,
      };
      server.use(
        http.post(
          'https://ghcr.io/v2/acme/users/blobs/uploads/',
          ({ request }) => {
            const auth = request.headers.get('authorization') ?? '';
            pushes.push(auth);
            return auth
              ? new HttpResponse(null, {
                  status: 202,
                  headers: { location: '/v2/acme/users/blobs/uploads/1' },
                })
              : new HttpResponse(null, {
                  status: 401,
                  headers: { 'www-authenticate': 'Basic realm="x"' },
                });
          },
        ),
        http.delete('https://ghcr.io/v2/acme/users/blobs/uploads/1', () => {
          pushes.push('cancelled');
          return new HttpResponse(null, { status: 204 });
        }),
      );
    });

    it('is proposed without a version, and not deployed yet', async () => {
      const check = run('check', built());
      await check.done;
      expect(pushes).toEqual([
        '',
        expect.stringMatching(/^Basic /),
        'cancelled',
      ]);
      const add = run('add', check.outputs().app as object);
      await add.done;
      expect(add.outputs().nextStep).toMatch('start the first build');
      const branch = 'add-users';
      expect(
        git.git('diff', '--name-only', 'trunk', branch).split('\n'),
      ).toEqual([
        'dev/users/build.yaml',
        'dev/users/catalog-info.yaml',
        'dev/users/values.yaml',
      ]);
      expect(YAML.parse(show(`${branch}:dev/users/build.yaml`))).toEqual({
        source: {
          repo: 'https://gitlab.com/team/gitops',
          branch: 'trunk',
          folder: '.',
        },
        kind: 'service',
        image: 'ghcr.io/acme/users',
      });
      const values = YAML.parse(show(`${branch}:dev/users/values.yaml`));
      expect(values.image).toEqual({ repository: 'ghcr.io/acme/users' });
      expect(values.imagePullSecrets).toEqual([
        { name: pullSecretName(REGISTRY) },
      ]);
      expect(values.env).toEqual({ LOG_LEVEL: 'info' });
    });

    it('puts the settings of a frontend into its build', async () => {
      const dev = { plain: { VITE_API_URL: 'https://api.test' } };
      const add = run('add', built({ dev, prod: dev }, { kind: 'frontend' }));
      await add.done;
      const read = (file: string) =>
        YAML.parse(show(`add-users:${file}/users/build.yaml`));
      expect(read('dev').env).toEqual(dev.plain);
      expect(read('prod').env).toEqual(dev.plain);
      const values = YAML.parse(show('add-users:dev/users/values.yaml'));
      expect(values).toMatchObject({ kind: 'static', port: 8080 });
      expect(values.env).toBeUndefined();
      expect(values.probes).toBeUndefined();
    });

    it('refuses what cannot be built', async () => {
      const repo = (over: object) => ({
        source: {
          repo: 'https://gitlab.com/team/gitops',
          branch: 'trunk',
          ...over,
        },
      });
      const cases: [object, string][] = [
        [built({}, repo({ branch: 'nope' })), 'has no branch nope'],
        [built({}, repo({ repo: 'https://evil.test/a/b' })), 'not on the list'],
        [built({}, repo({ folder: '../x' })), 'source.folder'],
        [built({}, { image: 'ghcr.io/other/users' }), 'not in a registry'],
        [
          built({ dev: { secretKeys: ['A'] } }, { kind: 'frontend' }),
          'cannot keep a secret',
        ],
        [app({ image: undefined }), 'either a ready-made image or a build'],
        [built({ image: app().image }), 'either a ready-made image or a build'],
      ];
      for (const [input, message] of cases) {
        await expect(run('check', input).done).rejects.toThrow(message);
      }
      server.use(
        http.post('https://ghcr.io/v2/acme/users/blobs/uploads/', () =>
          HttpResponse.json({}, { status: 403 }),
        ),
      );
      await expect(run('check', built()).done).rejects.toThrow(
        'may not push ghcr.io/acme/users',
      );
      delete secrets['byo-acme-build/registry-logins'];
      await expect(run('check', built()).done).rejects.toThrow(
        'No login that can push',
      );
    });

    it('is updated in the file where the setting lives', async () => {
      git.commit({
        'dev/web/build.yaml': 'kind: frontend # public\nenv: { VITE_A: "1" }\n',
        'dev/web/values.yaml': 'kind: static\n',
      });
      const update = (change: object) =>
        run('update', { team: 'acme', name: 'web', change });
      const done = update({ settings: { plain: { VITE_B: 'yes' } } });
      await done.done;
      const { branch } = done.outputs();
      expect(git.git('diff', '--name-only', 'trunk', `${branch}`)).toBe(
        'dev/web/build.yaml',
      );
      expect(YAML.parse(show(`${branch}:dev/web/build.yaml`)).env).toEqual({
        VITE_A: '1',
        VITE_B: 'yes',
      });
      await expect(update({ tag: '1.0.0' }).done).rejects.toThrow(
        'sets its version',
      );
      await expect(update({ port: 3000 }).done).rejects.toThrow(
        'settings only',
      );
    });
  });

  describe('is updated', () => {
    const VALUES = `# Settings of users in dev, for the Anchorlane chart anchor-app.
# The Secret users-env was entered in the portal and holds: DATABASE_URL.
kind: service
image:
  repository: ghcr.io/acme/users
  tag: 0.9.0 # pinned by Ann
port: 3000
probes: { livenessPath: /health }

env:
  # how much to log
  LOG_LEVEL: info
  OLD: "1"
envFromSecret:
  - users-env
resources:
  limits: { memory: 256Mi }
`;
    const file = 'dev/users/values.yaml';
    const change = (over: object, more: object = {}) => ({
      team: 'acme',
      name: 'users',
      change: over,
      ...more,
    });
    const diff = (branch: string) =>
      git
        .git('diff', '-U0', 'trunk', branch)
        .split('\n')
        .filter(l => /^[+-](?![+-])/.test(l));
    beforeEach(() => git.commit({ [file]: VALUES }));

    it('changes the version and nothing else', async () => {
      const update = run('update', change({ tag: '1.0.0' }));
      await update.done;
      const branch = update.outputs().branch as string;
      expect(branch).toMatch(/^update-users-dev-[0-9a-f]{8}$/);
      expect(diff(branch)).toEqual([
        '-  tag: 0.9.0 # pinned by Ann',
        '+  tag: "1.0.0" # pinned by Ann',
      ]);
      expect(git.git('log', '-1', '--format=%B', branch)).toBe(
        'feat(dev): update users to 1.0.0\n\nAnchor-Task: task-1',
      );
      // Sent twice: the same branch.
      await expect(
        run('update', change({ tag: '1.0.0' })).done,
      ).rejects.toThrow('already has a branch');
    });

    it('changes settings, and restarts the app for new secrets', async () => {
      secrets['byo-acme-dev/users-env'].API_KEY = 'canary-2';
      secrets['byo-acme-dev/users-env'].LOG_LEVEL = 'canary-3';
      const update = run(
        'update',
        change({
          port: 3001,
          metricsPath: '/metrics',
          settings: {
            plain: { REGION: 'eu', ON: 'true' },
            secretKeys: ['API_KEY', 'LOG_LEVEL'],
            storedFor: 'acme/users/dev',
          },
          remove: ['OLD'],
        }),
      );
      await update.done;
      const text = show(`${update.outputs().branch}:${file}`);
      expect(text).toContain('holds: DATABASE_URL, API_KEY, LOG_LEVEL.');
      expect(YAML.parse(text)).toEqual({
        ...YAML.parse(VALUES),
        port: 3001,
        metrics: { path: '/metrics' },
        env: { REGION: 'eu', ON: 'true' },
        secretsUpdatedAt: expect.stringMatching(/^2\d{3}-/),
      });
    });

    it('keeps text as text for Helm, which reads YAML 1.1', async () => {
      const plain = { A: 'no', B: '1_000', LOG_LEVEL: 'yes', NO: 'on' };
      const update = run('update', change({ settings: { plain } }));
      await update.done;
      const text = show(`${update.outputs().branch}:${file}`);
      expect(YAML.parse(text, { version: '1.1' }).env).toEqual({
        ...plain,
        OLD: '1',
      });
      expect(YAML.parse(text).env).toEqual({ ...plain, OLD: '1' });
      expect(text).toContain('# how much to log');
    });

    it('is quick with a hostile file, and refuses equal keys', () => {
      const many = Array.from({ length: 9000 }, (_, i) => `k${i}:`).join('\n');
      const start = Date.now();
      readValues(many, file);
      expect(Date.now() - start).toBeLessThan(2000);
      expect(() => readValues('env: { A: 1, A: 2 }', file)).toThrow(
        'the same key twice under env',
      );
    });

    it('quotes a bare key that Helm would read as false', () => {
      const values = readValues('env:\n  no: a # why\n', file);
      const change1 = { settings: { plain: { no: 'yes' }, secretKeys: [] } };
      applyChange(values, change1, { name: 'users', now: '' });
      expect(values.toString()).toBe('env:\n  "no": "yes" # why\n');
    });

    it('describes a change safely', () => {
      const values = readValues(
        'image: { tag: "x` @someone [a](b)", digest: sha256:00 }',
        file,
      );
      expect(
        applyChange(values, { tag: '1.0.0' }, { name: 'users', now: '' }),
      ).toEqual([
        'Version: `1.0.0`',
        expect.stringContaining('Removed `image.digest`'),
      ]);
    });

    it('says in the merge request what changes, without values', async () => {
      let body = '';
      server.use(
        http.post(
          'https://gitlab.com/api/v4/projects/team%2Fgitops/merge_requests',
          async ({ request }) => {
            body = ((await request.json()) as any).description;
            return HttpResponse.json({ web_url: 'https://gitlab.com/mr/1' });
          },
        ),
      );
      const update = run(
        'update',
        change({ port: 4000, settings: { plain: { A: 'visible-value' } } }),
        { host: 'gitlab.com' },
      );
      await update.done;
      expect(update.outputs().pullRequestUrl).toBe('https://gitlab.com/mr/1');
      expect(body).toContain('- Port: `3000` → `4000`\n- Settings: A\n');
      expect(body).not.toContain('visible-value');
    });

    it('refuses what cannot work', async () => {
      const cases: [object, string][] = [
        [change({}), 'Nothing to change'],
        [change({ port: 3000 }), 'Nothing to change'],
        [change({ remove: ['NOPE'] }), 'Not a setting in values.yaml: NOPE'],
        [change({ port: 1 }, { name: 'nobody' }), 'greater than or equal'],
        [
          change({ port: 3001 }, { name: 'nobody' }),
          'has no dev/nobody/values.yaml',
        ],
        [
          change({ port: 3001 }, { env: 'prod' }),
          'has no prod/users/values.yaml',
        ],
        [
          change({ settings: { secretKeys: ['NEW'] } }),
          'not stored in dev: NEW',
        ],
        [
          change({ settings: { plain: { DB_PASSWORD: 'canary' } } }),
          'looks like a secret',
        ],
        [
          change({ settings: { storedFor: 'acme/users/prod' } }),
          'stored for another app',
        ],
        [change({ tag: 'latest' }), 'fixed version'],
        [
          change({
            settings: {
              plain: Object.fromEntries(
                Array.from({ length: 201 }, (_, i) => [`K${i}`, '1']),
              ),
            },
          }),
          'at most 200 settings',
        ],
        [
          change({ port: 3001 }, { team: 'other' }),
          'not a member of team other',
        ],
      ];
      for (const [input, message] of cases) {
        await expect(run('update', input).done).rejects.toThrow(message);
      }
      git.commit({ [file]: VALUES.replace('ghcr.io/acme', 'evil.test/acme') });
      await expect(
        run('update', change({ tag: '1.0.0' })).done,
      ).rejects.toThrow('is not in a registry of this team');
      git.commit({ [file]: 'a: [' });
      await expect(run('update', change({ port: 1025 })).done).rejects.toThrow(
        'not a valid YAML file',
      );
      expect(git.git('branch', '--format=%(refname:short)')).toBe('trunk');
    });
  });
});
