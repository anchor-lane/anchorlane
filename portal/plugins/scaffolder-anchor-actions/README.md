# @internal/plugin-scaffolder-backend-module-anchor-actions

Scaffolder backend module with Anchorlane's custom actions (new backend system):

| Action                           | Does                                                                                                                                                                                                  | Config                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `anchor:keycloak:create-client`   | Public OIDC client (PKCE S256) for the service, redirect URIs `<origin><path>` for `redirectPaths` (default `/docs/*`), client roles `<name>:read` / `<name>:write` mapped to the owning team's group. Tokens carry only the client's own roles, unless `fullScope` | `anchor.keycloak.*`                      |
| `anchor:grafana:create-dashboard` | Dashboard in folder `Services`, from `red-service.json` or, with `template: byo-app`, `byo-app.json` in `observability/dashboards/`                                                                                                                   | `anchor.grafana.*`                       |
| `anchor:gitops:add-app`           | `<env>/<name>/{config,values}.yaml` in the GitOps repo, PR from `add-<name>-<env>`                                                                                                                    | `anchor.gitops.*`, `integrations.github` |

All three are idempotent and support dry-run. Inputs, outputs and examples are listed at
`/create/actions` in the portal. The config schema is in `config.d.ts`; every key is
optional so the portal starts without it, and an action fails with a clear error when it
runs without the keys it needs.

`src/assets/*.json` are copies of the files with the same names in `observability/dashboards/`
(the backend bundle must contain them); a unit test fails when they differ. After editing the
canonical file, copy it over.

```sh
CI=true yarn workspace @internal/plugin-scaffolder-backend-module-anchor-actions test
```
