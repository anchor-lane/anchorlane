# 0023. Rename to Anchorlane in a new repo, internal identifiers stay `forge`

- **Status:** Accepted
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
   `MohitSG96/forge` keeps its name until every service repo calls the new one.
3. New service repos call `anchor-lane/anchorlane` at `ci-v2.3`, the first tag whose signature check
   names the new repo. `lib-v1` signs nothing and works from both.
4. Kyverno and the promote workflow trust only the new workflow path, from `ci-v2.3` on. During the
   move they also accepted the old repo at `ci-v2`, `ci-v2.1` and `ci-v2.2`; that ended once every
   service was rebuilt and promoted. The older tags copied to the new repo are not trusted.
   Service repos pinned to `ci-v2.3` still run a promote workflow that accepts the old signer, until
   they move to the next `ci-v*` tag. Kyverno refuses those images in prod either way.
5. The service repos, `forge-utils` and the GitOps repos move from `dev-forge-tiger` to the
   `anchor-lane` org. Images are published to `ghcr.io/anchor-lane` and libraries as
   `@anchor-lane/<name>`. This replaces the separation in ADRs 0005 and 0007, where the GitHub App
   had no access to the platform repo because it lived under another owner. Now the App
   **installation** keeps them apart: both Apps are installed on selected repos, never on `anchorlane`.
6. Kyverno keeps checking images from `ghcr.io/dev-forge-tiger` as well as `ghcr.io/anchor-lane`.
   Nothing signs for the old org any more, so its images are refused in prod. Removing it from the
   list would admit them unchecked.
7. The personal repo `MohitSG96/forge` is renamed to `MohitSG96/anchorlane` and archived, now that no
   service repo calls it.
8. Repos in `anchor-lane` drop `forge` from their names: `forge-gitops` is now `gitops`, `forge-utils`
   is `utils` (package `@anchor-lane/utils`) and `forge-developer-portal` is `developer-portal`.
   Earlier ADRs and measurements keep the old names; GitHub redirects the links.
9. The other technical identifiers keep the `forge` name.
10. Earlier ADRs keep the name Forge, because they record what was decided at the time.

## Alternatives considered

- **Rename or transfer the old repo first.** Rejected: CI in every generated repo would fail at once.
- **Rename the `dev-forge-tiger` org.** It would carry images and packages along and keep the Apps in
  a separate org. Not chosen: one org for the whole project is simpler to find and explain.
- **Rename every identifier.** Rejected: it touches realms, Secrets, hosts and images in running
  clusters, and users see little of it.
- **Keep Forge.** Rejected: the name is too common to search for.

## Consequences

- Whoever can move or create a `ci-v*` tag in `anchor-lane/anchorlane` can sign for prod, so rulesets
  block moving and deleting them and limit creating them to org owners.
- Prod cannot roll back to an image built before the move. Roll back to a version built from
  `ci-v2.3` on, or rebuild the older commit.
- Existing service repos move by changing `uses:` to the new path at `ci-v2.3`, in `ci.yml` and
  `promote.yml` together: older promote tags refuse images signed from the new path.
- The signature proves which workflow signed an image, not which repo called it. Promotion checks the
  caller, Kyverno does not. That gap existed before the move.
- Container images and npm packages do not move with the repos. Each service is rebuilt from its new
  location, and `forge-utils` is published again under the new scope.
- A wrong App installation ("All repositories") would let the portal's App change the workflows that
  production trusts. Check this whenever the App is reinstalled.
- A running Keycloak keeps the old display name, because the realm is imported once.
