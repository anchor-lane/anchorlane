/**
 * Anchorlane scaffolder actions: anchor:keycloak:create-client, anchor:grafana:create-dashboard and
 * anchor:gitops:add-app, as a backend module for the scaffolder plugin.
 *
 * @packageDocumentation
 */

export { scaffolderModuleAnchorActions as default } from './module';
export { createKeycloakCreateClientAction } from './actions/keycloak/createClient';
export { createGrafanaCreateDashboardAction } from './actions/grafana/createDashboard';
export { createGitopsAddAppAction } from './actions/gitops/addApp';
