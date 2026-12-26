# 0015. Bring your own apps: registration, a shared chart, and a tiered contract

- **Status:** Accepted
- **Date:** 2026-12-21

## Context
Teams already run services, micro-frontends, shared libraries, their own auth, API gateway and
database. Anchorlane deploys only what its golden paths generate ([ADR 0007](0007-service-delivery-gitops-repo.md)
assumes one GitOps repo and one org). Teams want to register existing apps from the portal, and
Anchorlane must work both as one shared instance and as a copy installed by one team
([design](../byo/design.md) §1). The [service contract](../architecture/service-contract.md) (port 8080,
`/healthz`, `/metrics`, Keycloak JWT) is more than many existing apps meet, so the full contract
cannot be a gate for them.

## Decision
1. **Register existing apps by git URL.** The portal's "Bring your own app" template is the only
   entry point. Anchorlane does not generate repos for these apps.
2. **Anchorlane never commits to a team's source repo.** Catalog entries live in the team's
   GitOps repo ([ADR 0029](0029-register-a-ready-made-image.md)). The only repos Anchorlane writes to are the team's GitOps repo and the Anchorlane config repo.
3. **One shared chart, `anchor-app`,** driven by values and checked by `values.schema.json`. Each app
   is a values file, not a copied chart.
4. **Tiers instead of a gate.** An app gets tier 0 (catalogued), 1 (deployable), 2 (observable) or
   3 (secured). The tiers map to a Tech Insights scorecard: Bronze, Silver and Gold. Golden paths
   meet all tiers on day one. The [BYO contract](../byo/contract.md) defines the checks.
5. **Monitoring is always added.** Anchorlane adds RED metrics, logs, resource metrics and a health probe
   to every app. Auth, gateway and database are opt-in fallbacks.

## Alternatives considered
- **Onboarding PRs into each team repo.** Anchorlane would add a Dockerfile, CI and chart to the team's
  repo. Rejected: it changes code the team owns, and it fails for repos Anchorlane cannot write to.
- **One strict contract for all apps.** Every app must expose `/healthz`, `/metrics` and JWT auth
  on port 8080. Rejected: most brought-in apps cannot meet it without code changes, so they would
  never reach the platform.
- **Cloud Native Buildpacks.** Builds without a Dockerfile. Rejected for now: it adds a builder
  choice per stack, and an Anchorlane stack Dockerfile is simpler to review ([ADR 0016](0016-in-cluster-builds-argo-workflows-buildkit.md)).

## Consequences
- Teams keep their repos as they are. Anchorlane depends on the contract tiers, not on team code.
- A tier 1 app can run without `/metrics`. Its RED data comes from Traefik.
- The tier checks need a scorecard in week 12. Until then, tiers are documentation only.
- Anchorlane must keep one route table and one chart in step with every tier. Changes to tiers need an ADR.
