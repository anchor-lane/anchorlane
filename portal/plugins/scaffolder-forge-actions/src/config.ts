import { Config } from '@backstage/config';
import { InputError } from '@backstage/errors';

/** Used for dry-run outputs when the portal has no forge.* config (local dev). */
export const LOCAL_DEFAULTS = {
  keycloakBaseUrl: 'https://keycloak.forge.localtest.me',
  realm: 'forge',
  scaffolderClientId: 'forge-scaffolder',
  grafanaBaseUrl: 'https://grafana.forge.localtest.me',
  grafanaFolder: 'Services',
  gitopsRepoUrl: 'github.com?owner=anchor-lane&repo=forge-gitops',
  gitopsDefaultBranch: 'main',
} as const;

export interface KeycloakSettings {
  baseUrl: string;
  realm: string;
  clientId: string;
  clientSecret: string;
}

export interface GrafanaSettings {
  baseUrl: string;
  token: string;
  folder: string;
}

export interface GitopsSettings {
  repoUrl: string;
  defaultBranch: string;
}

const trimSlash = (url: string) => url.replace(/\/+$/, '');

function missing(key: string, action: string): never {
  throw new InputError(
    `${action} needs the config key forge.${key}, which is not set. ` +
      'Set it in the portal config (production: from the Kubernetes Secret).',
  );
}

/** Non-secret Keycloak values, with local defaults; safe for dry-run. */
export function keycloakPublicSettings(config: Config) {
  return {
    baseUrl: trimSlash(
      config.getOptionalString('forge.keycloak.baseUrl') ??
        LOCAL_DEFAULTS.keycloakBaseUrl,
    ),
    realm:
      config.getOptionalString('forge.keycloak.realm') ?? LOCAL_DEFAULTS.realm,
  };
}

export function issuerUrl(settings: { baseUrl: string; realm: string }) {
  return `${settings.baseUrl}/realms/${settings.realm}`;
}

export function readKeycloakSettings(config: Config): KeycloakSettings {
  const action = 'forge:keycloak:create-client';
  const baseUrl = config.getOptionalString('forge.keycloak.baseUrl');
  const clientSecret = config.getOptionalString('forge.keycloak.clientSecret');
  if (!baseUrl) missing('keycloak.baseUrl', action);
  if (!clientSecret) missing('keycloak.clientSecret', action);
  return {
    baseUrl: trimSlash(baseUrl),
    realm:
      config.getOptionalString('forge.keycloak.realm') ?? LOCAL_DEFAULTS.realm,
    clientId:
      config.getOptionalString('forge.keycloak.clientId') ??
      LOCAL_DEFAULTS.scaffolderClientId,
    clientSecret,
  };
}

export function grafanaPublicSettings(config: Config) {
  return {
    baseUrl: trimSlash(
      config.getOptionalString('forge.grafana.baseUrl') ??
        LOCAL_DEFAULTS.grafanaBaseUrl,
    ),
    folder:
      config.getOptionalString('forge.grafana.folder') ??
      LOCAL_DEFAULTS.grafanaFolder,
  };
}

export function readGrafanaSettings(config: Config): GrafanaSettings {
  const action = 'forge:grafana:create-dashboard';
  const baseUrl = config.getOptionalString('forge.grafana.baseUrl');
  const token = config.getOptionalString('forge.grafana.token');
  if (!baseUrl) missing('grafana.baseUrl', action);
  if (!token) missing('grafana.token', action);
  return {
    baseUrl: trimSlash(baseUrl),
    token,
    folder:
      config.getOptionalString('forge.grafana.folder') ??
      LOCAL_DEFAULTS.grafanaFolder,
  };
}

/** The GitOps repo; dry-run falls back to the local default, a real run requires the key. */
export function readGitopsSettings(
  config: Config,
  options: { allowDefaults: boolean },
): GitopsSettings {
  const repoUrl = config.getOptionalString('forge.gitops.repoUrl');
  if (!repoUrl && !options.allowDefaults) {
    missing('gitops.repoUrl', 'forge:gitops:add-app');
  }
  return {
    repoUrl: repoUrl ?? LOCAL_DEFAULTS.gitopsRepoUrl,
    defaultBranch:
      config.getOptionalString('forge.gitops.defaultBranch') ??
      LOCAL_DEFAULTS.gitopsDefaultBranch,
  };
}
