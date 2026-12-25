# 0023. Rename to Anchorlane in a new repo, internal identifiers stay `forge`

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

The project was called Forge. Many developer tools share that name, so the project is hard to find.
`forge` is also a technical identifier in many places: the repo path, the `dev-forge-tiger` org,
`forge-gitops`, the `forge:*` scaffolder actions, the Keycloak realm, Secret names, the
`forge.localtest.me` hosts and the cluster name.

The repo path is load-bearing. Generated repos call `MohitSG96/forge/.github/workflows/...@ci-v2.x`,
and GitHub Actions does not follow redirects for reusable workflows after a rename or transfer.
Kyverno admits prod images only when their signature names that workflow path
([ADR 0011](0011-supply-chain-signing-and-admission.md)).

## Decision

1. The public name is **Anchorlane**. It is used in the README, the docs, the portal and the sign-in page.
2. The project moves to a **new repo**, `anchor-lane/anchorlane`, with the full `main` history and tags.
   `MohitSG96/forge` is not renamed or transferred. It stays readable, and is archived once the new
   repo is verified, so existing service repos can keep calling its tags.
3. New service repos call `anchor-lane/anchorlane` at `ci-v2.3`, the first tag whose signature check
   names the new repo. The older `ci-v*` tags in the new repo are history only: their check names
   the old repo, so the signing job fails there. `lib-v1` signs nothing and works from both.
4. Kyverno and the promote workflow accept signatures from **both** workflow paths. The CI
   workflow's own check accepts only the new one.
5. The other technical identifiers keep the `forge` name, including the `dev-forge-tiger` org.
6. Earlier ADRs keep the name Forge, because they record what was decided at the time.

## Alternatives considered

- **Rename or transfer the old repo.** Rejected: CI in every generated repo would fail at once.
- **Rename every identifier.** Rejected: it touches realms, Secrets, hosts and images in running
  clusters, and users see little of it.
- **Keep Forge.** Rejected: the name is too common to search for.

## Consequences

- Two repos can produce trusted signatures, so the `ci-v*` tags in both need protecting. Once every
  service has rebuilt from the new path, remove `MohitSG96/forge` from the Kyverno policy and from
  `SIGNER_IDENTITY`.
- Existing service repos move by changing `uses:` to the new path at `ci-v2.3`.
- A running Keycloak keeps the old display name, because the realm is imported once.
