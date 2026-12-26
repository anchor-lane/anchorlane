# 0007. Service delivery through a GitOps repo in the GitHub org

- **Status:** Accepted
- **Date:** 2026-12-19
- **Amends:** [0001](0001-platform-stack-and-monorepo.md) (the in-repo `gitops/` folder)

## Context
ADR 0001 made the in-repo `gitops/` folder the GitOps repo. Two writers need it: the
golden-path templates (a PR adding a service) and every service's CI (image tag bumps). Both
authenticate as the Anchorlane GitHub App, which is installed on the `anchor-lane` org
(ADR 0005). The Anchorlane repo itself is in a personal account, where the App has no access.
Generated services must also be deployable by Argo CD and pullable by kind without
credentials, and they call Keycloak over HTTPS signed by the local CA.

## Decision
1. **GitOps repo `anchor-lane/gitops`**, public. Layout per service and environment:
   `<env>/<name>/config.yaml` (name, team, repoURL, chartPath, targetRevision) and
   `<env>/<name>/values.yaml` (Helm values from the service contract). The in-repo `gitops/`
   folder is removed. Platform config stays in this repo.
2. **One ApplicationSet** (`infra/bootstrap/platform-apps/templates/60-services.yaml`) with a
   git files generator turns each folder into Application `<name>-<env>`: chart from the
   service repo, values from the GitOps repo (multi-source), namespace `<team>-<env>`.
3. **AppProject `services`** limits those Applications to repos under
   `github.com/anchor-lane/*`, namespaces `*-dev` and `*-prod`, and Namespace as the only
   cluster-scoped kind. A service PR cannot deploy CRDs, RBAC beyond its namespace, or into
   platform namespaces.
4. **Public service repos and GHCR images.** Argo CD and kind need no credentials; GitHub
   Actions minutes are unlimited for public repos.
5. **CI bumps tags with the App**, through `actions/create-github-app-token` scoped to the
   GitOps repo with Contents: write. The App's client ID and private key are org secrets. If
   the template's GitOps PR is still open, CI bumps the tag on that PR's branch.
6. **trust-manager** publishes the local CA as ConfigMap `anchor-ca` in every namespace; service
   charts mount it optionally.

## Alternatives considered
- **Keep `gitops/` in this repo:** matches the original design, but needs the App installed on
  the personal account (an App installable by any account) or a personal access token in
  every service repo's secrets.
- **One Application per service written by the template** (app-of-apps): the template would
  need write access to `argocd`-namespace manifests; the ApplicationSet keeps that power in
  the platform repo.
- **Private repos and images:** realistic for a company, but adds repo credentials in Argo CD
  and an image pull secret per namespace for no portfolio benefit.
- **CA in each service's values:** works without trust-manager, but every GitOps entry would
  carry the certificate and break when it rotates.

## Consequences
- The App needs Administration, Contents, Pull requests and Workflows (write) to create repos,
  push their CI file and open GitOps PRs.
- Org secrets `ANCHOR_APP_CLIENT_ID` and `ANCHOR_APP_PRIVATE_KEY` must exist for tag bumps.
- Promotion to prod (week 6) copies a folder from `dev/` to `prod/` by PR.
