/**
 * Anchorlane secrets intake backend plugin (pluginId anchor-secrets).
 *
 * @packageDocumentation
 */
export { anchorSecretsPlugin as default } from './plugin';
export { createRouter } from './router';
export type { SecretStore, SecretTarget, SecretStatus } from './types';
