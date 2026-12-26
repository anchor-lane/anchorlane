import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { createRouter } from './router';
import { AwsSecretsManagerStore } from './stores/aws';
import {
  detectPortalNamespace,
  KubernetesArgocdRepoBackend,
} from './stores/argocdRepo';
import { KubernetesSecretStore } from './stores/kubernetes';
import { DEFAULT_MAX_PER_TEAM, RepoCredentialService } from './repoCredentials';
import { DEFAULT_LIMITS, Limits } from './validation';
import { SecretStore } from './types';

function readLimits(cfg: {
  getOptionalString(k: string): string | undefined;
  getOptionalNumber(k: string): number | undefined;
}): Limits {
  const pattern = cfg.getOptionalString('anchor.secrets.teamPattern');
  return {
    ...DEFAULT_LIMITS,
    maxKeys:
      cfg.getOptionalNumber('anchor.secrets.maxKeys') ?? DEFAULT_LIMITS.maxKeys,
    maxBytes:
      cfg.getOptionalNumber('anchor.secrets.maxBytes') ??
      DEFAULT_LIMITS.maxBytes,
    teamPattern: pattern ? new RegExp(pattern) : DEFAULT_LIMITS.teamPattern,
  };
}

/**
 * anchor-secrets: POST /api/anchor-secrets/:team/:name?env=dev|prod and
 * GET /api/anchor-secrets/:team/:name/status. See ADR 0017.
 */
export const anchorSecretsPlugin = createBackendPlugin({
  pluginId: 'anchor-secrets',
  register(env) {
    env.registerInit({
      deps: {
        httpRouter: coreServices.httpRouter,
        httpAuth: coreServices.httpAuth,
        userInfo: coreServices.userInfo,
        logger: coreServices.logger,
        config: coreServices.rootConfig,
      },
      async init({ httpRouter, httpAuth, userInfo, logger, config }) {
        const kind =
          config.getOptionalString('anchor.secrets.store') ?? 'kubernetes';
        let store: SecretStore;
        if (kind === 'aws') {
          store = new AwsSecretsManagerStore({
            region: config.getOptionalString('anchor.secrets.aws.region'),
            prefix:
              config.getOptionalString('anchor.secrets.aws.prefix') ?? 'anchor',
            kmsKeyId: config.getOptionalString('anchor.secrets.aws.kmsKeyId'),
          });
        } else if (kind === 'kubernetes') {
          store = new KubernetesSecretStore();
        } else {
          throw new Error(
            `anchor.secrets.store must be kubernetes or aws, got ${kind}`,
          );
        }
        logger.info(`anchor-secrets using the ${kind} store`);
        httpRouter.use(
          createRouter({
            httpAuth,
            userInfo,
            logger,
            store,
            // Argo CD repo credentials are always Kubernetes Secrets, whatever the store (ADR 0018).
            repoCredentials: new RepoCredentialService(
              new KubernetesArgocdRepoBackend(
                detectPortalNamespace(
                  config.getOptionalString('anchor.secrets.portalNamespace'),
                ),
              ),
              config.getOptionalNumber(
                'anchor.secrets.repoCredentials.maxPerTeam',
              ) ?? DEFAULT_MAX_PER_TEAM,
            ),
            platformGroup:
              config.getOptionalString('anchor.secrets.platformGroup') ??
              'platform',
            limits: readLimits(config),
          }),
        );
      },
    });
  },
});
