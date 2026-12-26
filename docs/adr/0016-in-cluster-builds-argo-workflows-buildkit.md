# 0016. In-cluster builds with Argo Workflows and BuildKit

- **Status:** Accepted
- **Date:** 2026-12-21

## Context
Golden paths build in GitHub Actions, which needs the repo on GitHub and a keyless signature from
GitHub's OIDC issuer ([ADR 0011](0011-supply-chain-signing-and-admission.md)). Brought-in apps can
be on any git host and must be pushed to any OCI registry ([ADR 0015](0015-byo-apps-and-tiered-contract.md)).
Some apps have no Dockerfile. Frontends need a build per environment ([design](../byo/design.md) §5).

## Decision
1. **Build in the cluster.** A WorkflowTemplate `anchor-build` in Argo Workflows clones the repo,
   builds with rootless BuildKit, runs a Trivy gate, attaches a Syft SBOM, signs with Cosign, and
   pushes to the team's registry.
2. **Anchorlane key signatures for brought images.** Cosign uses a key pair (a Secret locally, AWS KMS in
   cloud). GitHub keyless signing does not apply to any git host. Kyverno gets a key-based attestor
   for BYO namespaces next to the keyless one for golden paths.
3. **Stack Dockerfiles** for `node-service`, `python-service` and `static-spa` are kept in the Anchorlane
   repo. They are used only when a repo has no Dockerfile.
4. **Triggers.** A "Build & deploy" button in the portal, and a CronWorkflow that runs
   `git ls-remote` every 5 minutes and submits a build when a head changes. A webhook trigger
   (Argo Events) is a stretch item.
5. **Kaniko is not used.** Its upstream project was archived in 2025.

## Alternatives considered
- **Tekton with Kaniko.** Full pipeline model, with more CRDs and a second controller to run.
  Rejected: Argo Workflows sits beside Argo CD, which already runs the platform, so one controller family is enough.
- **A plain Kubernetes Job with Kaniko.** No extra controller. Rejected: the upstream Kaniko
  project is archived, and a Job gives no retries, triggers or history.
- **Keyless signing for every app.** Rejected: GitHub's OIDC issuer covers only GitHub-hosted repos.
- **Webhooks first.** Lower latency. Rejected for week 9: each git host needs its own webhook
  setup. Polling works on any host.

## Consequences
- The cluster runs the builds, so build capacity and BuildKit's rootless setup are platform work.
- An Anchorlane signing key must be stored and rotated. Its storage is in [ADR 0017](0017-byo-secrets-intake.md).
- Polling adds up to 5 minutes between a push and a build.
- Frontends are built once per environment. This adds build time for each environment.
