# 0023. Public name Anchorlane, internal identifiers stay `forge`

- **Status:** Proposed
- **Date:** 2026-12-25

## Context

The project was called Forge. Many developer tools share that name, so the project is hard to find.
`forge` is also a technical identifier in many places: the repo path, the `dev-forge-tiger` org,
`forge-gitops`, the `forge:*` scaffolder actions, the Keycloak realm, Secret names, the
`forge.localtest.me` hosts and the cluster name.

Two of those are load-bearing. Generated repos call `MohitSG96/forge/.github/workflows/...@ci-v2.x`,
and GitHub does not redirect reusable workflow calls after a repo rename. Kyverno admits prod images
only when their signature names that same workflow path ([ADR 0011](0011-supply-chain-signing-and-admission.md)).

## Decision

1. The public name is **Anchorlane**. It is used in the README, the docs, the portal and the sign-in page.
2. Every technical identifier keeps the `forge` name, including the repo.
3. Earlier ADRs keep the name Forge, because they record what was decided at the time.

## Alternatives considered

- **Rename everything now.** Rejected: CI in every generated repo would break, and newly signed
  images would be refused in prod until each caller and the policy were updated.
- **Keep Forge.** Rejected: the name is too common to search for.

## Consequences

- The docs say Anchorlane while commands and URLs say `forge`. The README and docs home page explain this.
- A running Keycloak keeps the old display name, because the realm is imported once.
- Renaming the repo later needs its own plan: update every caller, and let the Kyverno policy accept
  both workflow paths during the change.
