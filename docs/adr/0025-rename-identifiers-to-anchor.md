# 0025. Use `anchor` for the technical identifiers

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

[ADR 0023](0023-rename-to-anchorlane.md) changed the public name and kept the old one in technical
identifiers, so two names showed up in URLs, commands and configuration.

## Decision

1. Short names and domains use `anchor`: `*.anchor.localtest.me`, the Keycloak realm, `anchor:*`
   scaffolder actions, the `anchor-app` chart, `anchor.dev/*` labels, `ANCHOR_*` variables, Secret
   names and `~/.local/share/anchor/`. The product name in prose is Anchorlane.
2. The CI pipelines take `ANCHOR_APP_CLIENT_ID` and `ANCHOR_APP_PRIVATE_KEY`, from `ci-v2.4` on.
   Service repos on `ci-v2.3` keep the old secret names until they move.
3. Kyverno checks `ghcr.io/anchor-lane` only. The org used before the move is deleted. Its images are no
   longer refused by name: like any other unlisted owner, they are not checked.
4. Earlier ADRs, measured results and the manual baseline use the new names too. Where they describe
   work done before the move, the names are not the ones used on that day.

## Alternatives considered

- **Keep the identifiers (ADR 0023).** Replaced: one name is easier to explain.

## Consequences

- An existing cluster cannot take the change in place. Delete it before merging and create it again.
- Bootstrap reads `~/.local/share/anchor/`. Move the GitHub App file and `ghcr-pull-token` there from
  the old directory. A new local certificate authority is created and has to be trusted in the
  browser; remove the old one from the trust stores and delete its key.
- `prod` entries pinned to an older commit use a chart that mounts the old CA. Promote them again
  after the service has a build with the new names.
- Delete the old GitHub App organization secrets when no repository uses `ci-v2.3`.
- Cloud resources made under the old names are not renamed. Destroy them with the old code first.
