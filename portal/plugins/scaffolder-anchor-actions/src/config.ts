import { Config } from '@backstage/config';
import { InputError } from '@backstage/errors';

/** Used for dry-run outputs when the portal has no anchor.* config (local dev). */
export const LOCAL_DEFAULTS = {
  keycloakBaseUrl: 'https://keycloak.anchor.localtest.me',
  realm: 'anchor',
  scaffolderClientId: 'anchor-scaffolder',
  grafanaBaseUrl: 'https://grafana.anchor.localtest.me',
  grafanaFolder: 'Services',
  gitopsRepoUrl: 'github.com?owner=anchor-lane&repo=gitops',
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
    `${action} needs the config key anchor.${key}, which is not set. ` +
      'Set it in the portal config (production: from the Kubernetes Secret).',
  );
}

/** Non-secret Keycloak values, with local defaults; safe for dry-run. */
export function keycloakPublicSettings(config: Config) {
  return {
    baseUrl: trimSlash(
      config.getOptionalString('anchor.keycloak.baseUrl') ??
        LOCAL_DEFAULTS.keycloakBaseUrl,
    ),
    realm:
      config.getOptionalString('anchor.keycloak.realm') ?? LOCAL_DEFAULTS.realm,
  };
}

export function issuerUrl(settings: { baseUrl: string; realm: string }) {
  return `${settings.baseUrl}/realms/${settings.realm}`;
}

export function readKeycloakSettings(config: Config): KeycloakSettings {
  const action = 'anchor:keycloak:create-client';
  const baseUrl = config.getOptionalString('anchor.keycloak.baseUrl');
  const clientSecret = config.getOptionalString('anchor.keycloak.clientSecret');
  if (!baseUrl) missing('keycloak.baseUrl', action);
  if (!clientSecret) missing('keycloak.clientSecret', action);
  return {
    baseUrl: trimSlash(baseUrl),
    realm:
      config.getOptionalString('anchor.keycloak.realm') ?? LOCAL_DEFAULTS.realm,
    clientId:
      config.getOptionalString('anchor.keycloak.clientId') ??
      LOCAL_DEFAULTS.scaffolderClientId,
    clientSecret,
  };
}

export function grafanaPublicSettings(config: Config) {
  return {
    baseUrl: trimSlash(
      config.getOptionalString('anchor.grafana.baseUrl') ??
        LOCAL_DEFAULTS.grafanaBaseUrl,
    ),
    folder:
      config.getOptionalString('anchor.grafana.folder') ??
      LOCAL_DEFAULTS.grafanaFolder,
  };
}

export function readGrafanaSettings(config: Config): GrafanaSettings {
  const action = 'anchor:grafana:create-dashboard';
  const baseUrl = config.getOptionalString('anchor.grafana.baseUrl');
  const token = config.getOptionalString('anchor.grafana.token');
  if (!baseUrl) missing('grafana.baseUrl', action);
  if (!token) missing('grafana.token', action);
  return {
    baseUrl: trimSlash(baseUrl),
    token,
    folder:
      config.getOptionalString('anchor.grafana.folder') ??
      LOCAL_DEFAULTS.grafanaFolder,
  };
}

/**
 * GitHub owners a template may create repositories in: anchor.repositories.allowedOwners, else the
 * owner of the GitOps repo. The form's allowedOwners is only a hint: the API takes any repoUrl.
 */
export function readAllowedOwners(
  config: Config,
  gitopsOwner?: string,
): string[] {
  const configured = config.getOptionalStringArray(
    'anchor.repositories.allowedOwners',
  );
  if (configured?.length) return configured;
  if (!gitopsOwner) {
    missing('repositories.allowedOwners', 'anchor:scaffolder:preflight');
  }
  return [gitopsOwner];
}

/** The GitOps repo; dry-run falls back to the local default, a real run requires the key. */
export function readGitopsSettings(
  config: Config,
  options: { allowDefaults: boolean },
): GitopsSettings {
  const repoUrl = config.getOptionalString('anchor.gitops.repoUrl');
  if (!repoUrl && !options.allowDefaults) {
    missing('gitops.repoUrl', 'anchor:gitops:add-app');
  }
  return {
    repoUrl: repoUrl ?? LOCAL_DEFAULTS.gitopsRepoUrl,
    defaultBranch:
      config.getOptionalString('anchor.gitops.defaultBranch') ??
      LOCAL_DEFAULTS.gitopsDefaultBranch,
  };
}
