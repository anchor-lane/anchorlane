import {
  mockCredentials,
  mockErrorHandler,
  mockServices,
} from '@backstage/backend-test-utils';
import express from 'express';
import { AddressInfo } from 'net';
import { createRouter } from './router';
import {
  ArgocdRepoBackend,
  RepoCredentialRecord,
  RepoCredentialService,
  RepoSecretData,
} from './repoCredentials';
import { repoSecretName } from '@internal/plugin-anchor-byo-node';
import { DEFAULT_LIMITS } from './validation';

// The first test of each file also starts the mock backend; under parallel load that can exceed 5 s.
jest.setTimeout(20_000);

const CANARY_TOKEN = 'canary-TOKEN-7c1e44';
const CANARY_KEY =
  '-----BEGIN OPENSSH PRIVATE KEY-----\ncanary-KEY-b81d02\n-----END OPENSSH PRIVATE KEY-----';
const HTTPS = 'https://github.com/acme/app.git';
const SSH = 'git@github.com:acme/app.git';
// A URL canary: must never appear in a response, error or log line.
const CANARY_URL = 'https://github.com/acme/canary-url-5e2a91';

class FakeBackend implements ArgocdRepoBackend {
  projects: Record<string, string[]> = {
    'byo-acme': ['https://github.com/acme/*', 'git@github.com:acme/*'],
  };
  knownHosts = 'github.com ssh-ed25519 AAAA\n';
  writes: RepoSecretData[] = [];
  deletes: string[] = [];
  /** Per-team index, as the per-team ConfigMaps would hold it. */
  indexes = new Map<string, Record<string, RepoCredentialRecord>>();
  writeError?: Error;
  deleteError?: Error;
  deleteResult = true;
  indexError?: Error;
  indexUpdates = 0;
  async getSourceRepos(p: string) {
    return this.projects[p];
  }
  async getKnownHosts() {
    return this.knownHosts;
  }
  async writeRepoSecret(s: RepoSecretData) {
    if (this.writeError) throw this.writeError;
    this.writes.push(s);
  }
  async deleteRepoSecret(n: string) {
    if (this.deleteError) throw this.deleteError;
    this.deletes.push(n);
    return this.deleteResult;
  }
  async readIndex(team: string) {
    return { ...(this.indexes.get(team) ?? {}) };
  }
  async updateIndex(
    team: string,
    mutate: (e: Record<string, RepoCredentialRecord>) => void,
  ) {
    this.indexUpdates++;
    if (this.indexError) throw this.indexError;
    const e = await this.readIndex(team);
    mutate(e);
    if (Object.keys(e).length) this.indexes.set(team, e);
    else this.indexes.delete(team);
  }
  get index() {
    return this.indexes.get('acme') ?? {};
  }
}

function setup(
  refs: string[],
  backend = new FakeBackend(),
  maxPerTeam?: number,
) {
  const lines: string[] = [];
  const sink = (...a: unknown[]) =>
    lines.push(a.map(x => JSON.stringify(x)).join(' '));
  const logger = mockServices.logger.mock({
    info: sink,
    error: sink,
    warn: sink,
    debug: sink,
    child: () => logger,
  } as never);
  const app = express();
  app.use(
    createRouter({
      httpAuth: mockServices.httpAuth({
        defaultCredentials: mockCredentials.none(),
      }),
      userInfo: {
        getUserInfo: async () => ({
          userEntityRef: 'user:default/ann',
          ownershipEntityRefs: refs,
        }),
      },
      logger,
      store: {
        put: async () => undefined,
        status: async () => ({ exists: false }),
      },
      platformGroup: 'platform',
      limits: DEFAULT_LIMITS,
      repoCredentials: new RepoCredentialService(backend, maxPerTeam),
    }),
  );
  app.use(mockErrorHandler());
  return { app, backend, lines };
}

async function call(
  app: express.Express,
  method: string,
  path: string,
  body?: unknown,
) {
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: mockCredentials.user.header('user:default/ann'),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  } finally {
    server.close();
  }
}
const post = (app: express.Express, body: unknown, team = 'acme') =>
  call(app, 'POST', `/${team}/repo-credentials`, body);

const status = (app: express.Express, url: string, team = 'acme') =>
  call(app, 'POST', `/${team}/repo-credentials/status`, { url });
const del = (app: express.Express, body: unknown, team = 'acme') =>
  call(
    app,
    'DELETE',
    `/${team}/repo-credentials`,
    typeof body === 'string' && body.startsWith('{') ? body : { url: body },
  );

const member = ['group:default/acme'];
const httpsBody = { url: HTTPS, username: 'ci-bot', token: CANARY_TOKEN };
const platform = ['group:default/platform'];

describe('POST /:team/repo-credentials', () => {
  it('refuses a non-member', async () => {
    const { app, backend } = setup(['group:default/other']);
    const res = await post(app, httpsBody);
    expect(res.status).toBe(403);
    expect(backend.writes).toHaveLength(0);
  });

  it('lets the platform group write for any team', async () => {
    const { app } = setup(['group:default/platform']);
    expect((await post(app, httpsBody)).status).toBe(200);
  });

  it('stores an https credential with exactly the specified fields', async () => {
    const { app, backend } = setup(member);
    const res = await post(app, httpsBody);
    expect(res.status).toBe(200);
    const name = repoSecretName('acme', HTTPS);
    expect(JSON.parse(res.text)).toEqual({
      reference: name,
      namespace: 'argocd',
      project: 'byo-acme',
    });
    expect(res.text).not.toContain(CANARY_TOKEN);
    expect(backend.writes).toEqual([
      expect.objectContaining({
        name,
        team: 'acme',
        project: 'byo-acme',
        url: HTTPS,
        username: 'ci-bot',
        password: CANARY_TOKEN,
        sshPrivateKey: undefined,
      }),
    ]);
  });

  it('updates the index without any value', async () => {
    const { app, backend } = setup(member);
    await post(app, httpsBody);
    const entry = backend.index[repoSecretName('acme', HTTPS)];
    expect(entry).toMatchObject({
      team: 'acme',
      url: HTTPS,
      updatedBy: 'user:default/ann',
    });
    expect(Object.keys(entry).sort()).toEqual([
      'team',
      'updatedAt',
      'updatedBy',
      'url',
    ]);
    expect(JSON.stringify(backend.index)).not.toContain(CANARY_TOKEN);
  });

  it('stores an SSH credential when the host is known', async () => {
    const { app, backend } = setup(member);
    const res = await post(app, { url: SSH, sshPrivateKey: CANARY_KEY });
    expect(res.status).toBe(200);
    expect(backend.writes[0]).toMatchObject({
      sshPrivateKey: CANARY_KEY,
      username: undefined,
      password: undefined,
    });
    expect(res.text).not.toContain('canary-KEY');
  });

  it('rejects an SSH host Argo CD does not know', async () => {
    const backend = new FakeBackend();
    backend.knownHosts = 'gitlab.com ssh-ed25519 AAAA\n';
    const { app } = setup(member, backend);
    const res = await post(app, { url: SSH, sshPrivateKey: CANARY_KEY });
    expect(res.status).toBe(400);
    expect(res.text).toContain(
      'Host key for github.com is not known to Argo CD; ask the platform team to add it',
    );
    expect(backend.writes).toHaveLength(0);
  });

  it('403s a URL outside sourceRepos and 404s an unonboarded team', async () => {
    const { app, backend } = setup(member);
    const out = await post(app, {
      ...httpsBody,
      url: 'https://github.com/evil/app',
    });
    expect(out.status).toBe(403);
    expect(out.text).toContain('URL is not allowed for team acme');
    expect(backend.writes).toHaveLength(0);
    backend.projects = {};
    const missing = await post(app, httpsBody);
    expect(missing.status).toBe(404);
    expect(missing.text).toContain(
      'team not onboarded'.replace('team', 'Team'),
    );
  });

  it('maps a refused replace to 409', async () => {
    const backend = new FakeBackend();
    backend.writeError = Object.assign(new Error(`denied ${CANARY_TOKEN}`), {
      code: 409,
    });
    const { app, lines } = setup(member, backend);
    const res = await post(app, httpsBody);
    expect(res.status).toBe(409);
    expect(res.text).toContain('not managed by anchor-secrets');
    expect(res.text).not.toContain(CANARY_TOKEN);
    expect(lines.join('\n')).not.toContain(CANARY_TOKEN);
  });

  it.each([
    [
      'userinfo in URL',
      { url: 'https://u:p@github.com/acme/app', username: 'a', token: 'b' },
    ],
    ['unknown key', { ...httpsBody, extra: 1 }],
    ['password key', { ...httpsBody, password: CANARY_TOKEN }],
    ['https without username', { url: HTTPS, token: CANARY_TOKEN }],
    [
      'https with ssh key',
      { url: HTTPS, username: 'a', sshPrivateKey: CANARY_KEY },
    ],
    ['both token and key', { ...httpsBody, sshPrivateKey: CANARY_KEY }],
    ['ssh with token', { url: SSH, username: 'a', token: CANARY_TOKEN }],
    ['non-key ssh value', { url: SSH, sshPrivateKey: CANARY_TOKEN }],
    ['no credential', { url: HTTPS }],
  ])('rejects %s with 400 and no write', async (_n, body) => {
    const { app, backend } = setup(member);
    const res = await post(app, body);
    expect(res.status).toBe(400);
    expect(res.text).not.toContain(CANARY_TOKEN);
    expect(res.text).not.toContain('u:p@');
    expect(backend.writes).toHaveLength(0);
  });

  it('is not swallowed by /:team/:name and rejects bad teams', async () => {
    const { app } = setup(member);
    expect((await post(app, httpsBody, 'byo-acme')).status).toBe(400);
  });

  it('never lets canaries reach logs, responses or errors', async () => {
    const failing = new FakeBackend();
    failing.writeError = new Error(`boom ${CANARY_TOKEN} ${CANARY_KEY}`);
    const bad = setup(member, failing);
    const ok = setup(member);
    const results = [
      await post(bad.app, httpsBody),
      await post(ok.app, httpsBody),
      await post(ok.app, { url: SSH, sshPrivateKey: CANARY_KEY }),
      await post(ok.app, { ...httpsBody, password: CANARY_TOKEN }),
      await post(ok.app, `{"url":"${CANARY_TOKEN}"`),
      await post(ok.app, {
        ...httpsBody,
        url: CANARY_URL.replace('github.com', 'evil.example'),
      }),
      await post(ok.app, { ...httpsBody, url: `${CANARY_URL}/..` }),
      await post(ok.app, {
        ...httpsBody,
        url: CANARY_URL.replace('https://', 'https://u:p@'),
      }),
      await post(ok.app, {
        ...httpsBody,
        url: CANARY_URL.replace('https://', 'ssh://deploy@'),
      }),
      await post(bad.app, { ...httpsBody, url: CANARY_URL }),
      await status(ok.app, CANARY_URL),
      await status(ok.app, `${CANARY_URL}/%2e%2e`),
      await status(ok.app, CANARY_URL.replace('github.com', 'evil.example')),
      await del(ok.app, CANARY_URL),
      await del(bad.app, CANARY_URL),
      await post(ok.app, `{"url":"${CANARY_URL}"`),
      await del(ok.app, `{"url":"${CANARY_URL}"`),
      await call(
        ok.app,
        'GET',
        `/acme/repo-credentials/status?url=${encodeURIComponent(CANARY_URL)}`,
      ),
    ];
    expect(results[0].status).toBe(500);
    const all = [...results.map(r => r.text), ...bad.lines, ...ok.lines].join(
      '\n',
    );
    expect(all).not.toContain(CANARY_TOKEN);
    expect(all).not.toContain('canary-KEY');
    expect(all).not.toContain('canary-url');
    expect(JSON.stringify(ok.backend.index)).not.toContain('canary-TOKEN');
  });
});

describe('repo credential cap (M2)', () => {
  const fill = (backend: FakeBackend, n: number) => {
    const entries: Record<string, RepoCredentialRecord> = {};
    for (let i = 0; i < n; i++) {
      entries[`anchor-repo-acme-${String(i).padStart(10, '0')}`] = {
        team: 'acme',
        url: `https://github.com/acme/r${i}`,
        updatedAt: 't',
        updatedBy: 'x',
      };
    }
    backend.indexes.set('acme', entries);
  };

  it('refuses a new name at the cap with 409 and writes nothing', async () => {
    const backend = new FakeBackend();
    fill(backend, 3);
    const { app } = setup(member, backend, 3);
    const res = await post(app, httpsBody);
    expect(res.status).toBe(409);
    expect(res.text).toContain(
      'Team acme already has 3 repository credentials',
    );
    expect(backend.writes).toHaveLength(0);
    expect(backend.indexUpdates).toBe(0);
  });

  it('allows replacing an existing entry at the cap', async () => {
    const backend = new FakeBackend();
    fill(backend, 2);
    backend.indexes.get('acme')![repoSecretName('acme', HTTPS)] = {
      team: 'acme',
      url: HTTPS,
      updatedAt: 'old',
      updatedBy: 'x',
    };
    const { app } = setup(member, backend, 3);
    expect((await post(app, httpsBody)).status).toBe(200);
    expect(backend.writes).toHaveLength(1);
    expect(Object.keys(backend.index)).toHaveLength(3);
  });

  it('allows a new name below the cap, and defaults to 20', async () => {
    const backend = new FakeBackend();
    fill(backend, 19);
    const { app } = setup(member, backend);
    expect((await post(app, httpsBody)).status).toBe(200);
    expect(
      (await post(app, { ...httpsBody, url: 'https://github.com/acme/x2' }))
        .status,
    ).toBe(409);
  });

  it('counts per team', async () => {
    const backend = new FakeBackend();
    fill(backend, 3);
    backend.projects['byo-other'] = ['https://github.com/other/*'];
    const { app } = setup(['group:default/other'], backend, 3);
    const res = await post(
      app,
      { ...httpsBody, url: 'https://github.com/other/app' },
      'other',
    );
    expect(res.status).toBe(200);
    expect(backend.indexes.get('other')).toBeDefined();
  });
});

describe('index failure (L4)', () => {
  it('returns 503 with the retry message when the index update fails after the Secret', async () => {
    const backend = new FakeBackend();
    backend.indexError = Object.assign(new Error(`conflict ${CANARY_URL}`), {
      code: 409,
    });
    const { app, lines } = setup(member, backend);
    const res = await post(app, httpsBody);
    expect(res.status).toBe(503);
    expect(res.text).toContain(
      'Credential stored but the index update failed; retry the request',
    );
    expect(backend.writes).toHaveLength(1);
    expect(res.text + lines.join('\n')).not.toContain('canary-url');
    // retry is idempotent
    backend.indexError = undefined;
    expect((await post(app, httpsBody)).status).toBe(200);
    expect(backend.writes).toHaveLength(2);
    expect(Object.keys(backend.index)).toHaveLength(1);
  });
});

describe('URL rules', () => {
  it('maps case variants to one Secret and one index entry', async () => {
    const { app, backend } = setup(member);
    await post(app, httpsBody);
    await post(app, { ...httpsBody, url: 'HTTPS://GitHub.com/ACME/App' });
    expect(new Set(backend.writes.map(w => w.name)).size).toBe(1);
    expect(Object.keys(backend.index)).toHaveLength(1);
  });

  it.each([
    'https://github.com/acme/../evil',
    'https://github.com/acme/%2e%2e/evil',
    'https://github.com/acme%2Fevil',
    'https://github.com/acme/app/',
    'https://*.com/acme/app',
    'https://github.com/acme/ap p',
    'https://github.com/acme/app\u0007',
    'ssh://deploy@github.com/acme/app',
  ])('rejects %j with 400 and no write', async url => {
    const { app, backend } = setup(member);
    const res = await post(app, { ...httpsBody, url });
    expect(res.status).toBe(400);
    expect(backend.writes).toHaveLength(0);
  });

  it('requires the SSH user git', async () => {
    const { app, backend } = setup(member);
    for (const url of [
      'deploy@github.com:acme/app',
      'ssh://deploy@github.com/acme/app',
    ]) {
      const res = await post(app, { url, sshPrivateKey: CANARY_KEY });
      expect(res.status).toBe(400);
      expect(res.text).toContain('must use the user');
    }
    expect(backend.writes).toHaveLength(0);
    expect(
      (
        await post(app, {
          url: 'ssh://git@github.com/acme/app',
          sshPrivateKey: CANARY_KEY,
        })
      ).status,
    ).toBe(200);
  });

  it('applies deny entries (case-insensitively) before writing', async () => {
    const backend = new FakeBackend();
    backend.projects['byo-acme'] = [
      'https://github.com/acme/*',
      '!https://github.com/ACME/secret',
    ];
    const { app } = setup(member, backend);
    expect(
      (await post(app, { ...httpsBody, url: 'https://github.com/acme/secret' }))
        .status,
    ).toBe(403);
    expect(
      (await post(app, { ...httpsBody, url: 'https://github.com/acme/ok' }))
        .status,
    ).toBe(200);
  });
});

describe('POST /:team/repo-credentials/status (L6)', () => {
  it('reports from the team index and enforces membership', async () => {
    const { app } = setup(member);
    expect(JSON.parse((await status(app, HTTPS)).text)).toEqual({
      exists: false,
    });
    await post(app, httpsBody);
    const s = JSON.parse(
      (await status(app, 'https://github.com/acme/app')).text,
    );
    expect(s).toMatchObject({
      exists: true,
      reference: repoSecretName('acme', HTTPS),
    });
    expect(typeof s.updatedAt).toBe('string');
    expect((await status(app, HTTPS, 'other')).status).toBe(403);
    expect(
      (await call(app, 'POST', '/acme/repo-credentials/status', {})).status,
    ).toBe(400);
    expect(
      (await call(app, 'POST', '/acme/repo-credentials/status', 'nope')).status,
    ).toBe(400);
    expect((await status(app, 'https://github.com/acme/../x')).status).toBe(
      400,
    );
  });

  it('has no GET variant', async () => {
    const { app } = setup(member);
    const res = await call(
      app,
      'GET',
      `/acme/repo-credentials/status?url=${encodeURIComponent(HTTPS)}`,
    );
    expect(res.status).toBe(404);
  });
});

describe('DELETE /:team/repo-credentials (L5)', () => {
  it('is platform-only: team members get 403', async () => {
    const { app, backend } = setup(member);
    const res = await del(app, HTTPS);
    expect(res.status).toBe(403);
    expect(res.text).toContain('Only the platform team');
    expect(backend.deletes).toHaveLength(0);
  });

  it('deletes the Secret by name and removes the index entry', async () => {
    const { app, backend } = setup(platform);
    const name = repoSecretName('acme', HTTPS);
    await post(app, httpsBody);
    await post(app, { ...httpsBody, url: 'https://github.com/acme/other' });
    const res = await del(app, HTTPS);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ reference: name, deleted: true });
    expect(backend.deletes).toEqual([name]);
    expect(Object.keys(backend.index)).not.toContain(name);
    expect(Object.keys(backend.index)).toHaveLength(1);
  });

  it('removes the index when the last entry goes', async () => {
    const { app, backend } = setup(platform);
    await post(app, httpsBody);
    await del(app, HTTPS);
    expect(backend.indexes.has('acme')).toBe(false);
  });

  it('is idempotent: a missing Secret gives deleted:false, still 200', async () => {
    const backend = new FakeBackend();
    backend.deleteResult = false;
    const { app } = setup(platform, backend);
    const res = await del(app, HTTPS);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toMatchObject({ deleted: false });
  });

  it('maps an admission denial to 409', async () => {
    const backend = new FakeBackend();
    backend.deleteError = Object.assign(new Error('x'), { code: 409 });
    const { app } = setup(platform, backend);
    const res = await del(app, HTTPS);
    expect(res.status).toBe(409);
    expect(res.text).toContain('Secret is not managed by anchor-secrets');
  });

  it('returns 503 when the index update fails after the delete', async () => {
    const backend = new FakeBackend();
    backend.indexError = new Error('x');
    const { app } = setup(platform, backend);
    const res = await del(app, HTTPS);
    expect(res.status).toBe(503);
    expect(res.text).toContain(
      'Credential deleted but the index update failed; retry the request',
    );
  });

  it('validates the body and the URL', async () => {
    const { app, backend } = setup(platform);
    expect(
      (await call(app, 'DELETE', '/acme/repo-credentials', {})).status,
    ).toBe(400);
    expect(
      (await call(app, 'DELETE', '/acme/repo-credentials', 'nope')).status,
    ).toBe(400);
    expect((await del(app, 'https://github.com/acme/../x')).status).toBe(400);
    expect((await del(app, 'https://u:p@github.com/acme/x')).status).toBe(400);
    expect(backend.deletes).toHaveLength(0);
  });
});
