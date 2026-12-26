import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { roles } from '../src/service.js';
import { createTestApp } from './support/app.js';
import { audience, issuerUrl } from './support/tokens.js';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let app: INestApplication;

beforeAll(async () => {
  ctx = await createTestApp();
  app = ctx.app;
});

afterAll(async () => {
  await app.close();
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('probes', () => {
  it('GET /healthz is 200', async () => {
    await request(ctx.server).get('/healthz').expect(200, { status: 'ok' });
  });

  it('GET /readyz is 200 when the database answers and 503 when it does not', async () => {
    await request(ctx.server).get('/readyz').expect(200, { status: 'ok' });
    ctx.prisma.healthy = false;
    try {
      await request(ctx.server).get('/readyz').expect(503, { status: 'unavailable' });
    } finally {
      ctx.prisma.healthy = true;
    }
  });
});

describe('metrics and docs', () => {
  it('GET /metrics exposes RED metrics labelled with the route template', async () => {
    const token = await ctx.issuer.sign([roles.read]);
    await request(ctx.server).get('/items/123e4567-e89b-12d3-a456-426614174000').set(bearer(token));
    await request(ctx.server).get('/no/such/path').expect(404);

    const res = await request(ctx.server).get('/metrics').expect(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain(
      'http_requests_total{method="GET",route="/items/:id",status="404"}',
    );
    expect(res.text).toContain('http_requests_total{method="GET",route="unmatched",status="404"}');
    expect(res.text).toMatch(/http_request_duration_seconds_bucket\{le="0.005",method="GET"/);
    expect(res.text).toMatch(/http_request_duration_seconds_bucket\{le="10",/);
  });

  it('serves the OpenAPI document and UI without a token', async () => {
    const spec = await request(ctx.server).get('/openapi.json').expect(200);
    expect(spec.body).toHaveProperty('paths./items');
    // Swagger UI may redirect /docs to /docs/ so its relative asset URLs resolve.
    await request(ctx.server).get('/docs').redirects(1).expect(200).expect('content-type', /html/);
  });
});

describe('sign in with Keycloak on /docs', () => {
  // As the chart runs it in dev; `ctx` is the app without it, as in prod.
  let dev: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    dev = await createTestApp({ docsSignIn: true });
  });
  afterAll(async () => {
    await dev.app.close();
  });

  it('declares the OAuth2 authorization code flow next to the bearer scheme', async () => {
    const res = await request(dev.server).get('/openapi.json').expect(200);
    expect(res.body).toHaveProperty('components.securitySchemes.bearer.scheme', 'bearer');
    expect(res.body).toHaveProperty('components.securitySchemes.oauth2', {
      type: 'oauth2',
      flows: {
        authorizationCode: {
          authorizationUrl: `${issuerUrl}/protocol/openid-connect/auth`,
          tokenUrl: `${issuerUrl}/protocol/openid-connect/token`,
          scopes: {},
        },
      },
    });
  });

  it('configures Swagger UI with the client ID and PKCE, and no client secret', async () => {
    const res = await request(dev.server).get('/docs/swagger-ui-init.js').expect(200);
    expect(res.text).toContain(`"clientId": "${audience}"`);
    expect(res.text).toContain('"usePkceWithAuthorizationCodeGrant": true');
    expect(res.text).not.toContain('clientSecret"');
  });

  it('serves the page under /docs/ so the OAuth2 redirect stays under it', async () => {
    await request(dev.server).get('/docs').expect(301).expect('location', '/docs/');
    await request(dev.server).get('/docs/').expect(200).expect('content-type', /html/);
    await request(dev.server).get('/docs/oauth2-redirect.html').expect(200);
    await request(dev.server).get('/docs/oauth2-redirect.js').expect(200);
  });

  it('still needs a token to create an item', async () => {
    await request(dev.server).post('/items').send({ name: 'x' }).expect(401);
  });

  it('is offered on every operation that takes a token', async () => {
    const res = await request(dev.server).get('/openapi.json').expect(200);
    const spec = res.body as {
      security?: object[];
      paths: Record<string, Record<string, { security?: object[] }>>;
    };
    const list = spec.paths['/items']?.get;
    expect(list?.security ?? spec.security).toEqual([{ bearer: [] }, { oauth2: [] }]);
  });

  it('is absent unless it is turned on', async () => {
    const spec = await request(ctx.server).get('/openapi.json').expect(200);
    expect(spec.text).not.toContain('oauth2');
    const init = await request(ctx.server).get('/docs/swagger-ui-init.js').expect(200);
    expect(init.text).not.toContain(audience);
  });

  it('cannot be framed by another site', async () => {
    for (const path of ['/docs/', '/docs/oauth2-redirect.html']) {
      const { headers } = await request(dev.server).get(path).expect(200);
      expect(headers['content-security-policy']).toBe("frame-ancestors 'none'");
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['referrer-policy']).toBe('no-referrer');
    }
  });
});

describe('auth', () => {
  it('rejects /items without a token', async () => {
    await request(ctx.server).get('/items').expect(401);
  });

  it('rejects a token from another issuer', async () => {
    const token = await ctx.issuer.sign([roles.read], { iss: 'https://evil.test/realms/anchor' });
    await request(ctx.server).get('/items').set(bearer(token)).expect(401);
  });

  it('rejects a token for another client', async () => {
    const token = await ctx.issuer.sign([roles.read], { azp: 'other-client' });
    await request(ctx.server).get('/items').set(bearer(token)).expect(401);
  });

  it('rejects an expired token', async () => {
    const token = await ctx.issuer.sign([roles.read], { exp: Math.floor(Date.now() / 1000) - 60 });
    await request(ctx.server).get('/items').set(bearer(token)).expect(401);
  });

  it('forbids writes with only the read role', async () => {
    const token = await ctx.issuer.sign([roles.read]);
    await request(ctx.server).post('/items').set(bearer(token)).send({ name: 'x' }).expect(403);
  });

  it(`accepts a token whose aud is ${audience} and issuer is ${issuerUrl}`, async () => {
    const token = await ctx.issuer.sign([roles.read], { aud: audience, azp: 'some-frontend' });
    await request(ctx.server).get('/items').set(bearer(token)).expect(200);
  });
});

describe('items', () => {
  it('creates, reads, updates and deletes an item', async () => {
    const token = await ctx.issuer.sign([roles.read, roles.write]);

    const created = await request(ctx.server)
      .post('/items')
      .set(bearer(token))
      .send({ name: '  first  ' })
      .expect(201);
    expect(created.body).toMatchObject({ name: 'first' });
    const id = (created.body as { id: string }).id;

    await request(ctx.server).get(`/items/${id}`).set(bearer(token)).expect(200);
    const list = await request(ctx.server).get('/items').set(bearer(token)).expect(200);
    expect(list.body).toHaveLength(1);

    await request(ctx.server)
      .put(`/items/${id}`)
      .set(bearer(token))
      .send({ name: 'renamed' })
      .expect(200)
      .expect((res) => expect(res.body).toMatchObject({ id, name: 'renamed' }));

    await request(ctx.server).delete(`/items/${id}`).set(bearer(token)).expect(204);
    await request(ctx.server).delete(`/items/${id}`).set(bearer(token)).expect(404);
  });

  it('validates the request body', async () => {
    const token = await ctx.issuer.sign([roles.write]);
    await request(ctx.server).post('/items').set(bearer(token)).send({ name: '' }).expect(400);
  });
});
