import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import {
  DefaultGithubCredentialsProvider,
  ScmIntegrations,
} from '@backstage/integration';
import {
  catalogProcessingExtensionPoint,
  catalogServiceRef,
} from '@backstage/plugin-catalog-node';
import { catalogModelExtensionPoint } from '@backstage/plugin-catalog-node/alpha';
import { KubernetesByoCluster } from '@internal/plugin-anchor-byo-node';
import { isTeamEntry, TEAM_ANNOTATION } from './entity';
import { parseEntities } from './parser';
import { ByoEntityProvider } from './provider';

/** Shows the apps that teams bring in the catalog, within two minutes of a merge. */
export const catalogModuleAnchorByo = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'anchor-byo',
  register(reg) {
    reg.registerInit({
      deps: {
        auth: coreServices.auth,
        catalog: catalogServiceRef,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        model: catalogModelExtensionPoint,
        processing: catalogProcessingExtensionPoint,
        scheduler: coreServices.scheduler,
      },
      async init(deps) {
        const { auth, catalog, config, logger, processing, scheduler } = deps;
        deps.model.setEntityDataParser(parseEntities);
        if (config.getOptionalBoolean('anchor.byo.catalog') === false) return;
        const integrations = ScmIntegrations.fromConfig(config);
        const provider = new ByoEntityProvider({
          cluster: new KubernetesByoCluster(),
          integrations,
          githubCredentialsProvider:
            DefaultGithubCredentialsProvider.fromIntegrations(integrations),
          logger,
          platformGroup:
            config.getOptionalString('anchor.secrets.platformGroup') ??
            'platform',
          async known(team) {
            const { items } = await catalog.getEntities(
              { filter: { [`metadata.annotations.${TEAM_ANNOTATION}`]: team } },
              { credentials: await auth.getOwnServiceCredentials() },
            );
            return items
              .filter(e => isTeamEntry(e, team))
              .map(({ apiVersion, kind, metadata, spec }) => {
                const { uid: _uid, etag: _etag, ...rest } = metadata;
                return { apiVersion, kind, metadata: rest, spec };
              });
          },
        });
        processing.addEntityProvider(provider);
        await scheduler.scheduleTask({
          id: 'anchor-byo-catalog',
          frequency: { minutes: 2 },
          timeout: { minutes: 10 },
          initialDelay: { seconds: 20 },
          // What was read last is kept in this process.
          scope: 'local',
          fn: async () => {
            try {
              await provider.refresh();
            } catch (e) {
              logger.warn(
                `Could not list the teams that bring their own apps: ${
                  (e as Error).message
                }`,
              );
            }
          },
        });
      },
    });
  },
});
