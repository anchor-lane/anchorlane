import { registerMswTestHooks } from '@backstage/backend-test-utils';
import { JsonObject } from '@backstage/types';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  config,
  mockContext,
  recordRequests,
  writes,
} from '../../__testUtils__';
import { createGrafanaCreateDashboardAction } from './createDashboard';

const GRAFANA = 'https://grafana.test';
const TOKEN = 'glsa_grafana-token-value';

const grafanaConfig = config({
  anchor: { grafana: { baseUrl: GRAFANA, token: TOKEN, folder: 'Services' } },
});

const input = { name: 'orders-api', namespace: 'team-orders-dev' };

interface SaveRequest {
  dashboard: JsonObject;
  folderUid: string;
  overwrite: boolean;
}

function fakeGrafana() {
  const state = {
    folders: [] as { uid: string; title: string }[],
    dashboards: new Map<string, SaveRequest>(),
  };
  const authed = (request: Request) =>
    request.headers.get('authorization') === `Bearer ${TOKEN}`;
  const unauthorized = () =>
    HttpResponse.json({ message: 'invalid API key' }, { status: 401 });
  const handlers = [
    http.get(`${GRAFANA}/api/dashboards/uid/:uid`, ({ request, params }) => {
      if (!authed(request)) return unauthorized();
      const saved = state.dashboards.get(String(params.uid));
      return saved
        ? HttpResponse.json({
            dashboard: saved.dashboard,
            meta: { folderUid: saved.folderUid },
          })
        : HttpResponse.json(
            { message: 'Dashboard not found' },
            { status: 404 },
          );
    }),
    http.get(`${GRAFANA}/api/folders`, ({ request }) => {
      if (!authed(request)) return unauthorized();
      return HttpResponse.json(state.folders);
    }),
    http.post(`${GRAFANA}/api/folders`, async ({ request }) => {
      if (!authed(request)) return unauthorized();
      const { title } = (await request.json()) as { title: string };
      const folder = { uid: `folder-${state.folders.length + 1}`, title };
      state.folders.push(folder);
      return HttpResponse.json(folder);
    }),
    http.post(`${GRAFANA}/api/dashboards/db`, async ({ request }) => {
      if (!authed(request)) return unauthorized();
      const body = (await request.json()) as SaveRequest;
      const uid = String(body.dashboard.uid);
      state.dashboards.set(uid, body);
      return HttpResponse.json({
        uid,
        url: `/d/${uid}/slug`,
        status: 'success',
      });
    }),
  ];
  return { state, handlers };
}

describe('anchor:grafana:create-dashboard', () => {
  const server = setupServer();
  registerMswTestHooks(server);
  let requests: ReturnType<typeof recordRequests>;
  let grafana: ReturnType<typeof fakeGrafana>;

  beforeEach(() => {
    grafana = fakeGrafana();
    server.use(...grafana.handlers);
    requests = recordRequests(server);
  });
  afterEach(() => server.events.removeAllListeners());

  const action = () =>
    createGrafanaCreateDashboardAction({ config: grafanaConfig });

  it('creates the Services folder and the dashboard', async () => {
    const { ctx, outputs, logged } = mockContext(input);
    await action().handler(ctx);

    expect(grafana.state.folders).toEqual([
      { uid: 'folder-1', title: 'Services' },
    ]);
    const saved = grafana.state.dashboards.get('orders-api');
    expect(saved).toMatchObject({ folderUid: 'folder-1', overwrite: true });
    expect(saved?.dashboard).toMatchObject({
      uid: 'orders-api',
      id: null,
      title: 'orders-api (RED)',
      tags: expect.arrayContaining(['anchor', 'orders-api']),
    });
    expect(JSON.stringify(saved?.dashboard)).toContain('team-orders-dev');
    expect(outputs()).toEqual({
      uid: 'orders-api',
      dashboardUrl: 'https://grafana.test/d/orders-api',
    });
    expect(logged()).not.toContain(TOKEN);
  });

  it('creates the dashboard of a Bring Your Own app', async () => {
    const byo = {
      name: 'users',
      namespace: 'byo-acme-dev',
      template: 'byo-app' as const,
    };
    const { ctx, outputs } = mockContext(byo);
    await action().handler(ctx);

    const uid = String(outputs().uid);
    expect(uid).toMatch(/^byo-users-[0-9a-f]{10}$/);
    expect(outputs().dashboardUrl).toBe(`https://grafana.test/d/${uid}`);
    expect(grafana.state.dashboards.get(uid)?.dashboard).toMatchObject({
      uid,
      title: 'users (acme)',
      tags: expect.arrayContaining(['anchor', 'byo', 'acme', 'users']),
    });

    // Another team may use the same app name.
    const other = mockContext({ ...byo, namespace: 'byo-other-dev' });
    await action().handler(other.ctx);
    expect(other.outputs().uid).not.toBe(uid);
    expect(grafana.state.dashboards.size).toBe(2);
  });

  it('refuses the Bring Your Own template outside a team namespace', async () => {
    const { ctx } = mockContext({ ...input, template: 'byo-app' as const });
    await expect(action().handler(ctx)).rejects.toThrow(
      'not a Bring Your Own namespace',
    );
    expect(requests).toHaveLength(0);
  });

  it('reuses an existing folder and honours a custom title', async () => {
    grafana.state.folders.push({ uid: 'svc', title: 'Services' });
    const { ctx } = mockContext({ ...input, title: 'Orders API' });
    await action().handler(ctx);
    expect(grafana.state.folders).toHaveLength(1);
    expect(grafana.state.dashboards.get('orders-api')).toMatchObject({
      folderUid: 'svc',
      dashboard: { title: 'Orders API' },
    });
  });

  it('is idempotent: an existing dashboard is left unchanged', async () => {
    await action().handler(mockContext(input).ctx);
    requests.length = 0;

    const { ctx, outputs } = mockContext(input);
    await action().handler(ctx);
    expect(writes(requests)).toHaveLength(0);
    expect(outputs()).toEqual({
      uid: 'orders-api',
      dashboardUrl: 'https://grafana.test/d/orders-api',
    });
  });

  it('dry-run returns plausible outputs without calling Grafana', async () => {
    const { ctx, outputs } = mockContext(input, { isDryRun: true });
    await createGrafanaCreateDashboardAction({ config: config({}) }).handler(
      ctx,
    );
    expect(requests).toHaveLength(0);
    expect(outputs()).toEqual({
      uid: 'orders-api',
      dashboardUrl: 'https://grafana.anchor.localtest.me/d/orders-api',
    });
  });

  it('rejects an invalid name before any request', async () => {
    const { ctx } = mockContext({ ...input, name: 'Orders_API' });
    await expect(action().handler(ctx)).rejects.toThrow(/Invalid input: name/);
    expect(requests).toHaveLength(0);
  });

  it('fails clearly without anchor.grafana.token', async () => {
    const { ctx } = mockContext(input);
    await expect(
      createGrafanaCreateDashboardAction({
        config: config({ anchor: { grafana: { baseUrl: GRAFANA } } }),
      }).handler(ctx),
    ).rejects.toThrow(/anchor\.grafana\.token/);
    expect(requests).toHaveLength(0);
  });

  it('reports a 401 with status and endpoint only', async () => {
    const { ctx } = mockContext(input);
    const badToken = config({
      anchor: { grafana: { baseUrl: GRAFANA, token: 'nope' } },
    });
    await expect(
      createGrafanaCreateDashboardAction({ config: badToken }).handler(ctx),
    ).rejects.toThrow(
      /^Grafana GET \/api\/dashboards\/uid\/orders-api failed with HTTP 401$/,
    );
  });

  it('reports a 500 when saving the dashboard', async () => {
    server.use(
      http.post(`${GRAFANA}/api/dashboards/db`, () =>
        HttpResponse.json({ message: `boom ${TOKEN}` }, { status: 500 }),
      ),
    );
    const { ctx } = mockContext(input);
    const error = (await action()
      .handler(ctx)
      .catch(e => e)) as Error;
    expect(error.message).toBe(
      'Grafana POST /api/dashboards/db failed with HTTP 500',
    );
  });
});
