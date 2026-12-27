import { Config } from '@backstage/config';
import { InputError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { grafanaPublicSettings, readGrafanaSettings } from '../../config';
import { createHttpClient } from '../../lib/http';
import { dashboardTaskTag } from '../../lib/ownership';
import { parseInput, serviceName, ZodImpl } from '../../lib/input';
import { renderByoDashboard, renderRedDashboard } from './dashboardTemplate';

export const GRAFANA_CREATE_DASHBOARD_ID = 'anchor:grafana:create-dashboard';

const inputShape = {
  name: serviceName,
  namespace: (z: ZodImpl) =>
    z
      .string()
      .regex(
        /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/,
        'must be a Kubernetes namespace name',
      )
      .describe(
        'Namespace the service runs in: <team>-<env>, e.g. team-orders-dev, or byo-<team>-<env>',
      ),
  template: (z: ZodImpl) =>
    z
      .enum(['red', 'byo-app'])
      .default('red')
      .describe(
        'red: a golden-path service that exposes the contract metrics. byo-app: a Bring Your Own ' +
          'app; needs nothing from the app. Default: red',
      ),
  title: (z: ZodImpl) =>
    z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe(
        'Dashboard title. Default: "<name> (RED)" or "<name> (<team>)"',
      ),
};

const BYO_NAMESPACE = /^byo-(.+)-(?:dev|prod)$/;

interface FolderRepresentation {
  uid?: string;
  title?: string;
}

export function createGrafanaCreateDashboardAction(options: {
  config: Config;
}) {
  const { config } = options;
  const http = createHttpClient('Grafana');

  return createTemplateAction({
    id: GRAFANA_CREATE_DASHBOARD_ID,
    description:
      'Creates the dashboard of a service from observability/dashboards/, in the Grafana folder from ' +
      'anchor.grafana.folder (created if missing). Template "red": request rate, 5xx error rate and ' +
      'p50/p95/p99 latency per route; the uid is the service name. Template "byo-app": health ' +
      'check, traffic, resources, alerts and logs of a Bring Your Own app; the uid starts with ' +
      'byo-<name>. Both are tagged "anchor" and <name>, which the catalog annotation ' +
      'grafana/dashboard-selector uses. ' +
      'Idempotent: an existing dashboard with that uid is left unchanged. ' +
      'Outputs: uid and dashboardUrl (<grafana>/d/<uid>). Supports dry-run (no Grafana calls).',
    examples: [
      {
        description:
          'Dashboard for orders-api in team-orders-dev. Outputs uid "orders-api" and ' +
          'dashboardUrl "https://grafana.anchor.localtest.me/d/orders-api".',
        example: [
          'steps:',
          '  - id: dashboard',
          '    name: Create the Grafana dashboard',
          '    action: anchor:grafana:create-dashboard',
          '    input:',
          '      name: orders-api',
          '      namespace: team-orders-dev',
        ].join('\n'),
      },
      {
        description: 'Dashboard for the app "users" of the BYO team "acme".',
        example: [
          'steps:',
          '  - id: dashboard',
          '    name: Create the Grafana dashboard',
          '    action: anchor:grafana:create-dashboard',
          '    input:',
          '      name: users',
          '      namespace: byo-acme-dev',
          '      template: byo-app',
        ].join('\n'),
      },
    ],
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        uid: z => z.string().describe('Dashboard uid'),
        dashboardUrl: z => z.string().describe('URL of the dashboard'),
      },
    },
    async handler(ctx) {
      const input = parseInput(inputShape, ctx.input);
      const team = BYO_NAMESPACE.exec(input.namespace)?.[1];
      if (input.template === 'byo-app' && !team) {
        throw new InputError(
          `namespace ${input.namespace} is not a Bring Your Own namespace (byo-<team>-dev or -prod)`,
        );
      }
      const title =
        input.title ??
        `${input.name} (${input.template === 'byo-app' ? team : 'RED'})`;
      // Rendering needs no network, so dry-runs also catch a broken template.
      const dashboard =
        input.template === 'byo-app'
          ? renderByoDashboard({ name: input.name, team: team!, title })
          : renderRedDashboard({
              name: input.name,
              namespace: input.namespace,
              title,
            });
      const dashboardUid = String(dashboard.uid);

      if (ctx.isDryRun) {
        const { baseUrl, folder } = grafanaPublicSettings(config);
        ctx.logger.info(
          `Dry run: would create dashboard "${title}" (uid ${dashboardUid}, ` +
            `${
              (dashboard.panels as unknown[]).length
            } panels) in folder ${folder}`,
        );
        ctx.output('uid', dashboardUid);
        ctx.output('dashboardUrl', `${baseUrl}/d/${dashboardUid}`);
        return;
      }

      const settings = readGrafanaSettings(config);
      const { token } = settings;
      const { signal } = ctx;
      const api = `${settings.baseUrl}/api`;
      const dashboardUrl = `${settings.baseUrl}/d/${dashboardUid}`;

      const existing = await http(
        `${api}/dashboards/uid/${encodeURIComponent(dashboardUid)}`,
        { token, signal, allow: [404] },
      );
      if (existing.status !== 404) {
        ctx.logger.info(
          `Dashboard ${dashboardUid} already exists; left unchanged (${dashboardUrl})`,
        );
        ctx.output('uid', dashboardUid);
        ctx.output('dashboardUrl', dashboardUrl);
        return;
      }

      const { body: folders } = await http<FolderRepresentation[]>(
        `${api}/folders?limit=1000`,
        { token, signal },
      );
      let folderUid = (folders ?? []).find(
        f => f.title === settings.folder,
      )?.uid;
      if (!folderUid) {
        const { body: created } = await http<FolderRepresentation>(
          `${api}/folders`,
          {
            method: 'POST',
            token,
            signal,
            json: { title: settings.folder },
          },
        );
        folderUid = created?.uid;
        if (!folderUid) {
          throw new Error(
            `Grafana folder ${settings.folder} was created without a uid`,
          );
        }
        ctx.logger.info(`Created Grafana folder ${settings.folder}`);
      }

      if (ctx.task?.id) {
        const tags = Array.isArray(dashboard.tags) ? dashboard.tags : [];
        dashboard.tags = [...tags, dashboardTaskTag(ctx.task.id)];
      }

      const { body: saved } = await http<{ uid?: string }>(
        `${api}/dashboards/db`,
        {
          method: 'POST',
          token,
          signal,
          json: {
            dashboard,
            folderUid,
            overwrite: true,
            message: 'Created by the Anchorlane scaffolder',
          },
        },
      );
      const uid = saved?.uid ?? dashboardUid;
      ctx.logger.info(`Created dashboard ${uid} in folder ${settings.folder}`);
      ctx.output('uid', uid);
      ctx.output('dashboardUrl', `${settings.baseUrl}/d/${uid}`);
    },
  });
}
