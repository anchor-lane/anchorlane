# Manual baseline: one service without Anchorlane

How the "Manual setup of the same service (baseline)" row in [metrics](metrics.md) is measured.
One person sets up a service **by hand** to the same standard a golden-path template produces,
and times each step. The result is compared with Anchorlane's create-to-live time.

The steps and their commands are in the [run sheet](manual-baseline-run.md). Record the times
there, not here. This page is the specification the run sheet follows.

## Rules
- **Same result as the template.** The service must meet the
  [service contract](architecture/service-contract.md) and end in the same state as
  `products-api`: CI green with a signed image, live over HTTPS through Argo CD, Keycloak client
  and roles, Grafana dashboard, catalog entry with TechDocs.
- **Copying is allowed, generating is not.** Copy from an existing service repo
  (`dev-forge-tiger/products-api`), as a team without a portal would. Do not use the portal,
  the `templates/` folder or the `forge:*` actions.
- **Count the work, not the waiting you cannot avoid.** CI runs and Argo CD syncs are part of the
  time, as they are for Anchorlane.
- **Stop the clock for breaks and for platform outages.** A break is a pause you choose. A
  platform outage (a stopped cluster, a service down for reasons unrelated to the work) is also
  a pause: it is not part of the manual work. Log each pause in the run sheet with its reason.
- **Record what went wrong.** Mistakes and their fixes are part of the baseline.

Service name: `baseline-api`, owner `team-orders`, platform on kind (`make up`).

## Steps
Write the clock time (UTC) when each step starts and when it is done. The **Started** time of a
step is the **Done at** time of the step before it. "Removed by Anchorlane" names what does it instead.

| # | Step | Removed by Anchorlane | Done at |
|---|---|---|---|
| 0 | Start the clock | | |
| 1 | Create `dev-forge-tiger/baseline-api` (public) | `publish:github` | |
| 2 | Copy the code from `products-api`; rename the service everywhere (package name, roles `baseline-api:read/write`, metrics labels, OpenAPI title, `openapi.json`, chart folder) | `fetch:template` | |
| 3 | Check the `Dockerfile` (multi-stage, non-root, pinned base) and `.dockerignore` | `fetch:template` | |
| 4 | Database schema and first migration for the new service (replace the copied migration) | `fetch:template` | |
| 5 | Tests: health, metrics, a protected route answering 401 without a token; `pnpm test` passes | `fetch:template` | |
| 6 | Helm chart `charts/baseline-api/` (Rollout canary, Service, Ingress with TLS, HPA, ServiceMonitor, CloudNativePG database, pull secret); `helm lint` and `helm template \| kubeconform` pass | `fetch:template` | |
| 7 | `.github/workflows/ci.yml` and `promote.yml` calling the reusable workflows at `ci-v2.2` | `fetch:template` | |
| 8 | `catalog-info.yaml`: owner, system, lifecycle, API, Argo CD, Grafana, Kubernetes and TechDocs annotations | `fetch:template` | |
| 9 | `docs/index.md`, `mkdocs.yml`, `README.md` | `fetch:template` | |
| 10 | Commit (`feat: initial commit`), push to `main`, CI green (image built, scanned, signed); then protect `main` (pull request required, linear history, no force-push, no deletion) | `publish:github` + CI | |
| 11 | Keycloak (realm `forge`): client `baseline-api` with redirect `https://baseline-api.dev.forge.localtest.me/*`, client roles `baseline-api:read` and `:write`, roles granted to group `team-orders` | `forge:keycloak:create-client` | |
| 12 | forge-gitops: `dev/baseline-api/config.yaml` and `values.yaml` (team, repo, chart path, image tag from step 10, host, OIDC issuer and audience), pull request, merge | `forge:gitops:add-app` | |
| 13 | Argo CD syncs `baseline-api-dev`; database up; `https://baseline-api.dev.forge.localtest.me/healthz` returns 200 | CI + Argo CD | |
| 14 | Grafana: RED dashboard for `baseline-api` in namespace `team-orders-dev`, folder `Services` | `forge:grafana:create-dashboard` | |
| 15 | Backstage: register `catalog-info.yaml`; the TechDocs page builds | `catalog:register` | |
| 16 | Run the end-state checks in the run sheet, then stop the clock | | |

Steps 1 and 10 are ordered so that the first commit can land on an empty repo: the protection
rule is applied after the first push, because an empty repo has no pull request to merge.

**Commands:** each step's commands are in the [run sheet](manual-baseline-run.md#commands-for-each-step).
Use SSH for git (`gh config set git_protocol ssh`), so pushes do not ask for a password.

## Result

**Active time = step 16 time − step 0 time − total of the pauses.** The run sheet has the
calculation command and the table row for [metrics](metrics.md).

Record the number of mistakes that needed a fix, with their times, in the run sheet's Mistakes
table.

Result of the run on 2026-12-21 (the same row is in [metrics](metrics.md)):

| Manual setup of the same service (baseline) | | 59 min 02 s active, one timed run on 2026-12-21, kind, 1 mistake | Timed by hand: [manual baseline](manual-baseline.md), times in [run sheet](manual-baseline-run.md). Wall clock 2 h 17 min 52 s (03:30:11 to 05:48:03) minus two pauses: a 33 min 04 s break and a 45 min 46 s absence with nothing running. End-state checks passed |

## Clean-up afterwards
Delete the repo, the Keycloak client, the Grafana dashboard and the catalog entity, and remove
`dev/baseline-api/` from forge-gitops with a pull request (Argo CD then deletes the namespace
resources).
