# Implementation roadmap

About 6 weeks of evenings and weekends for the core, then 6 more for bringing your own apps (weeks 7 to 12). Each milestone ends demoable. Tick a box only with
evidence (`/milestone-check`).

## Week 0: Project base
- [x] Monorepo layout, CLAUDE.md, project agents and skills
- [x] Architecture overview, service contract draft, ADR log
- [x] Makefile skeleton, kind config, prerequisite check
- [x] Install missing CLIs (kind, kubectl, helm, terraform, trivy, cosign, syft, kubeconform, actionlint, argocd): `make tools`
- [x] Allow rootless Podman to bind ports 80/443 (sysctl, persisted in /etc/sysctl.d)
- [x] Decide ADR 0002 (local domain: `anchor.localtest.me`) and ADR 0003 (Traefik)
- [x] Create the GitHub repo and push ([MohitSG96/anchorlane](https://github.com/MohitSG96/anchorlane), public; now [anchor-lane/anchorlane](https://github.com/anchor-lane/anchorlane), ADR 0023)

## Week 1: Local platform bootstrap
Done when `make up` creates a kind cluster with Argo CD, Traefik (ADR 0003), Keycloak and kube-prometheus-stack.
- [x] `make up` creates the `anchor` kind cluster (idempotent: re-run converges in ~15s)
- [x] Argo CD installed and root app-of-apps applied from `infra/bootstrap/` (11 apps Synced/Healthy)
- [x] Traefik + cert-manager (local CA) serving `*.anchor.localtest.me` over HTTPS
- [x] CoreDNS rewrite so pods reach `*.anchor.localtest.me` via Traefik
- [x] Keycloak with realm `anchor` imported from git
- [x] kube-prometheus-stack + Grafana + Loki (17/17 targets up, logs from all namespaces)
- [x] `make down` cleans up

## Week 2: Backstage running with SSO
Done when the portal is deployed by Argo CD, login goes through Keycloak and GitHub discovery fills the catalog.
- [x] `portal/` created with `@backstage/create-app` (Backstage 1.58, new frontend + backend systems)
- [x] Keycloak OIDC sign-in + resolver (portal, Argo CD, Grafana; group `platform` = admin)
- [x] GitHub App integration and catalog discovery (App `backstage-anchor-lane` in org `anchor-lane`, ADR 0005)
- [x] Portal image built and deployed by Argo CD with PostgreSQL 16 (16.16, schema per plugin)
- [x] TechDocs rendering (the Anchorlane docs, from this repo)

## Week 3: First golden paths (NestJS, Express)
Done when each template creates a repo with Dockerfile, Helm chart, CI and catalog-info, and the service runs in the cluster.
- [x] Service contract confirmed (Helm values and GitOps entry added; ADR 0007)
- [x] `templates/nestjs-service` template + skeleton (`orders-api` created from the portal)
- [x] `templates/express-service` template + skeleton (ADR 0006; `product` created from the portal)
- [x] `reusable-service-ci.yml` v1 (lint, test, build, push, tag bump; tag `ci-v1.1`)
- [x] Generated services (one per template) live through Argo CD (`orders-api`, `product`; see metrics.md)

## Week 4: Custom scaffolder actions
Done when the Keycloak client, Grafana dashboard and GitOps PR are created automatically by the template.
- [x] `anchor:keycloak:create-client` (live-checked: `scripts/check-anchor-actions.sh`)
- [x] `anchor:grafana:create-dashboard` + RED dashboard template (live-checked)
- [x] `anchor:gitops:add-app` (opened GitOps PRs for both services)
- [x] Unit tests + dry-run for all three (37 tests, msw; template dry-runs)

## Week 5: More templates + supply chain
Done when FastAPI, React (Vite) and library templates exist and Trivy, Cosign and SBOM run in the reusable workflow.
- [x] `fastapi-service` (`inventory-api` created from the portal, live through Argo CD)
- [x] `react-app` (React + Vite single-page app; [ADR 0009](adr/0009-react-vite-and-nextjs-frontend-templates.md); `web` live)
- [x] `ts-library` + private npm registry (GitHub Packages, [ADR 0010](adr/0010-library-registry-github-packages.md); `@anchor-lane/utils`)
- [x] Trivy gate, Cosign keyless signing, Syft SBOM (`ci-v2`; Kyverno rejects unsigned images in prod, verified live)
- [x] Promotion PR to prod + automatic rollback ([ADR 0012](adr/0012-promotion-and-canary-rollouts.md); `product` promoted to prod; a broken release aborted automatically in dev, see [metrics](metrics.md))

## Week 6: Cloud mode + polish
Done when Terraform brings up EKS, and the README, architecture docs, demo video and measured metrics are finished.
- [x] Terraform VPC/EKS/IAM ([ADR 0014](adr/0014-cloud-mode-eks.md); `make cloud-up` brought up EKS with the full platform on 2026-12-20, then `make cloud-down`; see [metrics](metrics.md))
- [x] README, architecture docs final
- [x] Metrics measured (`docs/metrics.md`)
- [ ] 3-minute demo video ([script](demo-script.md))

## Weeks 7 to 12: Bring your own apps (BYO)
Teams register apps they already have (services, micro-frontends, libraries, and optionally
their own auth, API gateway and database) from any git host and any OCI registry. Anchorlane deploys
them and always adds the mandatory monitoring. Design: [BYO overview](byo/index.md).

## Week 7: BYO design + foundation
Done when a team is onboarded through a merged PR and a secret entered in the portal reaches a
Kubernetes Secret and nothing else.
- [x] BYO docs (`docs/byo/`) and ADRs 0015 to 0019 accepted
  - Accepted on 2026-12-22 once Week 7 was built and tested; ADR 0020 (repo credentials) was added and accepted the same day.
- [x] Install config: org, domain, GitOps repos, registry and Cosign key are values, not hardcoded `anchor-lane`
  - The portal's GitOps repo and org follow `install` since PR #20; `registry` and `cosign` are defined now and used from week 9. Golden-path templates keep the current values.
- [x] Team onboarding: `teams/<team>.yaml` PR → namespaces, AppProject, NetworkPolicy, ResourceQuota, Argo CD repo credentials ([ADR 0018](adr/0018-team-tenancy-and-onboarding.md))
  - Team `acme` onboarded through PR #17 (sync order fixed in #18). Repo credentials go through the portal secrets endpoint (PR #21, [ADR 0020](adr/0020-byo-repo-credentials-via-secrets-endpoint.md)); tested on kind, Argo CD uses them for `byo-acme` only.
- [x] Shared `anchor-app` chart with `values.schema.json` (passes `helm lint` and kubeconform)
  - All four `charts/anchor-app/ci/*.yaml` permutations pass in `make lint`.
- [x] Portal secrets endpoint: values go to a K8s Secret (local) or Secrets Manager (cloud), never to the scaffolder task, logs or git ([ADR 0017](adr/0017-byo-secrets-intake.md))
  - Verified locally on 2026-12-22, no copies found in logs, database, events or git. The Secrets Manager path has been checked only with the IAM policy simulator.

## Week 8: "Use my image" + monitoring baseline
Done when a prebuilt image from a team registry runs in `byo-<team>-dev` with RED metrics, logs and
a health probe in Grafana, with no change to the app's code.
- [x] `byo-app` template (service kind): git URL, image, port, health paths, `.env` intake per environment
- [x] `anchor:byo:add-app` works with any git host (PR on GitHub, GitLab and Bitbucket; branch push elsewhere)
  - Tested on 2026-12-27 with real accounts on all three: registering and updating an app. A branch push to other hosts is tested only
    against a test server.
- [x] Updates as pull requests: an "Update your own app" form and a script for the team's own pipeline ([ADR 0029](adr/0029-register-a-ready-made-image.md))
- [x] Monitoring baseline: Traefik RED per app, Loki logs, blackbox probe on the health path, alerts, BYO dashboard
  - Verified on kind on 2026-12-27 with `anchor-lane/acme-users`, a private image: health, traffic, latency, resources and logs show in
    Grafana, and the app's code did not change. Answered over HTTPS 138 s after the merge; updates ran 132 s and 178 s after theirs.

## Week 9: Build from repo
Done when a push to a team repo is built, scanned, signed and deployed to dev without a manual
step, and a Module Federation shell and one remote run in dev.
- [x] Argo Workflows + BuildKit `anchor-build` workflow: clone, build, Trivy, Syft, Cosign, push ([ADR 0016](adr/0016-in-cluster-builds-argo-workflows-buildkit.md))
- [x] Standard Dockerfiles for repositories without one, chosen by the build itself
- [x] The portal looks for new commits, starts builds and writes the new version to Git ([ADR 0030](adr/0030-builds-without-credentials-in-the-build.md)), with a page of builds and "Build now"
  - Verified on kind on 2026-12-27 with a public app on GitLab and GitLab's registry: the build started 3 s after the merge, and the app was ready 3 min 41 s after it. No Dockerfile, no change to its code
- [ ] Teams set up and changed in the portal: members, sources, GitOps repository and registries of their choice ([ADR 0031](adr/0031-teams-are-set-up-in-the-portal.md))
- [ ] "Start here": one page that leads a new user to a running app and always shows the next step
- [ ] Frontends built per environment with that environment's `VITE_*` values

## Week 10: Routing, migrations, opt-in platform services
Done when a full sample stack (gateway, services, shell and remotes) is served through the
team's own gateway in dev.
- [ ] Route table in the portal, written to the team's gateway config file or to Traefik path rules
- [ ] Optional database migration command, run as an Argo CD PreSync Job
- [ ] Opt-in fallbacks: Keycloak client, Traefik routing, CloudNativePG database

## Week 11: Prod + portal health
Done when a BYO app is promoted to prod, an unsigned image is refused there, and its health
shows on the entity page.
- [ ] Brought images scanned and signed by Anchorlane before prod; Kyverno key-based attestor for BYO namespaces
- [ ] "Promote" button opens the prod change in the team's GitOps repo
- [ ] Entity page: Kubernetes tab, Argo CD card (dev and prod), Grafana alert and dashboard cards, logs link ([ADR 0019](adr/0019-portal-health-cards-and-grafana-viewer-token.md))

## Week 12: Libraries, offboarding, scorecard
Done when a library is catalogued, an app is removed cleanly, and the scorecard shows a
golden-path service at Gold next to a BYO app at its own tier.
- [ ] Libraries registered as catalog entries with repo and release links
- [ ] "Remove app": GitOps folder, Secrets, dashboard and catalog entry deleted
- [ ] Token expiry warnings in the portal
- [ ] BYO tier scorecard (Tech Insights; [tiered contract](byo/contract.md))
- [ ] BYO onboarding time measured (`docs/metrics.md`)

## Stretch
- [ ] `nextjs-app`: Next.js with server rendering (paused 2026-12-20; [ADR 0009](adr/0009-react-vite-and-nextjs-frontend-templates.md))
- [ ] Module Federation runtime remote registry (one build for every environment)
- [ ] OpenTelemetry auto-instrumentation + Tempo traces for BYO apps
- [ ] Webhook build trigger (Argo Events) next to polling
- [ ] Per-frontend PR preview environments, torn down on merge
- [ ] Cost per service (OpenCost)
