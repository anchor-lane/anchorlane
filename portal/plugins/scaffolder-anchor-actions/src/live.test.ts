/*
 * Live check of the Keycloak and Grafana actions against the local platform (opt-in).
 * Runs each action twice (the second run must change nothing), checks the result through the
 * same admin APIs, then removes what it created with the rollback action. GitHub is faked.
 *
 *   ANCHOR_LIVE=1 \
 *   KEYCLOAK_SCAFFOLDER_CLIENT_SECRET=... GRAFANA_SCAFFOLDER_TOKEN=... \
 *   NODE_EXTRA_CA_CERTS=~/.local/share/anchor/ca/ca.crt \
 *   CI=true yarn backstage-cli package test src/live.test.ts
 *
 * scripts/check-anchor-actions.sh sets all of this from the cluster.
 */
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { ConfigReader } from '@backstage/config';
import { mockContext } from './__testUtils__';
import { createKeycloakCreateClientAction } from './actions/keycloak/createClient';
import { createGrafanaCreateDashboardAction } from './actions/grafana/createDashboard';
import { createRollbackAction } from './actions/scaffolder/rollback';

const live = process.env.ANCHOR_LIVE === '1';
const domain = process.env.ANCHOR_DOMAIN ?? 'anchor.localtest.me';
const name = 'anchor-live-check';
const team = 'platform';

const config = new ConfigReader({
  anchor: {
    keycloak: {
      baseUrl: `https://keycloak.${domain}`,
      realm: 'anchor',
      clientId: 'anchor-scaffolder',
      clientSecret: process.env.KEYCLOAK_SCAFFOLDER_CLIENT_SECRET ?? '',
    },
    grafana: {
      baseUrl: `https://grafana.${domain}`,
      token: process.env.GRAFANA_SCAFFOLDER_TOKEN ?? '',
      folder: 'Services',
    },
  },
});

async function keycloakToken(): Promise<string> {
  const res = await fetch(
    `https://keycloak.${domain}/realms/anchor/protocol/openid-connect/token`,
    {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: 'anchor-scaffolder',
        client_secret: process.env.KEYCLOAK_SCAFFOLDER_CLIENT_SECRET ?? '',
      }),
    },
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function kc(path: string, init: RequestInit = {}) {
  const token = await keycloakToken();
  return fetch(`https://keycloak.${domain}/admin/realms/anchor${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  });
}

const grafana = (path: string, init: RequestInit = {}) =>
  fetch(`https://grafana.${domain}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.GRAFANA_SCAFFOLDER_TOKEN}`,
      ...(init.headers ?? {}),
    },
  });

(live ? describe : describe.skip)(
  'anchor actions against the live platform',
  () => {
    jest.setTimeout(60_000);

    afterAll(async () => {
      const clients = (await (
        await kc(`/clients?clientId=${name}`)
      ).json()) as {
        id: string;
      }[];
      for (const c of clients)
        await kc(`/clients/${c.id}`, { method: 'DELETE' });
      await grafana(`/api/dashboards/uid/${name}`, { method: 'DELETE' });
    });

    it('anchor:keycloak:create-client creates the client, roles and group mapping, then is a no-op', async () => {
      const action = createKeycloakCreateClientAction({ config });
      const input = {
        name,
        team,
        redirectBaseUrl: `https://${name}.dev.${domain}`,
      };
      for (let run = 1; run <= 2; run++) {
        const { ctx, outputs } = mockContext(input);
        await action.handler(ctx);
        expect(outputs().clientId).toBe(name);
      }

      const [client] = (await (
        await kc(`/clients?clientId=${name}`)
      ).json()) as {
        id: string;
        publicClient: boolean;
        attributes: Record<string, string>;
      }[];
      expect(client.publicClient).toBe(true);
      expect(client.attributes['pkce.code.challenge.method']).toBe('S256');

      const groups = (await (
        await kc(`/groups?search=${team}&exact=true`)
      ).json()) as { id: string; name: string }[];
      const group = groups.find(g => g.name === team)!;
      const mapped = (await (
        await kc(`/groups/${group.id}/role-mappings/clients/${client.id}`)
      ).json()) as { name: string }[];
      expect(mapped.map(r => r.name).sort()).toEqual([
        `${name}:read`,
        `${name}:write`,
      ]);
    });

    it('anchor:grafana:create-dashboard creates the RED dashboard, then leaves it alone', async () => {
      const action = createGrafanaCreateDashboardAction({ config });
      for (let run = 1; run <= 2; run++) {
        const { ctx, outputs } = mockContext({
          name,
          namespace: `${team}-dev`,
        });
        await action.handler(ctx);
        expect(outputs().uid).toBe(name);
      }
      const res = await grafana(`/api/dashboards/uid/${name}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        dashboard: { tags: string[]; panels: unknown[] };
        meta: { folderTitle: string };
      };
      expect(body.meta.folderTitle).toBe('Services');
      expect(body.dashboard.tags).toEqual(
        expect.arrayContaining(['anchor', name]),
      );
      expect(body.dashboard.panels.length).toBeGreaterThan(0);
    });

    it('anchor:grafana:create-dashboard creates the dashboard of a Bring Your Own app', async () => {
      const { ctx, outputs } = mockContext({
        name,
        namespace: 'byo-acme-dev',
        template: 'byo-app' as const,
      });
      await createGrafanaCreateDashboardAction({ config }).handler(ctx);
      const path = `/api/dashboards/uid/${outputs().uid}`;
      try {
        const res = await grafana(path);
        expect(res.status).toBe(200);
        const { dashboard } = (await res.json()) as {
          dashboard: { title: string; tags: string[] };
        };
        expect(dashboard.title).toBe(`${name} (acme)`);
        expect(dashboard.tags).toEqual(
          expect.arrayContaining(['byo', 'acme', name]),
        );
      } finally {
        await grafana(path, { method: 'DELETE' });
      }
    });

    it('anchor:scaffolder:rollback removes them for their own task only', async () => {
      // GitHub answers 404 to everything: there is no repository to remove.
      const github: Server = createServer((_, res) =>
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}'),
      );
      await new Promise<void>(done => github.listen(0, '127.0.0.1', done));
      const { port } = github.address() as AddressInfo;
      const action = createRollbackAction({
        config: new ConfigReader({
          integrations: {
            github: [
              {
                host: 'github.com',
                apiBaseUrl: `http://127.0.0.1:${port}`,
                token: 'unused',
              },
            ],
          },
          anchor: {
            ...config.get<object>('anchor'),
            gitops: { repoUrl: 'github.com?owner=anchor-lane&repo=gitops' },
          },
        }),
      });
      const { ctx } = mockContext({
        name,
        passed: true,
        repoUrl: `github.com?owner=anchor-lane&repo=${name}`,
        keycloak: true,
        dashboard: true,
      });
      const left = async () => ({
        clients: (
          (await (await kc(`/clients?clientId=${name}`)).json()) as unknown[]
        ).length,
        dashboard: (await grafana(`/api/dashboards/uid/${name}`)).status,
      });
      try {
        await action.handler({ ...ctx, task: { id: 'another-task' } });
        expect(await left()).toEqual({ clients: 1, dashboard: 200 });
        await action.handler(ctx);
        expect(await left()).toEqual({ clients: 0, dashboard: 404 });
      } finally {
        await new Promise(done => github.close(done));
      }
    });
  },
);
