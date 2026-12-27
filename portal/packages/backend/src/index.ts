/*
 * Hi!
 *
 * Note that this is an EXAMPLE Backstage backend. Please check the README.
 *
 * Happy hacking!
 */

import { createBackend } from '@backstage/backend-defaults';

const backend = createBackend();

backend.add(import('@backstage/plugin-app-backend'));
backend.add(import('@backstage/plugin-proxy-backend'));

// scaffolder plugin
backend.add(import('@backstage/plugin-scaffolder-backend'));
backend.add(import('@backstage/plugin-scaffolder-backend-module-github'));
backend.add(
  import('@backstage/plugin-scaffolder-backend-module-notifications'),
);
// Anchorlane actions: anchor:keycloak:create-client, anchor:grafana:create-dashboard, anchor:gitops:add-app
backend.add(
  import('@internal/plugin-scaffolder-backend-module-anchor-actions'),
);

// Anchorlane secrets intake: POST /api/anchor-secrets/:team/:name (ADR 0017)
backend.add(import('@internal/plugin-anchor-secrets-backend'));

// techdocs plugin
backend.add(import('@backstage/plugin-techdocs-backend'));

// auth plugin
backend.add(import('@backstage/plugin-auth-backend'));
// See https://backstage.io/docs/backend-system/building-backends/migrating#the-auth-plugin
backend.add(import('@backstage/plugin-auth-backend-module-guest-provider'));
// See https://backstage.io/docs/auth/guest/provider
// Keycloak sign-in (generic OIDC provider), configured in app-config.production.yaml
backend.add(import('@backstage/plugin-auth-backend-module-oidc-provider'));

// catalog plugin
backend.add(import('@backstage/plugin-catalog-backend'));
backend.add(
  import('@backstage/plugin-catalog-backend-module-scaffolder-entity-model'),
);
// GitHub discovery: idle unless catalog.providers.github is configured (app-config.github.yaml)
backend.add(import('@backstage/plugin-catalog-backend-module-github'));

// Apps that teams bring, from the teams' GitOps repositories (ADR 0029)
backend.add(import('@internal/plugin-catalog-backend-module-anchor-byo'));

// See https://backstage.io/docs/features/software-catalog/configuration#subscribing-to-catalog-errors
backend.add(import('@backstage/plugin-catalog-backend-module-logs'));

// permission plugin
backend.add(import('@backstage/plugin-permission-backend'));
// See https://backstage.io/docs/permissions/getting-started for how to create your own permission policy
backend.add(
  import('@backstage/plugin-permission-backend-module-allow-all-policy'),
);

// search plugin
backend.add(import('@backstage/plugin-search-backend'));

// search engine
// See https://backstage.io/docs/features/search/search-engines
backend.add(import('@backstage/plugin-search-backend-module-pg'));

// search collators
backend.add(import('@backstage/plugin-search-backend-module-catalog'));
backend.add(import('@backstage/plugin-search-backend-module-techdocs'));

// kubernetes plugin
backend.add(import('@backstage/plugin-kubernetes-backend'));

// user settings plugin
backend.add(import('@backstage/plugin-user-settings-backend'));

// notifications and signals plugins
backend.add(import('@backstage/plugin-notifications-backend'));
backend.add(import('@backstage/plugin-signals-backend'));

// builds of Bring Your Own apps (ADR 0030)
backend.add(import('@internal/plugin-anchor-builds-backend'));

// mcp actions plugin
backend.add(import('@backstage/plugin-mcp-actions-backend'));

// Without this, a start that failed (the database was not up yet) leaves a process that answers the
// liveness check and never works. Kubernetes starts it again when it ends.
backend.start().catch(error => {
  // eslint-disable-next-line no-console
  console.error('The portal could not start:', error);
  process.exit(1);
});
