# ${{ values.name }}

${{ values.description }}

A NestJS 12 service on Node.js 22 and PostgreSQL, created from the Anchorlane `nestjs-service` golden path.
Owner: `${{ values.team }}`. Docs: TechDocs in the portal (`docs/`).

## Run locally

Needs Node.js 22.12+, corepack and a PostgreSQL you can reach (e.g. `docker run -d -p 5432:5432
-e POSTGRES_PASSWORD=dev postgres:18-alpine`).

```sh
corepack enable
pnpm install                 # also generates the Prisma client
export DATABASE_URL=postgresql://postgres:dev@localhost:5432/postgres
export OIDC_ISSUER_URL=https://keycloak.${{ values.domain }}/realms/anchor
export OIDC_AUDIENCE=${{ values.name }}
pnpm exec prisma migrate deploy
pnpm dev                     # nest start --watch on :8080
```

Then open <http://localhost:8080/docs>. `/items` needs a Keycloak access token whose client
roles include `${{ values.name }}:read` (GET) or `${{ values.name }}:write` (POST, PUT, DELETE).
Locally, paste it under **Authorize** → `bearer`. Signing in with Keycloak (`oauth2`) works on the
deployed dev `/docs` page, the only address the Keycloak client allows.

## Test and lint

```sh
pnpm lint    # eslint + tsc --noEmit
pnpm test    # vitest; no database or network needed (in-memory store, local JWKS)
pnpm build
```

After changing routes or schemas run `pnpm openapi` to refresh the committed `openapi.json`
(the catalog's API page reads it; a test fails while it is stale).

## Change the database schema

Edit `prisma/schema.prisma`, then `pnpm db:migrate --name <change>` against your local
PostgreSQL and commit the new folder under `prisma/migrations/`. In Kubernetes the `migrate`
init container runs `prisma migrate deploy` before the new version starts.

## Deploy

Push to `main`. The CI workflow (`.github/workflows/ci.yml`, the platform's reusable pipeline)
lints, tests, builds and scans the image, pushes it to `ghcr.io/${{ values.repoOwner }}/${{ values.name }}`
and bumps `image.tag` in `anchor-lane/gitops` (`dev/${{ values.name }}/values.yaml`).
Argo CD then rolls the Helm chart in `charts/${{ values.name }}/` out to namespace
`${{ values.team }}-dev` as a canary: <https://${{ values.name }}.dev.${{ values.domain }}>.

To release to prod run the `promote` workflow (Actions tab, optionally with an image tag) and
merge the pull request it opens in the GitOps repo.

## Layout

| Path | What |
|---|---|
| `src/main.ts`, `src/app.module.ts` | Bootstrap and module wiring |
| `src/app.setup.ts` | Metrics middleware, validation pipe, OpenAPI (shared by `main.ts` and tests) |
| `src/auth/` | Keycloak JWT verification, global `AuthGuard`, `@Public()` and `@RequireRole()`, Swagger UI sign-in (`oauth.ts`) |
| `src/health/` | `/healthz`, `/readyz`, `/metrics` |
| `src/items/` | Example resource (controller, service, zod schemas). Replace it with your own |
| `src/prisma/` | `PrismaService` (PostgreSQL via `@prisma/adapter-pg`) |
| `src/config.ts`, `src/logger.ts`, `src/metrics.ts` | Env config (zod), JSON logs (pino), RED metrics |
| `prisma/` | Schema and migrations |
| `charts/${{ values.name }}/` | Helm chart: Argo Rollouts canary, Service, Ingress, HPA, ServiceMonitor, CloudNativePG cluster |
| `test/` | Vitest + Supertest |

The service follows the Anchorlane service contract (ports, probes, metrics, auth, labels); keep
those parts as they are so the platform's dashboards, probes and SSO keep working.
