# Anchorlane architecture overview

What Anchorlane is and how it works, as built. It started from the Anchorlane design doc (Dec 16, 2026);
every place where the build differs from the design is an [ADR](../adr/README.md).

## Overview

Anchorlane is a self-hosted internal developer portal built on Backstage. A developer picks a
golden-path template, fills a short form, and gets a running service: repo, CI pipeline,
signed container image, Helm chart, Keycloak client, Grafana dashboard and Argo CD deployment,
live over HTTPS in about 5 minutes of automated work ([metrics](../metrics.md)).

**Problem.** In a multi-team setup, every new service or frontend starts with days of
copy-paste: a Dockerfile, a pipeline, a gateway route, an SSO client, monitoring. Each team does
it slightly differently, so security and observability drift.

**Solution.** A platform team encodes the "right way" once as golden-path templates. Developers
pick a template in the portal, fill a short form, and get a running service that already follows
the standards. The catalog shows every service, its owner, docs, deploy status and health.

### Goals
- Scaffold a new service to a running deployment in under 10 minutes, with zero manual tickets
- Every scaffolded service ships with CI, SSO, metrics, dashboards and docs on day one
- One catalog showing ownership, dependencies, deploy status and docs for all services
- Everything (cluster, portal, templates, dashboards) defined as code, reproducible with one command

### Non-goals
- Replacing a managed CI/CD vendor or building a custom PaaS
- Multi-cloud; targets are a local kind cluster and AWS EKS
- Production-grade HA for the portal (single replica is fine)

## System architecture

```mermaid
flowchart TB
  dev([Developer])
  kc["Keycloak<br/>OIDC for every UI and service"]

  subgraph portal["Portal: Backstage"]
    ui["UI: catalog, TechDocs,<br/>Argo CD, Kubernetes, Grafana views"]
    scaf["Scaffolder + anchor:* actions"]
    pdb[("PostgreSQL")]
  end

  subgraph source["Source and CI: GitHub"]
    repo["Service repo<br/>(one per service)"]
    ci["Reusable workflows<br/>ci-v2.4"]
    ghcr[("GHCR: signed images<br/>+ SBOM attestations")]
    gitops["gitops<br/>#lt;env#gt;/#lt;name#gt;/{config,values}.yaml"]
  end

  subgraph cluster["Kubernetes: kind locally, EKS in the cloud"]
    argo["Argo CD<br/>app-of-apps + services ApplicationSet"]
    kyv["Kyverno<br/>signature check (prod: enforce)"]
    traefik["Traefik ingress<br/>+ cert-manager TLS"]
    svc["Services: Argo Rollouts canaries<br/>+ CloudNativePG databases"]
    obs["Prometheus, Grafana,<br/>Loki, Alloy"]
  end

  dev -->|form| ui --> scaf
  ui -. sign-in .-> kc
  scaf -->|create repo| repo
  scaf -->|client + roles| kc
  scaf -->|dev entry, PR| gitops
  scaf -->|dashboard| obs
  repo --> ci
  ci -->|build, scan, sign| ghcr
  ci -->|image tag for dev| gitops
  gitops --> argo --> svc
  ghcr -. pull .-> svc
  kyv -. admits .-> svc
  traefik --> svc
  svc -->|metrics, logs| obs
  svc -. validates JWTs .-> kc
```

Four layers, with Keycloak beside all of them as the single identity provider:

- **Portal:** Backstage (new frontend and backend systems) with the Scaffolder and three custom
  actions, the Software Catalog (GitHub App discovery of `anchor-lane`), TechDocs, and
  Argo CD, Kubernetes and Grafana views on each service page; PostgreSQL 16 on CloudNativePG.
- **Source and CI:** each service gets its own GitHub repo whose two workflow files call this
  repo's reusable workflows at a `ci-v*` tag. Images go to GHCR, signed with Cosign; libraries
  publish to GitHub Packages ([ADR 0010](../adr/0010-library-registry-github-packages.md)).
  Deployment state lives in a separate GitOps repo ([ADR 0007](../adr/0007-service-delivery-gitops-repo.md)).
- **Cluster:** Argo CD installs the platform as an app-of-apps and every service through an
  ApplicationSet over the GitOps repo. Traefik routes traffic ([ADR 0003](../adr/0003-traefik-instead-of-ingress-nginx.md)),
  cert-manager issues TLS from a platform CA, Kyverno admits only signed images in prod, and
  Argo Rollouts releases services as canaries.
- **Observability:** Prometheus scrapes every service through its ServiceMonitor, Grafana shows
  the RED dashboard the scaffolder created for it, Loki and Alloy collect logs.

## Golden-path templates

| Template | Stack | Generates |
|---|---|---|
| `nestjs-service` | Node.js 22, NestJS, Prisma, PostgreSQL | REST API with health and readiness probes, Prometheus metrics, Keycloak JWT guard, OpenAPI |
| `express-service` | Node.js 22, Express 5, TypeScript, Prisma, PostgreSQL | The same contract without the framework: small services, webhooks, BFFs ([ADR 0006](../adr/0006-express-golden-path.md)) |
| `fastapi-service` | Python 3.12, FastAPI, SQLAlchemy, Alembic, PostgreSQL | The same contract as NestJS |
| `react-app` | React 19, Vite, TypeScript, nginx | Single-page app with Keycloak login (OIDC + PKCE) calling service APIs with the user's token ([ADR 0009](../adr/0009-react-vite-and-nextjs-frontend-templates.md)) |
| `ts-library` | TypeScript, tsup, semantic-release | Package published to GitHub Packages with changelogs from Conventional Commits |
| `nextjs-app` | Next.js | Paused, not scheduled ([ADR 0009](../adr/0009-react-vite-and-nextjs-frontend-templates.md)) |

Every service template ships what the [service contract](service-contract.md) requires:
- a multi-stage, non-root `Dockerfile` on pinned bases (distroless for Node.js);
- `ci.yml` and `promote.yml` calling the reusable workflows;
- a Helm chart: Argo Rollouts canary, Service, Ingress with TLS, HPA, ServiceMonitor, a
  CloudNativePG database, resource limits and a restricted security context;
- `catalog-info.yaml` with owner, system, API and Argo CD, Grafana, Kubernetes and TechDocs
  annotations;
- `docs/` with `mkdocs.yml`;
- tests for health, metrics and a protected route.

### Custom scaffolder actions ([ADR 0008](../adr/0008-scaffolder-actions-credentials.md))
Each action supports dry-run, and those that create something are idempotent:
- `anchor:scaffolder:preflight`: the first step; checks that the repository name is free and the owner
  has a Keycloak group, before anything is created.
- `anchor:scaffolder:rollback`: the last step, only after a failure; removes what the run created
  ([ADR 0026](../adr/0026-roll-back-failed-service-creation.md)).
- `anchor:keycloak:create-client`: creates the OIDC client and the roles `<name>:read` and
  `<name>:write`, grants them to the owning team's group, and returns the client ID and issuer.
- `anchor:grafana:create-dashboard`: renders the RED dashboard for the service and creates it in
  the `Services` folder. Grafana's home page, **Services and apps**, lists everything without this
  step ([ADR 0027](../adr/0027-dashboards-in-git.md)).
- `anchor:gitops:add-app`: writes `dev/<name>/config.yaml` and `values.yaml` in gitops and
  opens the pull request; the ApplicationSet turns the folder into an Argo CD Application.

## Scaffolding flow

```mermaid
sequenceDiagram
  autonumber
  actor Dev as Developer
  participant S as Backstage Scaffolder
  participant GH as GitHub
  participant KC as Keycloak
  participant G as gitops
  participant GF as Grafana
  participant CI as GitHub Actions
  participant A as Argo CD
  participant K as Kubernetes
  Dev->>S: Pick a template, fill the form (name, owner, system, repo)
  S->>S: Render the skeleton (code, Dockerfile, chart, workflows, catalog-info, docs)
  S->>GH: Create the repo, push, protect main
  S->>KC: Create the client and roles, grant them to the team
  KC-->>S: client ID, issuer URL
  S->>G: Pull request with dev/#lt;name#gt;/{config,values}.yaml
  S->>GF: Create the RED dashboard
  S->>S: Register catalog-info.yaml in the catalog
  S-->>Dev: Links: repo, GitOps PR, dashboard, catalog page
  GH->>CI: First push runs the pipeline
  CI->>CI: Lint, test, build, Trivy scan, push, SBOM, signature
  CI->>G: Set image.tag (on the PR branch until it is merged)
  Dev->>G: Review and merge the GitOps PR
  A->>G: The ApplicationSet picks up dev/#lt;name#gt;/
  A->>K: Sync: Rollout, Service, Ingress, HPA, database
  K-->>Dev: https://#lt;name#gt;.dev.#lt;domain#gt; is live
```

The scaffolder steps take seconds; CI takes about 3 minutes and the first sync about 2. The
GitOps pull request is a review gate on purpose. Measured runs are in [metrics](../metrics.md).

## CI/CD and delivery

```mermaid
flowchart LR
  subgraph pr["Pull request"]
    p1["Lint, typecheck, tests"] --> p2["Image build"] --> p3["Trivy: fail on fixable CRITICAL"]
  end
  subgraph main["Push to main or release/*"]
    m1["Push to GHCR :#lt;sha#gt;<br/>(never overwritten)"] --> m2["Syft SBOM<br/>Cosign keyless signature"]
  end
  subgraph dev["dev"]
    d1["image.tag bumped<br/>(main only)"] --> d2["Argo Rollouts canary:<br/>50 %, pause, analysis"]
    d2 -->|analysis fails| d3["Automatic abort:<br/>traffic back to stable"]
  end
  subgraph prod["prod"]
    r1["promote: signature and<br/>source branch verified"] --> r2["Promotion PR<br/>(the release gate)"] --> r3["Kyverno admits signed images only"] --> r4["Canary with a longer pause"]
  end
  pr -->|merge| main --> dev
  main -->|"promote (tag, branch or commit)"| prod
```

1. **Pull request:** lint, tests, image build and a Trivy scan that fails on CRITICAL
   vulnerabilities with a fix. Nothing is pushed.
2. **Push to `main` or `release/*`:** the scanned image is pushed to GHCR as `<sha>` (tags are
   never overwritten), gets a Syft SPDX SBOM and a Cosign keyless signature tied to the reusable
   workflow ([ADR 0011](../adr/0011-supply-chain-signing-and-admission.md)). Only `main` updates
   dev's image tag; release branches publish for prod alone ([ADR 0013](../adr/0013-release-models-tags-and-release-branches.md)).
3. **dev:** Argo CD syncs and Argo Rollouts runs a canary: half the replicas, a pause, then an
   analysis of the service's own error ratio and p95 latency from Prometheus. A failed analysis
   aborts the release and sends traffic back to the stable version without anyone acting
   ([ADR 0012](../adr/0012-promotion-and-canary-rollouts.md)).
4. **prod:** `promote` takes a git tag, branch or commit (or runs when a GitHub release is
   published), checks the signature and the branch that built the image, and opens a pull
   request that pins prod's chart and image to that commit. Merging it is the release. Kyverno
   rejects unsigned images in prod namespaces.

## Environments

| | Local (`make up`) | Cloud (`make cloud-up`, [ADR 0014](../adr/0014-cloud-mode-eks.md)) |
|---|---|---|
| Cluster | kind (Docker or Podman), one node | EKS with Terraform: VPC over 2 AZs, 2 spot nodes |
| Hosts | `*.anchor.localtest.me` | `*.<elastic-ip>.sslip.io` |
| Ingress | Traefik on host ports 80/443 | Traefik behind an NLB on reserved Elastic IPs |
| TLS | Local CA (trusted by the developer's machine) | Separate cloud CA, valid for `*.sslip.io` only |
| Platform secrets | Kubernetes Secrets from the bootstrap script | Secrets Manager, synced by External Secrets |
| Portal image | Built and loaded into kind | Built and pushed to ECR |
| Services | Deployed from gitops | Not deployed (their hosts use the local domain) |

Both run the same app-of-apps from this repo; cloud mode adds three apps (AWS Load Balancer
Controller, External Secrets, gp3 storage and the ExternalSecrets).

## Security

- **Identity:** one Keycloak realm for portal, Argo CD and Grafana sign-in; every service gets
  its own client and roles, and validates JWTs against the realm.
- **Least privilege:** the scaffolder's Keycloak account can manage clients and map roles but
  not users ([ADR 0008](../adr/0008-scaffolder-actions-credentials.md)); the CI GitHub App writes
  to the GitOps repo only; in the cloud, each add-on has its own IAM role through EKS Pod Identity.
- **Supply chain:** pinned base images and actions, Trivy gate, SBOMs, keyless signatures, and
  admission control on signatures in prod.
- **Secrets:** never in git. Generated by the bootstrap locally; in Secrets Manager in the cloud,
  where Terraform creates the entries empty so no value is in its state.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Portal | Backstage 1.58, new frontend and backend systems | Industry-standard IDP; TypeScript/React plugins |
| Portal DB | PostgreSQL 16 on CloudNativePG | Backstage's recommended store, run as an operator-managed cluster |
| Identity | Keycloak 26 (OIDC) | One login for portal, Argo CD, Grafana; per-service clients |
| Source control | GitHub + GitHub Apps | Repo creation, branch protection, catalog discovery, CI writes to GitOps |
| CI | GitHub Actions reusable workflows (`ci-v*`, `lib-v*` tags) | One versioned pipeline called by every repo |
| Registries | GHCR (images), GitHub Packages (npm), ECR (portal, cloud) | Built into GitHub; ECR pulled by the node role |
| Supply chain | Trivy, Syft, Cosign, Kyverno | Scan, SBOM, sign, and enforce signatures at admission |
| Delivery | Argo CD (app-of-apps, ApplicationSet), Argo Rollouts | GitOps sync, drift detection, canaries with automatic abort |
| Gateway | Traefik + cert-manager + trust-manager | Ingress-NGINX was archived in 2026; one CA bundle for pods |
| Observability | kube-prometheus-stack, Grafana, Loki, Alloy | Metrics, dashboards, logs; dashboards as code |
| IaC | Terraform (VPC, EKS, IAM) + Helm | Reproducible cloud setup; Helm for packaging |
| Secrets (cloud) | External Secrets + AWS Secrets Manager | Credentials in a managed store, synced into the cluster |
| Local cluster | kind + `make up` | The whole platform on a laptop |

**Planned: bring your own apps.** Teams will register apps they already have, from any git host
and any OCI registry, with monitoring always added and auth, gateway and database as opt-in
fallbacks. The design, the tiered BYO contract and the security model are in
[Bring your own apps](../byo/index.md) (Proposed, weeks 7 to 12). Golden paths are unchanged.

## Not built yet
- Scorecards plugin: `scripts/scorecard.sh` grades services on the same criteria from the command line
- PR preview environments per frontend app
- Cost per service (OpenCost)
- `nextjs-app` template (paused)
- Scaffolded services in cloud mode (per-environment domains in gitops)
