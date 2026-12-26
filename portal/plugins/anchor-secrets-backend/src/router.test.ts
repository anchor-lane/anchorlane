import {
  mockCredentials,
  mockErrorHandler,
  mockServices,
} from '@backstage/backend-test-utils';
import express from 'express';
import { AddressInfo } from 'net';
import { Server } from 'http';
import { createRouter } from './router';
import { SecretStatus, SecretStore, SecretTarget } from './types';
import { DEFAULT_LIMITS } from './validation';

// The first test of each file also starts the mock backend; under parallel load that can exceed 5 s.
jest.setTimeout(20_000);

const CANARY = 'canary-VALUE-9f3a1c';

class MemoryStore implements SecretStore {
  puts: { target: SecretTarget; values: Record<string, string> }[] = [];
  fail?: Error;
  async put(target: SecretTarget, values: Record<string, string>) {
    if (this.fail) throw this.fail;
    this.puts.push({ target, values });
  }
  async status(): Promise<SecretStatus> {
    return { exists: true, updatedAt: '2026-12-22T00:00:00.000Z' };
  }
}

function setup(refs: string[], store = new MemoryStore()) {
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
      store,
      platformGroup: 'platform',
      limits: DEFAULT_LIMITS,
    }),
  );
  app.use(mockErrorHandler());
  return { app, store, lines };
}

let server: Server;
async function call(
  app: express.Express,
  method: string,
  path: string,
  body?: string,
  auth = true,
) {
  server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(auth
          ? { authorization: mockCredentials.user.header('user:default/ann') }
          : {}),
      },
      body,
    });
    return { status: res.status, text: await res.text() };
  } finally {
    server.close();
  }
}
const post = (app: express.Express, path: string, values: unknown) =>
  call(app, 'POST', path, JSON.stringify({ values }));

describe('anchor-secrets router', () => {
  it('stores values for a team member and returns names only', async () => {
    const { app, store } = setup(['group:default/acme']);
    const res = await post(app, '/acme/acme-users-dev-db', {
      DB_URL: CANARY,
      A_KEY: 'x',
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({
      reference: 'acme-users-dev-db',
      keys: ['A_KEY', 'DB_URL'],
      namespace: 'byo-acme-dev',
    });
    expect(res.text).not.toContain(CANARY);
    expect(store.puts[0].values.DB_URL).toBe(CANARY);
  });

  it('uses env=prod for the namespace', async () => {
    const { app } = setup(['group:default/acme']);
    const res = await post(app, '/acme/db?env=prod', { K: 'v' });
    expect(JSON.parse(res.text).namespace).toBe('byo-acme-prod');
  });

  it('merges on request, and only where the store can', async () => {
    const plain = setup(['group:default/acme']);
    const refused = await post(plain.app, '/acme/db?mode=merge', { K: CANARY });
    expect(refused.status).toBe(400);
    expect(refused.text).toContain('cannot be changed in cloud mode');
    expect(
      (await post(plain.app, '/acme/db?mode=x', { K: CANARY })).status,
    ).toBe(400);
    expect(plain.store.puts).toEqual([]);

    const store = Object.assign(new MemoryStore(), { merge: jest.fn() });
    const { app, lines } = setup(['group:default/acme'], store);
    const res = await post(app, '/acme/db?mode=merge', { K: CANARY });
    expect(res.status).toBe(200);
    expect(store.merge).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: 'byo-acme-dev', name: 'db' }),
      { K: CANARY },
    );
    expect(store.puts).toEqual([]);
    expect(lines.join() + res.text).not.toContain(CANARY);
    const other = setup(['group:default/other'], store);
    expect(
      (await post(other.app, '/acme/db?mode=merge', { K: 'v' })).status,
    ).toBe(403);
  });

  it('is idempotent: the same request twice succeeds', async () => {
    const { app } = setup(['group:default/acme']);
    expect((await post(app, '/acme/db', { K: 'v' })).status).toBe(200);
    expect((await post(app, '/acme/db', { K: 'v' })).status).toBe(200);
  });

  it('lets the platform group write for any team', async () => {
    const { app } = setup(['group:default/platform']);
    expect((await post(app, '/other/db', { K: 'v' })).status).toBe(200);
  });

  it('refuses a non-member with 403 and does not write', async () => {
    const { app, store } = setup(['group:default/acme']);
    const res = await post(app, '/other/db', { K: CANARY });
    expect(res.status).toBe(403);
    expect(res.text).not.toContain(CANARY);
    expect(store.puts).toHaveLength(0);
  });

  it('rejects unauthenticated callers', async () => {
    const { app, store } = setup(['group:default/acme']);
    const res = await call(
      app,
      'POST',
      '/acme/db',
      JSON.stringify({ values: { K: CANARY } }),
      false,
    );
    expect(res.status).toBe(401);
    expect(store.puts).toHaveLength(0);
  });

  it.each([
    ['/Acme/db', 'uppercase team'],
    ['/-acme/db', 'leading dash'],
    ['/acme/Db_x', 'bad name'],
    [`/acme/${'a'.repeat(64)}`, 'long name'],
    ['/acme/db?env=staging', 'bad env'],
    ['/1acme/db', 'team fails allow-pattern'],
    ['/byo-acme/db', 'team starts with byo-'],
    ['/ac--me/db', 'team has double dash'],
  ])('rejects %s (%s)', async path => {
    const { app, store } = setup([
      'group:default/acme',
      'group:default/1acme',
      'group:default/Acme',
    ]);
    const res = await post(app, path, { K: CANARY });
    expect(res.status).toBe(400);
    expect(res.text).not.toContain(CANARY);
    expect(store.puts).toHaveLength(0);
  });

  it.each([
    ['bad key name', { 'bad-key': CANARY }],
    ['empty values', {}],
    ['value not a string', { K: 5 }],
    [
      'too many keys',
      Object.fromEntries(
        Array.from({ length: 51 }, (_, i) => [`K${i}`, CANARY]),
      ),
    ],
    ['too many bytes', { K: CANARY + 'x'.repeat(70000) }],
  ])('rejects invalid body: %s without echoing values', async (_n, values) => {
    const { app, store } = setup(['group:default/acme']);
    const res = await post(app, '/acme/db', values);
    expect([400, 413]).toContain(res.status);
    expect(res.text).not.toContain(CANARY);
    expect(store.puts).toHaveLength(0);
  });

  it('rejects malformed JSON without quoting it', async () => {
    const { app } = setup(['group:default/acme']);
    const res = await call(
      app,
      'POST',
      '/acme/db',
      `{"values":{"K":"${CANARY}"`,
    );
    expect(res.status).toBe(400);
    expect(res.text).not.toContain(CANARY);
  });

  it('never lets the canary reach logs, errors or responses, even when the store fails', async () => {
    const store = new MemoryStore();
    store.fail = new Error(`upstream said ${CANARY}`);
    const { app, lines } = setup(['group:default/acme'], store);
    const ok = setup(['group:default/acme']);
    const failed = await post(app, '/acme/db', { K: CANARY });
    expect(failed.status).toBe(500);
    expect(failed.text).not.toContain(CANARY);
    await post(ok.app, '/acme/db', { K: CANARY });
    await post(ok.app, '/other/db', { K: CANARY });
    await post(ok.app, '/acme/db', { 'bad-key': CANARY });
    expect([...lines, ...ok.lines].join('\n')).not.toContain(CANARY);
    expect(ok.lines.join('\n')).toContain(
      'stored secret byo-acme-dev/db (1 keys)',
    );
  });

  it('serves status without values and enforces membership', async () => {
    const { app } = setup(['group:default/acme']);
    const res = await call(app, 'GET', '/acme/db/status');
    expect(JSON.parse(res.text)).toEqual({
      exists: true,
      updatedAt: '2026-12-22T00:00:00.000Z',
    });
    expect((await call(app, 'GET', '/other/db/status')).status).toBe(403);
  });
});
