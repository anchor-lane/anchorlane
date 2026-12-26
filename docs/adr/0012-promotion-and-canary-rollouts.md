# 0012. Promotion to prod by pull request and canary releases with Argo Rollouts

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Roadmap week 5: "Promotion PR to prod + automatic rollback". Services deploy from
`anchor-lane/gitops` (`<env>/<name>/{config,values}.yaml`, ADR 0007), and the
`services` project already allows `*-prod` namespaces. A plain Deployment replaces pods as soon
as they are ready, so a release that serves errors stays until someone reverts it.

## Decision
**Promotion.** A reusable workflow `.github/workflows/reusable-promote.yml` in this repo, called
from a `promote.yml` (`workflow_dispatch`) in each service repo:
1. reads `image.tag` from `dev/<name>/values.yaml` (or takes a tag input);
2. checks the image signature with `cosign verify` and the ADR 0011 identity;
3. writes `prod/<name>/config.yaml` and `values.yaml` (created from the dev entry on the first
   promotion, with host `<name>.prod.<domain>`; afterwards only `image.tag` changes). Prod's
   `targetRevision` is pinned to the same commit SHA as `image.tag` (amended 2026-12-20: with
   `main`, a chart change in the service repo reached prod without a promotion PR);
4. opens or updates the pull request `promote-<name>-prod` with the `ANCHOR_APP_*` GitHub App.
A person merges it: the pull request is the production gate. The CI GitHub App needs
`Pull requests: write` on gitops in addition to `Contents: write`.

**Canary releases.** Argo Rollouts is a platform app. Service charts render an Argo Rollouts
`Rollout` instead of a `Deployment` (same pod template; the HPA targets the Rollout):
- steps: 50 % of replicas on the new version, an analysis, then 100 %. There is no traffic
  router; the split is by replica count through the existing Service;
- the analysis is a platform-owned `ClusterAnalysisTemplate` `anchor-http-health`, which reads
  the service contract metrics from Prometheus: 5xx ratio below 5 % and p95 latency below 1 s.
  No traffic counts as a pass, so an idle service can still release;
- per environment the steps come from values: dev runs a short analysis, prod a longer one.
If the analysis fails, Argo Rollouts aborts and scales the stable version back up: the
automatic rollback. Argo CD then shows the application Degraded until Git is fixed with a
revert pull request.

## Alternatives considered
- **Post-deploy smoke test plus revert PR:** simpler, but rollback waits for a merge.
- **Promotion PR only:** leaves rollback manual.
- **Flagger:** similar, but needs a traffic provider for most strategies; Argo Rollouts fits the
  Argo CD stack already in place.

## Consequences
- The service contract changes (Rollout, pull secret, CI permissions); every service template
  and both live services follow.
- Replica-based canaries are coarse with one replica (the canary pod takes about half the
  traffic). Traefik weighted routing is a possible later step.
- Git and the cluster can disagree after an automatic rollback until the revert is merged.
