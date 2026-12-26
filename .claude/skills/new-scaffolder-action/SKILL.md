---
name: new-scaffolder-action
description: Add or change a custom Backstage scaffolder action in portal/plugins/scaffolder-anchor-actions (anchor:keycloak:create-client, anchor:grafana:create-dashboard, anchor:gitops:add-app or a new anchor:* action). Use when writing the action code, its tests, its config schema, or registering it in the backend.
---

# Custom scaffolder action workflow

Delegate to the `backstage-developer` agent when running as the main session.

## 0. Check the installed API first
Backstage's action API has changed across releases (JSON-schema inputs -> zod-callback inputs).
Open `portal/node_modules/@backstage/plugin-scaffolder-node/dist/index.d.ts` and copy the
current `createTemplateAction` signature. Don't write from memory.

## 1. Layout
```
portal/plugins/scaffolder-anchor-actions/
  src/module.ts              # createBackendModule({ pluginId: 'scaffolder', moduleId: 'anchor-actions' })
  src/actions/keycloak/createClient.ts
  src/actions/keycloak/createClient.test.ts
  src/actions/grafana/createDashboard.ts
  src/actions/gitops/addApp.ts
  src/config.ts              # typed reads of anchor.* config
  config.d.ts                # config schema (mark secrets with @visibility secret)
```
Register in `packages/backend/src/index.ts`:
`backend.add(import('@internal/plugin-scaffolder-backend-module-anchor-actions'));`

The module's `register` uses `scaffolderActionsExtensionPoint` + `coreServices.rootConfig`
(+ `coreServices.logger`) and calls `scaffolder.addActions(...)`.

## 2. Action requirements
- **id** `anchor:<system>:<verb>`, plus `description` and `examples` (shown in `/create/actions`)
- **Input validation:** service name DNS-1123, length <= 40; reject anything else early
- **Idempotent:** find-then-create/update. Keycloak: GET clients?clientId=; Grafana: dashboard
  `uid` = service name, POST with `overwrite: true`; GitOps: reuse open PR on branch
  `add-<name>-<env>` (the branch CI bumps, ADR 0007)
- **Dry-run:** `if (ctx.isDryRun) { ctx.output(...plausible values); return; }`
- **Secrets:** credentials from config only; never `ctx.logger` a token or client secret;
  a generated client secret is written to a Kubernetes Secret or returned with
  `ctx.output` marked secret, never committed
- **Errors:** wrap HTTP failures with status + endpoint (no bodies that may contain tokens)

## 3. Per-action notes
- `anchor:keycloak:create-client`: realm `anchor`; client credentials of service account
  `anchor-scaffolder` (realm-management roles per ADR 0008). Creates a public PKCE client + roles
  (`<name>:read`, `<name>:write`), returns `clientId`, `issuerUrl`.
- `anchor:grafana:create-dashboard`: renders `observability/dashboards/red-service.json`
  (or equivalent) with the service name/namespace; POST `/api/dashboards/db` into folder
  `Services`; returns `dashboardUrl`, `uid`.
- `anchor:gitops:add-app`: writes `dev/<name>/config.yaml` + `values.yaml` in `anchor-lane/gitops` (ADR 0007) and opens
  a PR with the GitHub App's Octokit from `ScmIntegrations`/`DefaultGithubCredentialsProvider`;
  returns `pullRequestUrl`. Consider composing with `publish:github:pull-request` if it covers
  the need, and record the choice in an ADR.

## 4. Tests
- `createMockActionContext()` from `@backstage/plugin-scaffolder-node-test-utils`
- Mock HTTP with `msw` (`setupServer`); cover: create, already-exists, dry-run, invalid name,
  upstream 401/500
- `yarn --cwd portal test plugins/scaffolder-anchor-actions`

## 5. Verify
`yarn tsc && yarn lint && yarn test` in `portal/`, then run the template in the Template
Editor dry-run, then a real run against the local cluster.
