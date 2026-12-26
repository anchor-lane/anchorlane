# nestjs-service

Golden path for a NestJS 12 REST API on Node.js 22 with PostgreSQL. Implements the
[service contract](../../docs/architecture/service-contract.md); from the outside it is
indistinguishable from `express-service`.

## What it generates

**Service repository** `anchor-lane/<name>` (public, `main` protected, 0 required reviews):

| Path | What |
|---|---|
| `src/` | App: `/healthz`, `/readyz` (DB ping, 503 when down), `/metrics` (`http_requests_total`, `http_request_duration_seconds` by route template), `/openapi.json`, `/docs` with "Sign in with Keycloak" (authorization code + PKCE, dev host only; [ADR 0022](../../docs/adr/0022-swagger-ui-keycloak-sign-in.md)), Keycloak JWT validation (jose, realm JWKS; `iss`, `exp`, `aud`/`azp`), JSON logs (pino, `trace_id` from `traceparent`), example `/items` CRUD (Prisma) needing `<name>:read` / `<name>:write` |
| `test/` | Vitest + Supertest: probes, metrics, docs, 401/403 cases, CRUD with a locally signed token; no DB or network |
| `prisma/` | Schema (`Item`) and the initial migration |
| `Dockerfile` | node:22 slim build, distroless `nodejs22-debian13` runtime, UID 10001, read-only rootfs friendly; digests pinned |
| `charts/<name>/` | Argo Rollouts `Rollout` (canary 50 % -> pause -> `anchor-http-health` analysis -> 100 %; + `migrate` init container; `imagePullSecrets: ghcr-pull`), Service (`http`), Ingress (traefik, cert-manager `anchor-local-ca`, TLS), HPA, ServiceMonitor, CloudNativePG `Cluster` `<name>-db`; `anchor-ca` mounted for `NODE_EXTRA_CA_CERTS` |
| `.github/workflows/ci.yml` | Only calls `anchor-lane/anchorlane/.github/workflows/reusable-service-ci.yml@ci-v2.4` (`id-token: write` for Cosign) |
| `.github/workflows/promote.yml` | `workflow_dispatch`; calls `reusable-promote.yml@ci-v2.4`, which opens the prod promotion pull request |
| `catalog-info.yaml` | Component + API `<name>-api` (definition from the committed `openapi.json`) |
| `docs/`, `mkdocs.yml` | TechDocs |
| `package.json`, `pnpm-lock.yaml` | pnpm 12 (pinned via `packageManager`), exact dependency versions, committed lockfile |

NestJS-specific: a global `AuthGuard` (every route needs a token unless `@Public()`), `@RequireRole()`,
the built-in `StandardSchemaValidationPipe` with zod schemas (`@Body({ schema })`), `@nestjs/swagger`
for the OpenAPI document, `nestjs-pino` for logs, and Vitest with `unplugin-swc` (decorator metadata).

**Keycloak client** `<name>` (`anchor:keycloak:create-client`): public client with PKCE, client
roles `<name>:read` and `<name>:write` mapped to the owning team's group.

**GitOps pull request** (`anchor:gitops:add-app`) to `anchor-lane/gitops` (branch
`add-<name>-dev`) adding `dev/<name>/config.yaml` and `dev/<name>/values.yaml` (image tag
`pending` until CI's first build on `main`), which the `services` ApplicationSet turns into
Argo CD app `<name>-dev` in namespace `<team>-dev`.

**Grafana dashboard** `<name> (RED)` (`anchor:grafana:create-dashboard`) in folder `Services`.

**Catalog registration** of `catalog-info.yaml`.


## Parameters

| Parameter | Notes |
|---|---|
| `name` | `^[a-z][a-z0-9-]{1,38}[a-z0-9]$`; repo, image, Kubernetes and Keycloak client name |
| `description` | One sentence |
| `owner` | Group; its name is the team (`group:default/team-orders` -> namespace `team-orders-dev`) |
| `system` | System entity; becomes `spec.system` and `app.kubernetes.io/part-of` |
| `repoUrl` | `github.com`, owner `anchor-lane`; use the service name as repo name |

## How to test it

With the portal backend running locally (`cd portal && GITHUB_TOKEN=placeholder yarn workspace
backend start`): the Keycloak, GitOps and Grafana steps only log what they would do, including
the GitOps `values.yaml`):

```sh
node scripts/render-template.mjs templates/nestjs-service /tmp/out my-svc   # scaffolder dry-run API
cd /tmp/out
pnpm install --frozen-lockfile && pnpm lint && pnpm test && pnpm build
docker build .
helm lint charts/my-svc
helm template my-svc charts/my-svc --set ingress.host=my-svc.dev.anchor.localtest.me \
  | kubeconform -strict -summary -schema-location default \
    -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'
```

## Maintaining

- Files shared with `express-service` must stay byte-identical (chart, Dockerfile, CI caller,
  `src/{config,logger,metrics,service}.ts`, `src/auth/{jwt,oauth}.ts`, `src/items/schema.ts`, `prisma/`)
  and `template.yaml` steps. Check with `diff -r` before merging a contract change.
- `pnpm-lock.yaml` and `openapi.json` are generated from a render: render, run `pnpm install`
  (and `pnpm openapi`), copy them back; in `openapi.json` put `${{ values.name }}` and
  `${{ values.description | dump }}` back into `info`, and `keycloak.${{ values.domain }}` into the
  `oauth2` URLs. The lockfile and `charts/*/templates/**`
  are copied without Nunjucks.
- pnpm 12 rejects packages younger than a day (`minimumReleaseAge`) and dependency install
  scripts not listed in `pnpm-workspace.yaml` `allowBuilds`.
