# Bring your own apps (BYO)

- **Status:** Proposed. Planned for weeks 7 to 12 ([roadmap](../roadmap.md)). Not built yet.
- **Decisions:** [0015](../adr/0015-byo-apps-and-tiered-contract.md), [0016](../adr/0016-in-cluster-builds-argo-workflows-buildkit.md), [0017](../adr/0017-byo-secrets-intake.md), [0018](../adr/0018-team-tenancy-and-onboarding.md), [0019](../adr/0019-portal-health-cards-and-grafana-viewer-token.md)

## What it is

Today Anchorlane deploys only what its golden-path templates generate. BYO lets a team register
apps it already has: services, micro-frontends, API gateways, shared libraries, and optionally
its own auth, gateway and database. The apps can live in any git host (HTTPS or SSH) and be
pushed to any OCI registry.

A team registers an app from the portal with its own environment values, URLs and credentials.
Anchorlane deploys the app through Argo CD, the same way it deploys generated services.

## Who it is for

Anchorlane runs in one of two ways. Both use the same code. Only the install values differ.

| Setup | Who runs it | What the install values name |
|---|---|---|
| Shared instance | One platform team; many teams register into it | Anchorlane's org, domain, GitOps repos and registry |
| Self-installed copy | One team or company, on its own cluster | Its own org, domain, GitOps repos and registry |

The org, domain, GitOps repos, registry and Cosign key are install values. Nothing is hardcoded
to one organisation.

## What a team brings and what Anchorlane adds

| Part | Provided by | Notes |
|---|---|---|
| Source repo | Team | Anchorlane reads it with a read-only credential. Anchorlane never commits to it. |
| Image | Team ("use my image") or Anchorlane ("build from repo") | Anchorlane builds in the cluster and pushes to the team's registry |
| Port and health path | Team | The form prefills the port from the Dockerfile `EXPOSE` line |
| Env values | Team | Plain values go to the GitOps `values.yaml`. Secret values go through the secrets endpoint. |
| Monitoring | **Anchorlane, always** | RED metrics per route, logs, CPU, memory, restarts, a probe on the health path, alerts |
| Auth | Team's own auth, or an Anchorlane Keycloak client (opt-in) | Anchorlane never changes the team's auth code |
| Routing | Team's gateway, or Traefik path rules (opt-in) | One route table in the portal |
| Database | Team's database, or an Anchorlane CloudNativePG cluster (opt-in) | `DATABASE_URL` is a secret reference |
| Migrations | Team command run as an Argo CD hook (PreSync, or a Sync hook after the database when CNPG is used), or outside Anchorlane | Asked on the form |

Monitoring is the only part that is not optional. The other three are fallbacks a team can
switch on.

## Decisions

| # | Topic | Decision | Where |
|---|---|---|---|
| 1 | Entry point | The portal registers an existing app by git URL | [Design](design.md) §4 |
| 2 | Catalog | Catalog entries live in an Anchorlane-side file. Anchorlane never commits to team repos. | [ADR 0015](../adr/0015-byo-apps-and-tiered-contract.md) |
| 3 | Who runs Anchorlane | Shared instance and self-installed copy, both from config | [Design](design.md) §1 |
| 4 | Git hosts and registries | Any git URL (HTTPS or SSH) and any OCI registry | [ADR 0016](../adr/0016-in-cluster-builds-argo-workflows-buildkit.md) |
| 5 | Git credentials | Username and access token, or SSH deploy key with known_hosts. No account passwords. Read-only for source. | [Security](security.md) |
| 6 | Images | Per app: "build from repo" or "use my image" | [Design](design.md) §4, §5 |
| 7 | Build engine | Argo Workflows and rootless BuildKit | [ADR 0016](../adr/0016-in-cluster-builds-argo-workflows-buildkit.md) |
| 8 | Build trigger | A "Build & deploy" button and a polling CronWorkflow | [ADR 0016](../adr/0016-in-cluster-builds-argo-workflows-buildkit.md) |
| 9 | Missing Dockerfile | An Anchorlane-maintained, hardened Dockerfile per stack, used at build time only | [Design](design.md) §5 |
| 10 | Frontends | Each micro-frontend is built per environment with that environment's `VITE_*` values | [Design](design.md) §5 |
| 11 | `values.yaml` | For services and frontends. Libraries are catalog-only. | [Design](design.md) §3 |
| 12 | Chart | One shared chart, `anchor-app`, driven by values | [Design](design.md) §3 |
| 13 | GitOps target | A repo per registration. PR on GitHub, GitLab and Bitbucket. Branch push elsewhere. Prod always by review. | [ADR 0018](../adr/0018-team-tenancy-and-onboarding.md) |
| 14 | Monitoring | Zero-change baseline. App `/metrics` is scraped only if declared. | [Design](design.md) §7 |
| 15 | Optional parts | Keycloak client, Traefik routing and CloudNativePG are each opt-in | [Design](design.md) §4 |
| 16 | Gateway routes | One route table. Rendered into the team gateway's config, or Traefik rules | [Design](design.md) §4 |
| 17 | Secrets storage | K8s Secret (local) or AWS Secrets Manager with an ExternalSecret (cloud). Never in git, never read back. | [Security](security.md) |
| 18 | Env intake | `.env` parsed in the browser. Secret keys are suggested and the user confirms. The file is not stored. | [Security](security.md) |
| 19 | Prod admission | Brought images are scanned, signed with Anchorlane's key and admitted in prod by digest | [Security](security.md) |
| 20 | Tenancy | Per-team namespaces, AppProject, NetworkPolicy, quota and portal permissions | [ADR 0018](../adr/0018-team-tenancy-and-onboarding.md) |
| 21 | Migrations | Optional. A team command runs as an Argo CD hook: PreSync, or a Sync hook after the Cluster is healthy when CNPG is used. | [Design](design.md) §3 |
| 22 | Credential entry | A separate secrets endpoint. The scaffolder task carries reference names only. | [ADR 0017](../adr/0017-byo-secrets-intake.md) |
| 23 | Portal health | Entity-page cards: Kubernetes, Argo CD, Grafana and logs | [ADR 0019](../adr/0019-portal-health-cards-and-grafana-viewer-token.md) |
| 24 | Contract | Tiers, not a gate: 0 catalogued, 1 deployable, 2 observable, 3 secured | [Contract](contract.md) |

## Week plan

Each week ends with a demo. The checkboxes are in the [roadmap](../roadmap.md).

| Week | Theme | Demo |
|---|---|---|
| 7 | Design and foundation | A team is onboarded by a merged PR. A secret entered in the portal lands in a K8s Secret only. |
| 8 | "Use my image" and monitoring baseline | A prebuilt service runs in `byo-<team>-dev` with RED metrics, logs and a probe in Grafana |
| 9 | Build from repo | A push is built, signed and deployed to dev. A micro-frontend shell and one remote run. |
| 10 | Routing, migrations, opt-ins | A full sample stack is served through the team's gateway in dev |
| 11 | Prod and portal health | Promote to prod. An unsigned digest is refused. Health shows on the entity page. |
| 12 | Libraries, offboarding, scorecard | A library is catalogued. An app is removed cleanly. A tier scorecard is shown. |

## Pages

- [Design](design.md): install config, onboarding, the shared chart, portal template, builds, promotion, monitoring
- [Contract](contract.md): the tiered BYO contract and the scorecard
- [Security](security.md): credentials, secrets, signing and tenancy guardrails
- [Onboarding guide](onboarding-guide.md): step-by-step for a team (planned)
- Architecture: [service contract](../architecture/service-contract.md) (golden paths) and [overview](../architecture/overview.md)
