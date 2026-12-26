import { registerMswTestHooks } from '@backstage/backend-test-utils';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  config,
  mockContext,
  recordRequests,
  writes,
} from '../../__testUtils__';
import { createKeycloakCreateClientAction } from './createClient';

const KC = 'https://keycloak.test';
const ADMIN = `${KC}/admin/realms/anchor`;
const SECRET = 'kc-client-secret-value';
const TOKEN = 'kc-access-token-value';

const kcConfig = config({
  anchor: {
    keycloak: {
      baseUrl: `${KC}/`,
      realm: 'anchor',
      clientId: 'anchor-scaffolder',
      clientSecret: SECRET,
    },
  },
});

const input = {
  name: 'orders-api',
  team: 'team-orders',
  redirectBaseUrl: 'https://orders-api.dev.anchor.localtest.me',
};

interface FakeClient {
  id: string;
  clientId: string;
  redirectUris: string[];
  webOrigins: string[];
  attributes: Record<string, string>;
  [key: string]: unknown;
}

/** In-memory Keycloak admin API covering what the action calls. */
function fakeKeycloak() {
  const state = {
    clients: [] as FakeClient[],
    roles: new Map<string, { id: string; name: string }[]>(),
    groups: [
      { id: 'g-platform', name: 'platform', subGroups: [] },
      { id: 'g-orders', name: 'team-orders', subGroups: [] },
    ],
    mappings: new Map<string, { id: string; name: string }[]>(),
  };
  let seq = 0;
  const authed = (request: Request) =>
    request.headers.get('authorization') === `Bearer ${TOKEN}`;
  const unauthorized = () => new HttpResponse(null, { status: 401 });

  const handlers = [
    http.post(
      `${KC}/realms/anchor/protocol/openid-connect/token`,
      async ({ request }) => {
        const form = new URLSearchParams(await request.text());
        if (
          form.get('grant_type') !== 'client_credentials' ||
          form.get('client_id') !== 'anchor-scaffolder' ||
          form.get('client_secret') !== SECRET
        ) {
          return HttpResponse.json(
            { error: 'unauthorized_client' },
            { status: 401 },
          );
        }
        return HttpResponse.json({ access_token: TOKEN, expires_in: 60 });
      },
    ),
    http.get(`${ADMIN}/clients`, ({ request }) => {
      if (!authed(request)) return unauthorized();
      const clientId = new URL(request.url).searchParams.get('clientId');
      return HttpResponse.json(
        state.clients.filter(c => c.clientId === clientId),
      );
    }),
    http.post(`${ADMIN}/clients`, async ({ request }) => {
      if (!authed(request)) return unauthorized();
      const body = (await request.json()) as FakeClient;
      const id = `client-uuid-${++seq}`;
      state.clients.push({ ...body, id });
      return new HttpResponse(null, {
        status: 201,
        headers: { location: `${ADMIN}/clients/${id}` },
      });
    }),
    http.get(`${ADMIN}/clients/:id`, ({ request, params }) => {
      if (!authed(request)) return unauthorized();
      const client = state.clients.find(c => c.id === params.id);
      return client
        ? HttpResponse.json(client)
        : new HttpResponse(null, { status: 404 });
    }),
    http.put(`${ADMIN}/clients/:id`, async ({ request, params }) => {
      if (!authed(request)) return unauthorized();
      const index = state.clients.findIndex(c => c.id === params.id);
      state.clients[index] = (await request.json()) as FakeClient;
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${ADMIN}/clients/:id/roles/:role`, ({ request, params }) => {
      if (!authed(request)) return unauthorized();
      const role = decodeURIComponent(String(params.role));
      const found = (state.roles.get(String(params.id)) ?? []).find(
        r => r.name === role,
      );
      return found
        ? HttpResponse.json(found)
        : HttpResponse.json({ error: 'Could not find role' }, { status: 404 });
    }),
    http.post(`${ADMIN}/clients/:id/roles`, async ({ request, params }) => {
      if (!authed(request)) return unauthorized();
      const { name } = (await request.json()) as { name: string };
      const list = state.roles.get(String(params.id)) ?? [];
      list.push({ id: `role-${name}`, name });
      state.roles.set(String(params.id), list);
      return new HttpResponse(null, { status: 201 });
    }),
    http.get(`${ADMIN}/groups`, ({ request }) => {
      if (!authed(request)) return unauthorized();
      const search = new URL(request.url).searchParams.get('search');
      return HttpResponse.json(state.groups.filter(g => g.name === search));
    }),
    http.get(
      `${ADMIN}/groups/:gid/role-mappings/clients/:cid`,
      ({ request, params }) => {
        if (!authed(request)) return unauthorized();
        return HttpResponse.json(
          state.mappings.get(`${params.gid}/${params.cid}`) ?? [],
        );
      },
    ),
    http.post(
      `${ADMIN}/groups/:gid/role-mappings/clients/:cid`,
      async ({ request, params }) => {
        if (!authed(request)) return unauthorized();
        const key = `${params.gid}/${params.cid}`;
        const roles = (await request.json()) as { id: string; name: string }[];
        state.mappings.set(key, [...(state.mappings.get(key) ?? []), ...roles]);
        return new HttpResponse(null, { status: 204 });
      },
    ),
  ];
  return { state, handlers };
}

describe('anchor:keycloak:create-client', () => {
  const server = setupServer();
  registerMswTestHooks(server);
  let requests: ReturnType<typeof recordRequests>;
  let kc: ReturnType<typeof fakeKeycloak>;

  beforeEach(() => {
    kc = fakeKeycloak();
    server.use(...kc.handlers);
    requests = recordRequests(server);
  });
  afterEach(() => server.events.removeAllListeners());

  const action = () => createKeycloakCreateClientAction({ config: kcConfig });

  it('creates a public PKCE client, both roles and the group mapping', async () => {
    const { ctx, outputs, logged } = mockContext(input);
    await action().handler(ctx);

    expect(kc.state.clients).toHaveLength(1);
    expect(kc.state.clients[0]).toMatchObject({
      clientId: 'orders-api',
      publicClient: true,
      fullScopeAllowed: false,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: false,
      implicitFlowEnabled: false,
      redirectUris: ['https://orders-api.dev.anchor.localtest.me/docs/*'],
      webOrigins: ['https://orders-api.dev.anchor.localtest.me'],
    });
    expect(kc.state.clients[0].attributes).toEqual({
      'anchor.task-id': 'mock-task-id',
      'pkce.code.challenge.method': 'S256',
      'post.logout.redirect.uris': '+',
    });
    expect(kc.state.clients[0]).not.toHaveProperty('secret');
    const clientUuid = kc.state.clients[0].id;
    expect(kc.state.roles.get(clientUuid)?.map(r => r.name)).toEqual([
      'orders-api:read',
      'orders-api:write',
    ]);
    expect(
      kc.state.mappings.get(`g-orders/${clientUuid}`)?.map(r => r.name),
    ).toEqual(['orders-api:read', 'orders-api:write']);
    expect(outputs()).toEqual({
      clientId: 'orders-api',
      issuerUrl: 'https://keycloak.test/realms/anchor',
      roles: ['orders-api:read', 'orders-api:write'],
    });
    expect(logged()).not.toContain(SECRET);
    expect(logged()).not.toContain(TOKEN);
  });

  it('is idempotent: a second run changes nothing', async () => {
    await action().handler(mockContext(input).ctx);
    const before = JSON.stringify([...kc.state.clients, ...kc.state.mappings]);
    requests.length = 0;

    const { ctx, outputs } = mockContext(input);
    await action().handler(ctx);

    // Only the token request writes; no client, role or mapping is created or updated.
    expect(writes(requests).map(r => r.path)).toEqual([
      '/realms/anchor/protocol/openid-connect/token',
    ]);
    expect(JSON.stringify([...kc.state.clients, ...kc.state.mappings])).toBe(
      before,
    );
    expect(outputs().clientId).toBe('orders-api');
  });

  it('does not touch a client that another service creation made', async () => {
    await action().handler(mockContext(input).ctx);
    const before = JSON.stringify(kc.state.clients);

    const { ctx } = mockContext({ ...input, team: 'platform' });
    await expect(
      action().handler({ ...ctx, task: { id: 'another-task' } }),
    ).rejects.toThrow('belongs to another service creation');
    expect(JSON.stringify(kc.state.clients)).toBe(before);
    expect(kc.state.mappings.size).toBe(1);
  });

  it('completes an existing client without removing anything', async () => {
    kc.state.clients.push({
      id: 'existing-uuid',
      clientId: 'orders-api',
      publicClient: false,
      redirectUris: ['https://legacy.example/cb'],
      webOrigins: [],
      attributes: { 'some.attribute': 'kept' },
    });
    kc.state.roles.set('existing-uuid', [
      { id: 'r1', name: 'orders-api:read' },
    ]);

    const { ctx } = mockContext(input);
    await action().handler(ctx);

    expect(kc.state.clients).toHaveLength(1);
    expect(kc.state.clients[0]).toMatchObject({
      id: 'existing-uuid',
      publicClient: false, // existing settings are not changed
      redirectUris: [
        'https://legacy.example/cb',
        'https://orders-api.dev.anchor.localtest.me/docs/*',
      ],
      webOrigins: ['https://orders-api.dev.anchor.localtest.me'],
    });
    expect(kc.state.clients[0].attributes).toEqual({
      'some.attribute': 'kept',
      'pkce.code.challenge.method': 'S256',
      'post.logout.redirect.uris': '+',
    });
    expect(kc.state.roles.get('existing-uuid')?.map(r => r.name)).toEqual([
      'orders-api:read',
      'orders-api:write',
    ]);
    expect(kc.state.mappings.get('g-orders/existing-uuid')).toHaveLength(2);
  });

  it('warns about an existing client with full scope, and leaves it on', async () => {
    kc.state.clients.push({
      id: 'existing-uuid',
      clientId: 'orders-api',
      fullScopeAllowed: true,
      redirectUris: [],
      webOrigins: [],
      attributes: {},
    });

    const { ctx, logger } = mockContext(input);
    await action().handler(ctx);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('"Full scope allowed" on'),
    );
    expect(kc.state.clients[0].fullScopeAllowed).toBe(true);
  });

  describe('redirectPaths', () => {
    const spa = {
      ...input,
      name: 'orders-web',
      redirectBaseUrl: 'https://orders-web.dev.anchor.localtest.me/',
      redirectPaths: ['/auth/callback', '/', '/auth/callback'],
    };

    it('registers one redirect URI per path on the origin, without duplicates', async () => {
      await action().handler(mockContext(spa).ctx);

      expect(kc.state.clients).toHaveLength(1);
      expect(kc.state.clients[0].redirectUris).toEqual([
        'https://orders-web.dev.anchor.localtest.me/auth/callback',
        'https://orders-web.dev.anchor.localtest.me/',
      ]);
      expect(kc.state.clients[0].webOrigins).toEqual([
        'https://orders-web.dev.anchor.localtest.me',
      ]);
      expect(kc.state.clients[0].attributes['post.logout.redirect.uris']).toBe(
        '+',
      );
    });

    it('is idempotent with custom paths', async () => {
      await action().handler(mockContext(spa).ctx);
      requests.length = 0;
      await action().handler(mockContext(spa).ctx);
      expect(writes(requests).map(r => r.path)).toEqual([
        '/realms/anchor/protocol/openid-connect/token',
      ]);
    });

    it('adds only the missing paths to an existing client and keeps its own settings', async () => {
      kc.state.clients.push({
        id: 'web-uuid',
        clientId: 'orders-web',
        redirectUris: [
          'https://orders-web.dev.anchor.localtest.me/docs/*',
          'https://orders-web.dev.anchor.localtest.me/',
        ],
        webOrigins: ['+'],
        attributes: {
          'pkce.code.challenge.method': 'S256',
          'post.logout.redirect.uris': 'https://elsewhere.test/bye',
        },
      });

      const { ctx, logged } = mockContext(spa);
      await action().handler(ctx);

      expect(kc.state.clients).toHaveLength(1);
      expect(kc.state.clients[0].redirectUris).toEqual([
        'https://orders-web.dev.anchor.localtest.me/docs/*',
        'https://orders-web.dev.anchor.localtest.me/',
        'https://orders-web.dev.anchor.localtest.me/auth/callback',
      ]);
      expect(kc.state.clients[0].webOrigins).toEqual(['+']);
      // An explicit post-logout list is the realm admin's choice and is left alone.
      expect(kc.state.clients[0].attributes['post.logout.redirect.uris']).toBe(
        'https://elsewhere.test/bye',
      );
      expect(logged()).toContain(
        'added redirect URI https://orders-web.dev.anchor.localtest.me/auth/callback',
      );
    });

    it('dry-run reports the redirect URIs it would register', async () => {
      const { ctx, logged } = mockContext(spa, { isDryRun: true });
      await action().handler(ctx);
      expect(requests).toHaveLength(0);
      expect(logged()).toContain(
        'https://orders-web.dev.anchor.localtest.me/auth/callback, https://orders-web.dev.anchor.localtest.me/',
      );
    });

    it.each([
      ['a relative path', ['auth/callback']],
      ['an absolute URL', ['https://evil.test/cb']],
      ['a protocol-relative URL', ['//evil.test/cb']],
      ['a query', ['/cb?next=/']],
      ['a fragment', ['/cb#x']],
      ['a wildcard before the end', ['/a*/b']],
      ['a parent segment', ['/docs/../admin']],
      ['whitespace', ['/a b']],
      ['an empty string', ['']],
      ['an empty list', []],
    ])('rejects %s before any request', async (_, redirectPaths) => {
      const { ctx } = mockContext({ ...spa, redirectPaths });
      await expect(action().handler(ctx)).rejects.toThrow(
        /Invalid input: redirectPaths/,
      );
      expect(requests).toHaveLength(0);
    });
  });

  it('dry-run returns plausible outputs without calling Keycloak', async () => {
    const { ctx, outputs } = mockContext(input, { isDryRun: true });
    await action().handler(ctx);
    expect(requests).toHaveLength(0);
    expect(outputs()).toEqual({
      clientId: 'orders-api',
      issuerUrl: 'https://keycloak.test/realms/anchor',
      roles: ['orders-api:read', 'orders-api:write'],
    });
  });

  it('dry-run works without any anchor.keycloak config', async () => {
    const { ctx, outputs } = mockContext(input, { isDryRun: true });
    await createKeycloakCreateClientAction({ config: config({}) }).handler(ctx);
    expect(requests).toHaveLength(0);
    expect(outputs().issuerUrl).toBe(
      'https://keycloak.anchor.localtest.me/realms/anchor',
    );
  });

  it.each([
    ['uppercase', 'Orders-API'],
    ['too short', 'ab'],
    ['trailing dash', 'orders-'],
    ['too long', `a${'b'.repeat(40)}`],
  ])('rejects an invalid name (%s) before any request', async (_, name) => {
    const { ctx } = mockContext({ ...input, name });
    await expect(action().handler(ctx)).rejects.toThrow(/Invalid input: name/);
    expect(requests).toHaveLength(0);
  });

  it('rejects a redirectBaseUrl with a path', async () => {
    const { ctx } = mockContext({
      ...input,
      redirectBaseUrl: 'https://x.test/app',
    });
    await expect(action().handler(ctx)).rejects.toThrow(/redirectBaseUrl/);
  });

  it('fails clearly without anchor.keycloak config', async () => {
    const { ctx } = mockContext(input);
    await expect(
      createKeycloakCreateClientAction({ config: config({}) }).handler(ctx),
    ).rejects.toThrow(/anchor\.keycloak\.baseUrl/);
    expect(requests).toHaveLength(0);
  });

  it('reports a 401 from the token endpoint with status and endpoint only', async () => {
    const { ctx, logged } = mockContext(input);
    const wrongSecret = config({
      anchor: { keycloak: { baseUrl: KC, clientSecret: 'wrong-secret' } },
    });
    const error = await createKeycloakCreateClientAction({
      config: wrongSecret,
    })
      .handler(ctx)
      .catch(e => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      'Keycloak POST /realms/anchor/protocol/openid-connect/token failed with HTTP 401',
    );
    expect((error as Error).message).not.toContain('wrong-secret');
    expect(logged()).not.toContain('wrong-secret');
  });

  it('reports a 500 from the admin API', async () => {
    server.use(
      http.get(`${ADMIN}/clients`, () =>
        HttpResponse.json({ error: `internal ${TOKEN}` }, { status: 500 }),
      ),
    );
    const { ctx } = mockContext(input);
    const error = (await action()
      .handler(ctx)
      .catch(e => e)) as Error;
    expect(error.message).toBe(
      'Keycloak GET /admin/realms/anchor/clients failed with HTTP 500',
    );
    expect(error.message).not.toContain(TOKEN);
  });

  it('fails when the team has no Keycloak group', async () => {
    const { ctx } = mockContext({ ...input, team: 'team-unknown' });
    await expect(action().handler(ctx)).rejects.toThrow(
      /Keycloak group "team-unknown" not found/,
    );
    // Checked before anything is created.
    expect(kc.state.clients).toHaveLength(0);
  });
});
