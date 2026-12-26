# BYO contract

- **Status:** Proposed. Planned for week 12 (scorecard). Tier checks are defined here; the
  scorecard itself is not built.
- **Decision:** [ADR 0015](../adr/0015-byo-apps-and-tiered-contract.md) (tiers, not a gate)
- **Full contract:** [service contract](../architecture/service-contract.md), which golden
  paths follow.

Brought-in apps do not have to meet the full service contract. Each app gets a tier. A higher
tier means Anchorlane can do more for it. A tier is reached when every check in it and in the tiers
below passes.

## Tiers

| Tier | Name | Meaning |
|---|---|---|
| 0 | Catalogued | Anchorlane knows the app: owner, source repo, lifecycle. It is not deployed. |
| 1 | Deployable | Anchorlane deploys the app from an image. Any port and any health path work. |
| 2 | Observable | Anchorlane's zero-change monitoring works for the app. App `/metrics` is optional. |
| 3 | Secured | Prod-ready: signed by Anchorlane, secrets by reference only, auth present. |

## Scorecard mapping

The tier is shown as a Tech Insights scorecard in the portal. The grades use the Backstage
Bronze, Silver and Gold names:

| Tier | Grade |
|---|---|
| 0 | Not scored |
| 1 | Bronze |
| 2 | Silver |
| 3 | Gold |

Golden-path services meet every check on day one, so they score Gold from the start.

## Checks per tier

| Tier | Check | How it is verified |
|---|---|---|
| 0 | Catalog entity has an owner group, a system, a source repo URL and a lifecycle | Catalog entry in the Anchorlane-side file |
| 0 | Source credential is read-only (token scope or deploy key without write) | Credential type and scope, checked when the credential is saved |
| 1 | An image exists in the team registry, referenced by tag or digest | `values.yaml` `image` field; Argo CD can pull it |
| 1 | A port is declared | `port` value |
| 1 | The health path returns 200 | Probe on `probes.livenessPath` |
| 1 | The Argo CD app `<team>--<name>-dev` is Synced and Healthy in `byo-<team>-dev` | Argo CD status |
| 2 | Traefik RED series exist for the app (apps with an ingress) | Prometheus query on Traefik metrics by service |
| 2 | Pod logs arrive in Loki | Loki query by namespace and app label |
| 2 | The blackbox probe on the health path is up | `Probe` status |
| 2 | The BYO dashboard renders for the app | `anchor:grafana:create-dashboard` result |
| 2 | Alerts exist for probe down and 5xx ratio | PrometheusRules for the team |
| 3 | Prod runs only images signed by Anchorlane (digest admitted by Kyverno) | Kyverno admission in `byo-<team>-prod` |
| 3 | The image has a Trivy result with no fixable CRITICAL, and a Syft SBOM | Attestations on the digest |
| 3 | No plaintext secret values in `values.yaml`. Keys named like `*PASSWORD*` or `*TOKEN*` are refused. | Kyverno CLI check in CI, and the form |
| 3 | Secrets are referenced by Secret name only | `envFromSecret` values |
| 3 | Auth is present: the app's own auth is declared, or an Anchorlane Keycloak client exists | Form fields and the client record |
| 3 | Token expiry is recorded and not past | Expiry date stored with the credential |

Tier 2 and 3 checks that depend on a feature being built (for example signing in week 11) stay
unscored until that feature exists.

## What Anchorlane requires, assumes and never touches

| | Items |
|---|---|
| **Requires** | A git URL Anchorlane can read with a read-only credential. Either an image, or a Dockerfile in the repo (or the Anchorlane stack Dockerfile). A port and a health path that returns 200. Plain env values and Secret names in the form. |
| **Assumes** | The app listens on its declared port. It runs as non-root and writes only to `/tmp`, because the chart sets the same defaults as the full contract. Logs go to stdout. A migration command, if given, is safe to run before every sync. |
| **Never touches** | The team's source repo: no commits, branches, tags or PRs. The `.env` and `.npmrc` files in the repo, which Anchorlane never reads. The app's code and auth logic. The team's data, except through the migration command the team supplies. |

Anchorlane writes to the team's GitOps repo and to the team's gateway config only through the
ConfigMap that the chart mounts. Those are the only repos it writes to.

## Contrast with the full service contract

The [full service contract](../architecture/service-contract.md) is the rule for golden paths.
The BYO contract is smaller, because it is a floor, not a standard.

| Item | Full contract (golden paths) | BYO contract |
|---|---|---|
| Port | `8080` (`PORT`) | Any; declared per app |
| Liveness | `GET /healthz` | Any path returning 200; required |
| Readiness | `GET /readyz` | Optional; defaults to the liveness path |
| Metrics | `GET /metrics` required | Optional; RED comes from Traefik |
| Auth | Keycloak JWT required | Own auth, or Anchorlane's Keycloak client |
| OpenAPI `/docs` | Required | Not required |
| Catalog | `catalog-info.yaml` in the repo | Anchorlane-side catalog file; the repo is never written to |
| Image build | Anchorlane CI (GitHub Actions), keyless signature | Anchorlane builds in-cluster (build from repo), or the team's image is signed by Anchorlane's key |
| Security defaults | Non-root UID 10001, read-only root filesystem | The same defaults, applied by the chart |

## Related

- [Bring your own apps](index.md)
- [Security](security.md)
- [ADR 0015](../adr/0015-byo-apps-and-tiered-contract.md)
