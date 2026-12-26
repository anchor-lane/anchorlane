# Service contract

**Status:** Confirmed in week 3; week 5 adds canary releases, the GHCR pull secret, signed images
and prod ([ADR 0011](../adr/0011-supply-chain-signing-and-admission.md),
[ADR 0012](../adr/0012-promotion-and-canary-rollouts.md)); `ci-v2.2` adds git-tag and release-branch
releases ([ADR 0013](../adr/0013-release-models-tags-and-release-branches.md)). Changes need an ADR and must be
applied to every template.

This is what the platform (Helm chart, Prometheus, Grafana dashboard, Keycloak, Argo CD,
Backstage) assumes about every scaffolded service. `nestjs-service`, `express-service` and
`fastapi-service` must behave identically from the outside. The frontend templates
([ADR 0009](../adr/0009-react-vite-and-nextjs-frontend-templates.md)) follow part of it: `nextjs-app` follows the runtime, Kubernetes, chart
and catalog parts (no database or OpenAPI by default); `react-app` serves static files, so it
follows the port and probes, Kubernetes, chart and catalog parts. Both use catalog
`spec.type: website` and provide no API.

## Runtime
| Item | Value |
|---|---|
| Container port | `8080` (env `PORT`) |
| Liveness | `GET /healthz` -> 200 when the process is alive (no dependency checks) |
| Readiness | `GET /readyz` -> 200 only when dependencies (DB) are reachable, else 503 |
| Metrics | `GET /metrics` on the same port, Prometheus text format |
| OpenAPI | spec at `/openapi.json`, UI at `/docs` |
| Logs | JSON lines to stdout: `level`, `msg`, `time`, `trace_id` when present; request URLs without their query string |
| User | non-root UID 10001, read-only root filesystem, `/tmp` as emptyDir |

## Metrics (shared names so one RED dashboard works for every stack)
- `http_requests_total{method, route, status}` counter
- `http_request_duration_seconds{method, route, status}` histogram
  (buckets 0.005 .. 10s)
- `route` is the route template (`/orders/:id`), never the raw path

## Auth
- Bearer JWT from Keycloak realm `anchor`, validated against the realm JWKS
  (`${OIDC_ISSUER_URL}/protocol/openid-connect/certs`), checking `iss`, `aud`/`azp` = client ID, `exp`
- Env: `OIDC_ISSUER_URL`, `OIDC_AUDIENCE`
- `/healthz`, `/readyz`, `/metrics`, `/openapi.json`, `/docs` (with the pages under it) are
  unauthenticated
- "Sign in with Keycloak" on `/docs`, in dev only ([ADR 0022](../adr/0022-swagger-ui-keycloak-sign-in.md)):
  Swagger UI's Authorize runs the OAuth2 authorization code flow with PKCE (S256) against the
  service's public client; there is no client secret anywhere
  - Env `DOCS_SIGN_IN` (default `false`) turns it on. The chart sets it to `true` when the namespace
    ends in `-dev` and to `false` otherwise
  - Every protected operation accepts the security scheme `bearer` (paste a token, as `curl` users send
    it). With sign-in on, the served document adds `oauth2`
    (`${OIDC_ISSUER_URL}/protocol/openid-connect/auth` and `.../token`, no scopes) as an alternative
    and Swagger UI's client ID is `OIDC_AUDIENCE`. The committed `openapi.json` has `bearer` only
  - The OAuth2 redirect page is served under `/docs/` (`/docs/oauth2-redirect.html`; FastAPI:
    `/docs/oauth2-redirect`), which the client's `<origin>/docs/*` redirect URI allows. The browser
    builds the redirect URL from its own address: the service sees plain HTTP behind Traefik and
    must not build it
- `/docs` loads its scripts and styles from the service itself, never from a CDN, and other sites
  cannot frame it (`Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`)
- Tokens of a service's client carry only that client's roles (Keycloak `fullScopeAllowed: false`), so
  another service refuses them. A web app that calls services has full scope (`fullScope: true`)
- Default roles created by the scaffolder: `<name>:read`, `<name>:write`

## Configuration (env vars)
`PORT`, `LOG_LEVEL`, `OIDC_ISSUER_URL`, `OIDC_AUDIENCE`, `DOCS_SIGN_IN`, `DATABASE_URL` (secret, from a
Kubernetes Secret), plus service-specific vars documented in the service README.

## Kubernetes
- Namespace: `<team>-<env>` with `<env>` `dev` or `prod`, where `<team>` is the owning group's
  name (preview: `pr-<number>`)
- Workload: an Argo Rollouts `Rollout` (`argoproj.io/v1alpha1`), not a Deployment; same pod
  template. Canary strategy without a traffic router (the Service balances over stable and canary
  pods, so the weight is a share of replicas): `setWeight` -> optional `pause` -> analysis with the
  platform `ClusterAnalysisTemplate` `anchor-http-health` -> 100 %. The chart passes the args
  `service-name` (the chart name), `namespace` (the Rollout's namespace) and `canary-hash`
  (`podTemplateHashValue: Latest`, so only canary pods are judged). A failed analysis aborts the
  rollout and scales the stable version back up. The first release skips the steps
- Images: `imagePullSecrets: [{name: ghcr-pull}]` (Secret copied into every `*-dev` and `*-prod`
  namespace by Kyverno), so GHCR images may stay private. In `*-prod` Kyverno admits only images
  signed by the platform CI (ADR 0011); `*-dev` audits
- Labels: `app.kubernetes.io/name`, `app.kubernetes.io/part-of: <system>`,
  `app.kubernetes.io/version`, `backstage.io/kubernetes-id: <name>`
- Ingress: class `traefik`, host `<name>.<env>.anchor.localtest.me` locally (`<name>.dev.<domain>`,
  `<name>.prod.<domain>`) ([ADR 0002](../adr/0002-local-ingress-domain.md)), TLS via cert-manager; no controller-specific annotations except Traefik's
- Resources: requests and limits always set; HPA on CPU (min 1, max 3 by default), targeting the
  `Rollout`
- ServiceMonitor selects the Service by `app.kubernetes.io/name`, port name `http`
- Trust: the chart mounts the ConfigMap `anchor-ca` (key `ca.crt`, distributed to every
  namespace by trust-manager, optional) and points the runtime at it (Node:
  `NODE_EXTRA_CA_CERTS`; Python: `SSL_CERT_FILE`), so JWKS calls to Keycloak work with the local CA.
  `SSL_CERT_FILE` replaces Python's default trust store and the ConfigMap holds only the local CA,
  so the Python template adds that file to the public CAs (certifi) in its own SSL context and
  skips it when the ConfigMap is absent

## Helm chart values (the interface GitOps and CI write to)
Every service chart lives at `charts/<name>/` and accepts at least:
```yaml
image:
  repository: ghcr.io/<org>/<name>
  tag: <git sha>            # CI bumps this in the GitOps repo
ingress:
  host: <name>.<env>.anchor.localtest.me
oidc:
  issuerUrl: https://keycloak.anchor.localtest.me/realms/anchor
  audience: <name>          # Keycloak client ID
database:
  enabled: true             # CloudNativePG Cluster <name>-db; DATABASE_URL from Secret <name>-db-app, key uri
resources: {}               # requests and limits; chart defaults are set
autoscaling: { minReplicas: 1, maxReplicas: 3, targetCPUUtilizationPercentage: 70 }
imagePullSecrets: [{ name: ghcr-pull }]   # [] for public images only
rollout:
  canaryWeight: 50          # % of replicas on the new version during the canary step (1..100)
  pause: 30s                # wait before the analysis; "" = none. Prod: 5m (written on first promotion)
  analysis:
    enabled: true
    template: anchor-http-health   # ClusterAnalysisTemplate
    args: {}                # other template args as strings: interval, count, failure-limit,
                            # rate-window, max-error-ratio, max-p95-seconds
```
Dev keeps the template defaults (3 measurements 30 s apart, about 2 minutes per release). Prod
lengthens the release in `prod/<name>/values.yaml`, e.g.
`rollout: { pause: 5m, analysis: { args: { interval: 1m, count: "10" } } }`. Keep `pause` at least
the template's `rate-window` (2m) in prod so the first measurement sees canary traffic.

## GitOps entry ([ADR 0007](../adr/0007-service-delivery-gitops-repo.md))
In `anchor-lane/gitops`, one folder per service and environment:
```
<env>/<name>/config.yaml   # name, team, repoURL, chartPath, targetRevision
<env>/<name>/values.yaml   # Helm values above; CI updates image.tag
```
`dev/` is written by the scaffolder and by CI on every build of `main` (not of release branches). `prod/` is written only by
the promotion pull request (`reusable-promote.yml`, branch `promote-<name>-prod`); the first one
creates the folder from the dev entry with host `<name>.prod.<domain>` and `rollout.pause: 5m`,
later ones change `image.tag` only.

## CI callers ([ADR 0011](../adr/0011-supply-chain-signing-and-admission.md), [ADR 0012](../adr/0012-promotion-and-canary-rollouts.md), [ADR 0013](../adr/0013-release-models-tags-and-release-branches.md))
Every service repo has two thin callers of this repo's reusable workflows at tag `ci-v2.4`:
- `.github/workflows/ci.yml` (`push` to `main` and `release/**`, `pull_request`) -> `reusable-service-ci.yml` with `service-name`, `language`
  (`node` | `python`), `gitops-repo`; grants `permissions: { contents: read, packages: write,
  id-token: write }` (`id-token` for the Cosign keyless signature). Images must pass the Trivy
  gate: no CRITICAL vulnerability that has a fix. `main` publishes, signs and deploys to dev;
  `release/*` publishes and signs only. Image tags (`<sha>`) are never overwritten.
- `.github/workflows/promote.yml` (`workflow_dispatch` with optional input `ref`, and `release:
  published`) -> `reusable-promote.yml` with `service-name`, `ref` (git tag, branch or commit;
  empty = what runs in dev), `gitops-repo`, `domain`; grants `permissions: { contents: read,
  packages: read }`. Only images signed by CI on `main` or `release/*` can be promoted.
Both pass the org secrets `ANCHOR_APP_CLIENT_ID` and `ANCHOR_APP_PRIVATE_KEY`.
An ApplicationSet turns each folder into the Argo CD Application `<name>-<env>` in
namespace `<team>-<env>`, project `services`.

## Catalog (`catalog-info.yaml`)
```yaml
metadata:
  annotations:
    github.com/project-slug: <owner>/<name>
    backstage.io/techdocs-ref: dir:.
    backstage.io/kubernetes-id: <name>
    argocd/app-name: <name>-dev           # the prod app is <name>-prod
    grafana/dashboard-selector: "tags @> '<name>'"
spec:
  type: service
  lifecycle: experimental
  owner: group:<team>
  system: <system>
  providesApis: [<name>-api]
```

## BYO apps
Proposed (week 7 onwards; [ADR 0015](../adr/0015-byo-apps-and-tiered-contract.md)). Apps that
teams bring to Anchorlane follow the tiered [BYO contract](../byo/contract.md) instead of this full
contract. The BYO contract sets no fixed port or metrics path and does not require Keycloak
auth. Golden paths still follow this contract.
