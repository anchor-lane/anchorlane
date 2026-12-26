# 0001. Platform stack and monorepo

- **Status:** Accepted
- **Date:** 2026-12-16

## Context
Anchorlane needs a portal, templates, CI, delivery, identity and observability that one person can
build in about six weeks, run on a laptop, and show to reviewers in one place.

## Decision
Use the stack in the [architecture overview](../architecture/overview.md#tech-stack): Backstage
(new backend system) on PostgreSQL 16, Keycloak OIDC, GitHub + GitHub App, GitHub Actions
reusable workflows, GHCR, Trivy/Cosign/Syft, Argo CD app-of-apps, Ingress-NGINX (since replaced by Traefik, ADR 0003),
kube-prometheus-stack + Loki, Helm, Terraform for EKS, kind locally. Keep everything in one
public monorepo; generated services live in their own repos.

## Alternatives considered
- Port/Cortex (SaaS IDPs): not self-hosted, less to show.
- Flux instead of Argo CD: fine, but Argo CD's UI and Backstage plugin suit the demo better.
- Separate repos for portal/templates/gitops: more realistic at scale, harder to review.

## Consequences
- The in-repo `gitops/` folder doubles as the GitOps repo; Argo CD watches a path in this repo.
  (Amended by [ADR 0007](0007-service-delivery-gitops-repo.md): service GitOps moved to `anchor-lane/gitops`.)
  Splitting it out later is a follow-up ADR.
- Single portal replica; no HA.
