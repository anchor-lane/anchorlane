import {
  coreServices,
  createBackendPlugin,
  resolvePackagePath,
} from '@backstage/backend-plugin-api';
import {
  DefaultGithubCredentialsProvider,
  ScmIntegrations,
} from '@backstage/integration';
import { KubernetesByoCluster } from '@internal/plugin-anchor-byo-node';
import { ArgoDeployments } from './deployment';
import { ArgoBuildEngine } from './engine';
import { createRouter } from './router';
import { BuildService } from './service';
import { BuildStore } from './store';

/** Builds of Bring Your Own apps: /api/anchor-builds/:team/:app (ADR 0030). */
export const anchorBuildsPlugin = createBackendPlugin({
  pluginId: 'anchor-builds',
  register(env) {
    env.registerInit({
      deps: {
        config: coreServices.rootConfig,
        database: coreServices.database,
        httpAuth: coreServices.httpAuth,
        httpRouter: coreServices.httpRouter,
        logger: coreServices.logger,
        scheduler: coreServices.scheduler,
        userInfo: coreServices.userInfo,
      },
      async init(deps) {
        const { config, database, logger } = deps;
        if (config.getOptionalBoolean('anchor.builds.enabled') === false) {
          return;
        }
        const db = await database.getClient();
        if (!database.migrations?.skip) {
          await db.migrate.latest({
            directory: resolvePackagePath(
              '@internal/plugin-anchor-builds-backend',
              'migrations',
            ),
          });
        }
        const integrations = ScmIntegrations.fromConfig(config);
        const service = new BuildService({
          cluster: new KubernetesByoCluster(),
          engine: new ArgoBuildEngine(),
          store: new BuildStore(db),
          integrations,
          githubCredentialsProvider:
            DefaultGithubCredentialsProvider.fromIntegrations(integrations),
          logger,
          pollSeconds: Math.max(
            30,
            config.getOptionalNumber('anchor.builds.pollSeconds') ?? 120,
          ),
        });
        deps.httpRouter.use(
          createRouter({
            httpAuth: deps.httpAuth,
            userInfo: deps.userInfo,
            service,
            deployments: new ArgoDeployments(),
            platformGroup:
              config.getOptionalString('anchor.secrets.platformGroup') ??
              'platform',
          }),
        );
        await deps.scheduler.scheduleTask({
          id: 'anchor-builds',
          frequency: { seconds: 15 },
          timeout: { minutes: 10 },
          initialDelay: { seconds: 30 },
          // One portal at a time, so that a commit is built once.
          scope: 'global',
          fn: async signal => {
            try {
              await service.tick(signal);
            } catch (e) {
              logger.warn(`Could not look for builds: ${(e as Error).message}`);
            }
          },
        });
      },
    });
  },
});
