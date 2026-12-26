# 0005. Portal deployment and single sign-on

- **Status:** Accepted
- **Date:** 2026-12-17

## Context
Week 2 puts Backstage in the cluster behind Keycloak, and gives Argo CD and Grafana the same
login. Several choices had real alternatives.

## Decision
1. **Keycloak clients in the realm import**, with secrets from placeholders. Bootstrap generates
   each client secret once and copies it into the consuming namespace.
2. **Production config is self-contained.** The image loads only `app-config.production.yaml`;
   Backstage merges config files and cannot unset keys, so loading `app-config.yaml` too would
   enable guest sign-in in the cluster.
3. **One database, a schema per plugin** (`pluginDivisionMode: schema`): the CloudNativePG owner
   role cannot create databases, and granting CREATEDB is broader than needed.
4. **Local image** `localhost/anchor-portal:dev`, built by `make portal-image` and loaded into kind
   (`pullPolicy: Never`). Publishing to GHCR with SHA tags comes with the CI work.
5. **Trust via the local CA ConfigMap**: Node (`NODE_EXTRA_CA_CERTS`), Grafana
   (`tls_client_ca`), Argo CD (`oidc.config.rootCA`). Pods reach Keycloak at its public hostname
   through the CoreDNS rewrite (ADR 0002).
6. **Group `platform` = admin** in Argo CD and Grafana through a `groups` claim; others read-only.
7. **GitHub App owned by a GitHub organization.** Installation tokens cannot create repositories
   in a personal account, and templates must create repos from week 3. The Anchorlane repo itself
   stays in a personal account; the App, discovery and generated service repos use the org
   (`anchor-lane`). Credentials stay out of git and the image: bootstrap puts the file the
   CLI writes into a Secret, and the portal loads `app-config.github.yaml` only when it is mounted.

## Alternatives considered
- `KeycloakOIDCClient` CRs (operator 26.8): updatable in place, but a preview feature that needs
  `client-admin-api:v2` and a hand-made master-realm admin client. Revisit when GA.
- Dex in front of Keycloak for Argo CD: an extra hop for no gain with a single IdP.
- Personal access token for GitHub: simpler, but long-lived and broad.

## Consequences
- Changing a realm client needs a fresh realm (`make down && make up`) until keycloak-config-cli
  or the operator's client CRs are adopted.
- Rebuilding the portal image needs `make portal-image` (it restarts the Deployment), not a git
  push; this is a local-only shortcut.
