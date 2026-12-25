# Measured metrics

Fill in from real runs; record date, environment (kind/EKS) and how it was measured.

| Metric | Target | Measured | How measured |
|---|---|---|---|
| Create -> live HTTPS endpoint | < 10 min | 5 min 12 s automated, 6 min 23 s wall clock (`inventory-api`); 5 min 6 s automated (`product`) | Template submitted to HTTPS `/healthz` 200, kind; run log below, 2026-12-19/20 |
| Manual setup of the same service (baseline) | | 59 min 02 s active, one timed run on 2026-12-21, kind, 1 mistake | Timed by hand: [manual baseline](manual-baseline.md), times in [run sheet](manual-baseline-run.md). Wall clock 2 h 17 min 52 s (03:30:11 to 05:48:03) minus two pauses: a 33 min 04 s break and a 45 min 46 s absence with nothing running. End-state checks passed |
| Manual steps removed per service | | 15 | Steps 1-15 of the [manual baseline](manual-baseline.md): repo and branch protection, code, Dockerfile, migration, tests, Helm chart, CI and promotion, catalog file, docs, first CI run, Keycloak client and roles, GitOps entry, deploy, dashboard, catalog registration |
| Services passing scorecard | | 5 of 5 created from templates (5 of 6 components in the org) | `scripts/scorecard.sh`: owner, TechDocs, CI green on `main`, no fixable CRITICAL CVE in the image dev runs (Trivy, 2026-12-20). The sixth, `discovery-sample`, predates the templates: no docs, no CI |
| Cloud environment (EKS) up | | 38 min `terraform apply` to all apps healthy (2026-12-20); 43 min 23 s to all apps healthy on 2026-12-21, including one failed bootstrap and its re-run; 14 min 50 s down (2026-12-21) | `make cloud-up` / `make cloud-down`, us-east-1, 2026-12-20 (run log below) |
| Argo CD rollback time | < 1 min | ~58 s from the first 5xx to the automatic abort (33 s after the analysis started) | `product` canary in dev, Argo Rollouts, 2026-12-20 |

## Run log

### 2026-12-19, `product` (express-service), kind on Podman

Timestamps from the GitHub API (repo `created_at`, workflow run times), the forge-gitops merge
and the pod's `Ready` condition.

| Step | Time (UTC) | Duration |
|---|---|---|
| Template submitted, repo `dev-forge-tiger/products-api` created | 15:34:03 | |
| Scaffolder done (repo, Keycloak client, GitOps PR, dashboard, catalog) | ~15:34:20 | ~15 s |
| First CI run on `main` done (lint, test, build, push, tag bump on the PR branch) | 15:37:17 | 3 min 14 s |
| *Waiting on people: GHCR package made public, GitOps PR reviewed* | | *20 min 13 s* |
| forge-gitops PR merged | 15:57:30 | |
| Argo CD synced, database up, pod `Ready`, `https://product.dev.forge.localtest.me/healthz` 200 | 15:59:22 | 1 min 52 s |

Automated time is 5 min 6 s; the rest was people. The review of the GitOps PR is a gate on
purpose. Making the GHCR package public by hand is not: GitHub creates org packages private and
has no API to change that, so it is a known follow-up (a read-only pull secret in service
namespaces, created by the platform).

The run also found two platform gaps, fixed on the way: `secrets: inherit` does not cross owners
(reusable workflow `ci-v1.1`), and kind had no metrics-server, so the service HPA left the Argo CD
application Degraded.

### 2026-12-20, `inventory-api` (fastapi-service), kind on Podman, week 5 pipeline

| Step | Time (UTC) | Duration |
|---|---|---|
| Template submitted, repo `dev-forge-tiger/inventory-api` created | 10:52:44 | |
| First CI run on `main` done (lint, test, Trivy gate, push, SBOM, Cosign signature, tag bump) | 10:55:32 | 2 min 48 s |
| *Waiting on a person: GitOps PR merged* | 10:56:43 | *1 min 11 s* |
| Argo CD synced, database up, Alembic migration, pod `Ready`, HTTPS `/healthz` 200 | 10:59:07 | 2 min 24 s |

Create to live: 6 min 23 s wall clock, 5 min 12 s automated. No manual GHCR step this time:
the `ghcr-pull` secret (ADR 0011) lets the cluster pull private images.

### 2026-12-20, `product` promotion to prod and automatic rollback (ADR 0012)

**Promotion.** `promote` in `products-api` opened forge-gitops PR #5 for `64bda68` (signature
verified). After it was merged by hand, Argo CD deployed `product-prod` in `platform-prod`:
chart and image pinned to the same commit, Kyverno `forge-verify-images-prod` (Deny) admitted
the signed image, `https://product.prod.forge.localtest.me/healthz` 200.

**Rollback.** products-api PR #3 failed every request that came through the ingress
(`X-Forwarded-For` set). Tests and kubelet probes call the pod directly, so CI passed and the
pod stayed ready. Traffic: about 5 requests/s to `/openapi.json` on the dev host.

| Step | Time (UTC) | Duration |
|---|---|---|
| Broken release merged (`5c1cb18`) | 13:04:12 | |
| CI on `main` done (Trivy, push, SBOM, signature, dev tag bump) | 13:06:54 | 2 min 42 s |
| Argo CD applied it; canary pod starting (50 %) | 13:07:18 | 24 s |
| Canary pod serving: first HTTP 500s | ~13:08:12 | |
| Pause over, analysis `product-6566bb4776-4-2` started; first measurement 0 (no 5xx scraped yet) | 13:08:37 | 30 s pause |
| Second measurement: error ratio 0.92, analysis failed, Rollout aborted, all traffic on the stable version | 13:09:07–13:09:10 | ~58 s from first 5xx |
| 20 s of traffic after the abort | 13:09:31 | 100 of 100 answered 200 |
| Revert merged (products-api PR #4, `42c8b2c`) | 13:12:41 | |
| Revert live in dev, Argo CD `product-dev` Synced/Healthy | 13:18:57 | 6 min 16 s |

Between the abort and the revert Argo CD showed `product-dev` Degraded, as ADR 0012 expects:
Git still asked for the broken version. Prod stayed on `64bda68` throughout.

The first measurement ran before Prometheus had scraped a 5xx from the canary, so detection
took one extra 30 s interval. A shorter scrape interval for service pods, or starting the
analysis together with the pause, would cut the time to about 30 s.

### 2026-12-21, cloud mode on AWS EKS, second run (`make cloud-up` / `make cloud-down`)

`us-east-1`, EKS 1.37, two nodes, domain `44-209-198-52.sslip.io`. Run with the security fixes
of PR #10 and the hardening of items 2–4 (brute-force protection, Argo CD local admin off, no IRSA).

| Step | Time (UTC) | Duration |
|---|---|---|
| `make cloud-up` started (Terraform apply, 76 resources, no changes after plan) | 06:49:07 | |
| First run stopped in the bootstrap: a `kubectl` call timed out on the API endpoint | 07:10:51 | 21 min 44 s |
| Second run started (Terraform had nothing to change; bootstrap and image push) | 07:11:20 | |
| All 22 Argo CD applications Synced/Healthy, bootstrap done | 07:32:30 | 21 min 10 s |
| `make cloud-down` started (platform removed first: 0 load balancers, 0 volumes) | 07:42:09 | |
| `terraform destroy`: 76 resources destroyed | 07:56:59 | 14 min 50 s |

Wall clock from first `cloud-up` to all apps healthy: 43 min 23 s, including the failed attempt.
The first attempt's Terraform apply finished before the failure, so the second run's bootstrap
(21 min 10 s) is the rerun cost. Checked live before teardown: brute-force protection on in the
`forge` realm; the Argo CD local `admin` login returns 401; the ingress only accepts the
operator's address; portal, Argo CD, Keycloak and Grafana answer over HTTPS. After teardown no
Anchorlane resource was left in us-east-1, apart from the Terraform state bucket.

### 2026-12-20, cloud mode on AWS EKS (`make cloud-up` / `make cloud-down`, ADR 0014)

`us-east-1`, EKS 1.36, two `t3.xlarge` spot nodes (one per AZ), domain `100-50-202-61.sslip.io`.

| Step | Time (UTC) | Duration |
|---|---|---|
| `terraform apply` started (VPC, NAT gateway first) | ~14:49 | |
| EKS control plane active | 15:04:12 | ~15 min |
| Node group active, 2 nodes `Ready` | 15:06:50 | 2 min 38 s |
| Portal image built locally and pushed to ECR, Argo CD installed | 15:07–15:16 | ~8 min |
| All 22 Argo CD applications Synced/Healthy | 15:27:40 | 11 min 21 s |
| `make cloud-down` started | 15:34:24 | |
| Platform removed (NLB, EBS volumes), `terraform destroy`: 77 resources | 15:48:50 | 14 min 26 s |

About 38 minutes from `terraform apply` to a healthy platform, and about an hour of running cost
in all. Checked live: the 8 ExternalSecrets synced from Secrets Manager; the NLB answered on both
reserved Elastic IPs; the Keycloak, portal and Loki volumes bound on gp3; portal, Argo CD,
Grafana and Keycloak answered over HTTPS with the cloud CA; Argo CD and portal sign-in through
Keycloak. After `cloud-down` no cluster, load balancer, volume, Elastic IP, NAT gateway, VPC,
ECR repository or secret was left; only the Terraform state bucket remains.

The run found one bug, fixed on the way: the demo user's email was `demo@<domain>` while the
portal's catalog has `demo@forge.localtest.me`, so portal sign-in failed on any other domain.
Building the portal image while EKS is being created would save about 8 minutes.
