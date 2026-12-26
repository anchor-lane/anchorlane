# 0025. Rename the `forge` identifiers to `anchor`

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

[ADR 0023](0023-rename-to-anchorlane.md) changed the public name and kept `forge` in technical
identifiers, so two names showed up in URLs, commands and configuration.

## Decision

1. Short names and domains use `anchor`: `*.anchor.localtest.me`, the Keycloak realm, `anchor:*`
   scaffolder actions, the `anchor-app` chart, `anchor.dev/*` labels, `ANCHOR_*` variables, Secret
   names and `~/.local/share/anchor/`. The product name in prose is Anchorlane.
2. The CI pipelines take `ANCHOR_APP_CLIENT_ID` and `ANCHOR_APP_PRIVATE_KEY`, from `ci-v2.4` on.
   Service repos on `ci-v2.3` keep the old secret names until they move.
3. Kyverno still checks `ghcr.io/dev-forge-tiger`, so that its images are refused.
4. Earlier ADRs, measured results and the manual baseline keep the old names.

## Alternatives considered

- **Keep the identifiers (ADR 0023).** Replaced: one name is easier to explain.

## Consequences

- An existing cluster cannot take the change in place. Delete it before merging and create it again.
- Bootstrap reads `~/.local/share/anchor/`. Move the GitHub App file and `ghcr-pull-token` there from
  `~/.local/share/forge/`. A new local certificate authority is created and has to be trusted in the
  browser; remove the old one from the trust stores and delete its key.
- `prod` entries pinned to an older commit use a chart that mounts `forge-ca`. Promote them again
  after the service has a build with the new names.
- Delete the organization secrets `FORGE_APP_*` when no repository uses `ci-v2.3`.
- Cloud resources made under the old names are not renamed. Destroy them with the old code first.
