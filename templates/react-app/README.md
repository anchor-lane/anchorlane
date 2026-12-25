# react-app

Golden path for a React 19 + Vite single-page app in TypeScript
([ADR 0009](../../docs/adr/0009-react-vite-and-nextjs-frontend-templates.md)). It follows the
port, probe, Kubernetes, chart and catalog parts of the
[service contract](../../docs/architecture/service-contract.md); it has no server-side metrics,
database or OpenAPI.

## What it generates

**Repository** `dev-forge-tiger/<name>` (public, `main` protected, 0 required reviews):

| Path | What |
|---|---|
| `src/` | App: loads `/config.json`, Keycloak login with `oidc-client-ts` / `react-oidc-context` (authorization code + PKCE S256, public client, callback `/auth/callback`), example `GET <api>/items` with the access token |
| `test/` | Vitest + Testing Library (jsdom): config validation, the real login request URL (PKCE S256, redirect URI), sign-in/out, API call with the bearer token, error states |
| `nginx/` | nginx config: `/healthz`, `/readyz`, SPA fallback, `/config.json` from `/etc/app`, cache headers (assets immutable, `index.html` revalidated, config never cached), CSP and other security headers, JSON access logs with `trace_id` |
| `Dockerfile` | node:22 slim build, `nginxinc/nginx-unprivileged` alpine-slim runtime as UID 10001, port 8080, read-only rootfs friendly; digests pinned |
| `charts/<name>/` | Argo Rollouts `Rollout` (canary, no analysis by default), Service (`http`), Ingress (traefik, cert-manager `forge-local-ca`, TLS), HPA (targets the Rollout), ConfigMap `<name>-config` (`config.json`); `imagePullSecrets: [ghcr-pull]` |
| `.github/workflows/ci.yml`, `promote.yml` | Only call `reusable-service-ci.yml@ci-v2.3` (language node) and `reusable-promote.yml@ci-v2.3` |
| `catalog-info.yaml` | Component, `spec.type: website`, `consumesApis` when a backend was picked |
| `docs/`, `mkdocs.yml` | TechDocs |
| `package.json`, `pnpm-lock.yaml` | pnpm 12 (pinned via `packageManager`), exact versions, committed lockfile |

**Keycloak client** `<name>` (`forge:keycloak:create-client` with `redirectPaths: [/auth/callback, /]`):
public client with PKCE, redirect URIs `https://<name>.dev.forge.localtest.me/auth/callback`
and `/`, web origin, post-logout redirects allowed to those URIs, client roles
`<name>:read` / `<name>:write` mapped to the owning team's group.

**GitOps pull request** (`forge:gitops:add-app`): `dev/<name>/{config,values}.yaml` with
`oidc.issuerUrl`, `oidc.clientId`, `api.baseUrl`, `database.enabled: false`.

**Catalog registration** of `catalog-info.yaml`. No Grafana dashboard (see below).

## Parameters

| Parameter | Notes |
|---|---|
| `name` | `^[a-z][a-z0-9-]{1,38}[a-z0-9]$`; repo, image, Kubernetes and Keycloak client name |
| `description` | One sentence |
| `owner` | Group; its name is the team (`group:default/team-orders` -> namespace `team-orders-dev`) |
| `system` | System entity |
| `api` | Optional Component of type `service`; its dev URL becomes `api.baseUrl` |
| `repoUrl` | `github.com`, owner `dev-forge-tiger` |

## Decisions

- **Web server: `nginxinc/nginx-unprivileged` (mainline 1.31, alpine-slim), pinned by digest.** Maintained
  by the NGINX team, built to run without root on 8080, about 5 MB of memory, and the
  configuration every frontend engineer can read. Probes are `return 200` locations; nginx runs
  directly (not through the image's entrypoint scripts, which write to `/etc/nginx`), as UID
  10001, writing only to `/tmp`. Alternatives: `static-web-server` (smaller, but a fixed
  `/health` path and less familiar), Caddy (larger), a Node static server (a runtime and
  dependencies to patch for serving files).
- **Runtime config: `/config.json` from a ConfigMap.** The chart renders `oidc.issuerUrl`,
  `oidc.clientId` and `api.baseUrl` into ConfigMap `<name>-config`, mounted read-only at
  `/etc/app` and served by nginx with `Cache-Control: no-store`. The app fetches it before
  rendering. One image runs in every environment, nothing is templated at container start (the
  root filesystem stays read-only), and a checksum annotation rolls config changes out through
  the canary like a new image. The image carries `public/config.json` as a default for
  `docker run`.
- **Canary without analysis.** The platform's `forge-http-health` reads the contract metrics
  (`http_requests_total`, `http_request_duration_seconds`), which a static site does not emit;
  with "no data counts as a pass" it would always pass and give false confidence. Traefik's
  per-service metrics cannot help either: without a traffic router the stable and canary pods
  sit behind one Service, so Traefik sees one mixed series, and a broken frontend release usually
  still returns 200s (the failure is in the browser). So the chart uses the same `rollout:` keys
  as the service charts with `analysis.enabled: false`: 50 % of the pods, a 30 s pause (5 m in
  prod from the promotion workflow) during which `kubectl argo rollouts abort` rolls back, then
  100 %. Readiness gates each step. A future frontend-aware ClusterAnalysisTemplate can be
  switched on through values only (`rollout.analysis.enabled/template/args`).
- **No Grafana dashboard.** The RED dashboard has nothing to show without `/metrics`. Ingress
  traffic for the app is in Traefik's metrics; a Traefik-based dashboard for websites is a
  possible later addition (it needs a dashboard template in `observability/dashboards/`).

## How to test it

With a portal backend running locally (`cd portal && GITHUB_TOKEN=placeholder yarn workspace
backend start`; the Keycloak and GitOps steps only log what they would do):

```sh
node scripts/render-template.mjs templates/react-app /tmp/out my-web   # scaffolder dry-run API
cd /tmp/out
pnpm install --frozen-lockfile && pnpm lint && pnpm test && pnpm build
docker build -t my-web . && docker run --rm -d -p 8080:8080 --read-only --tmpfs /tmp \
  --user 10001:10001 --cap-drop ALL --security-opt no-new-privileges my-web
curl 127.0.0.1:8080/healthz && curl 127.0.0.1:8080/config.json   # IPv4 listener
helm lint charts/my-web
helm template my-web charts/my-web | kubeconform -strict -summary -schema-location default \
  -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'
trivy image --severity CRITICAL --ignore-unfixed --exit-code 1 my-web
```

## Maintaining

- `pnpm-lock.yaml` is generated from a render: render, `pnpm install`, copy it back. It,
  `nginx/**` and `charts/*/templates/**` are copied without Nunjucks.
- The chart's `_helpers.tpl`, `service.yaml`, `ingress.yaml`, `hpa.yaml` and the `rollout:` values
  keys mirror `nestjs-service`; keep them in step when the contract changes.
- pnpm 12 rejects packages younger than a day (`minimumReleaseAge`).
