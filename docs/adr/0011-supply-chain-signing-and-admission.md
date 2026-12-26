# 0011. Image scanning, signing, SBOMs, admission checks and GHCR pull credentials

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
Roadmap week 5 adds a Trivy gate, Cosign keyless signing and Syft SBOMs to the reusable service
workflow. Signing only helps if something checks the signature. Separately, GHCR creates every
new org package private, and GitHub has no API to change that, so each new service needed a
person to make its image public before the cluster could pull it (week 4 run log in
`docs/metrics.md`).

## Decision
**CI (`reusable-service-ci.yml`, tag `ci-v2`).** On every run the image is built and scanned with
Trivy; the job fails on CRITICAL vulnerabilities that have a fix (`--ignore-unfixed`), and HIGH
findings are reported in the job summary only. On push to `main` the image is pushed, then:
- Syft generates an SPDX JSON SBOM of the pushed image;
- Cosign signs the image **by digest**, keyless (GitHub OIDC, Fulcio, Rekor), and attaches the
  SBOM as an attestation (`--type spdxjson`).
Callers grant `id-token: write` in addition to `contents: read` and `packages: write`.

**Signing identity.** Issuer `https://token.actions.githubusercontent.com`; the certificate
subject is the reusable workflow, so verifiers match
`anchor-lane/anchorlane/.github/workflows/reusable-service-ci.yml` at a trusted `ci-v*` tag. The exact
pattern is in `infra/platform/kyverno/verify-images.yaml` ([ADR 0023](0023-rename-to-anchorlane.md)).
A service repo cannot produce that identity with its own workflow.

**Admission (Kyverno, platform app).** Kyverno 1.20 no longer runs the legacy `kyverno.io`
`ClusterPolicy` kinds, so Anchorlane uses the CEL policy kinds in `policies.kyverno.io/v1`
(`infra/platform/kyverno/`). Two `ImageValidatingPolicy` objects verify the Cosign signature
with that identity on Pods whose images come from `ghcr.io/anchor-lane/*`:
- `anchor-verify-images-prod`, in namespaces `*-prod`: **Deny**, failing closed (unsigned
  images are rejected);
- `anchor-verify-images-dev`, in namespaces `*-dev`: **Audit** (policy reports only), so a
  service can run before its first signed build.
Both set `mutateDigest: false` and turn autogen off (`autogen.podControllers.controllers: []`),
so Kyverno never rewrites the Deployments or Rollouts that Argo CD owns (no sync drift).

**GHCR pull credentials.** The owner creates a classic personal access token with only
`read:packages` and stores it at `~/.local/share/anchor/ghcr-pull-token` (mode 600). Bootstrap
turns it into a `kubernetes.io/dockerconfigjson` Secret `ghcr-pull` in the `kyverno` namespace.
A Kyverno `GeneratingPolicy` (`anchor-ghcr-pull`) clones it into every `*-dev` and `*-prod` namespace (synchronised),
service charts set `imagePullSecrets: [{name: ghcr-pull}]`, and the verify policy uses the same
Secret to read signatures. Images may stay private.

## Alternatives considered
- **Sign only, verify by hand:** meets the roadmap item, but nothing stops an unsigned image.
- **Sigstore policy-controller:** smaller, but it only verifies; Kyverno also distributes the pull
  secret and is the more common choice.
- **Make every image public:** a manual step per service, against "no click-ops".
- **GitHub App token for pulls:** installation tokens cannot read the container registry.

## Consequences
- Kyverno adds controllers to the laptop cluster; replicas stay at 1 with small requests.
- Without the PAT file, bootstrap creates `ghcr-pull` with no credentials (both policies read
  it, and the prod one fails closed), and images must be public, as before.
- Existing services need a CI caller and chart update to the new contract.
