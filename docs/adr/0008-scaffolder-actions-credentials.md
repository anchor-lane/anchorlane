# 0008. Anchorlane scaffolder actions and their credentials

- **Status:** Accepted
- **Date:** 2026-12-19

## Context
Week 4 adds three actions so a template run also sets up identity, observability and
delivery: `anchor:keycloak:create-client`, `anchor:grafana:create-dashboard` and
`anchor:gitops:add-app`. Each one calls an admin API, so each needs a credential, and each must
be safe to run twice (CLAUDE.md: idempotent, dry-run).

## Decision
1. **One backend module** `portal/plugins/scaffolder-anchor-actions`, configured under `anchor.*`.
   Credentials come only from config backed by Kubernetes Secrets; actions never log them.
2. **Keycloak: service account `anchor-scaffolder`**, a confidential client in realm `anchor`
   with client credentials only. Its service account has the realm-management roles
   `manage-clients`, `view-clients`, `query-clients`, `query-groups` and `view-users`; it cannot
   manage the realm or users. To grant a service's roles to its team, it also gets Keycloak
   fine-grained admin permissions (FGAP v2): `view` and `manage` on Groups and `map-roles` on
   Clients. FGAP v2 cannot be expressed in the realm import, so bootstrap creates the policy and
   both permissions through the Admin API, idempotently. The client is part of the realm import; bootstrap
   generates its secret and copies it into `portal/portal-secrets`. The client has the
   `kc-admin-api` default client scope: since Keycloak 26.8.2 (CVE-2026-19688) the Admin API
   rejects tokens without that scope and audience, even with the right roles.
3. **Service clients are public clients with PKCE**, not confidential ones. Services only
   validate tokens (service contract), so there is no client secret to create, store or
   rotate. The action creates client roles `<name>:read` and `<name>:write` and maps them to
   the owning team's group, so the team can call its API from the service's `/docs` page.
4. **Grafana: service account `anchor-scaffolder` with role Editor**, created by bootstrap
   through Grafana's API (Grafana has no declarative service accounts). Bootstrap keeps a
   working token and replaces a broken one. Dashboards go into folder `Services` with
   `uid = <name>` and `overwrite: true`.
5. **`anchor:gitops:add-app` instead of `publish:github:pull-request`.** The built-in action
   always opens or updates a PR. The custom one is a no-op when the service is already on
   the default branch, reuses the open PR on `add-<name>-<env>` (the branch CI bumps while
   the PR is open, ADR 0007), and builds `config.yaml` and `values.yaml` from validated input
   instead of a second skeleton per template.

## Alternatives considered
- **`manage-users` for the service account:** one line in the realm import, but the portal
  could then create users and reset passwords anywhere in the realm. Rejected for FGAP v2.
- **Keycloak admin user (master realm) for the portal:** one credential for everything,
  but it could change any realm. Rejected.
- **Keycloak Operator `KeycloakOIDCClient` CRs written to GitOps:** declarative, but a
  preview feature (ADR 0005) and roles and group mappings are not covered.
- **Confidential service clients:** needed only if services call other services with their
  own identity; then the secret would go to a Kubernetes Secret, never git. Not needed yet.
- **Grafana folder-scoped permissions instead of global Editor:** tighter, but needs the
  folder to exist before the service account. Revisit with Grafana as code (week 6).
- **Dashboards as ConfigMaps picked up by the Grafana sidecar:** fully GitOps, but a
  dashboard would only appear after the GitOps PR merges. The API gives a link at once.

## Consequences
- The realm import changed: clusters created before this ADR need a fresh `make up`
  (the operator never updates an existing realm).
- Two more secrets in `portal/portal-secrets`, both optional so the portal starts without them.
- Re-running a template for an existing name updates the Keycloak client's missing parts,
  overwrites the dashboard and leaves GitOps untouched.
