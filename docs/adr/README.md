# Architecture decision records

New ADR: `/new-adr` skill, or copy [0000-template.md](0000-template.md).

| # | Title | Status |
|---|---|---|
| [0001](0001-platform-stack-and-monorepo.md) | Platform stack and monorepo | Accepted |
| [0002](0002-local-ingress-domain.md) | Local ingress domain: `anchor.localtest.me` | Accepted |
| [0003](0003-traefik-instead-of-ingress-nginx.md) | Traefik instead of Ingress-NGINX | Accepted |
| [0004](0004-local-platform-components.md) | Local platform components (Keycloak operator, CloudNativePG, Alloy) | Accepted |
| [0005](0005-portal-deployment-and-sso.md) | Portal deployment and single sign-on | Accepted |
| [0006](0006-express-golden-path.md) | Express.js golden path alongside NestJS | Accepted |
| [0007](0007-service-delivery-gitops-repo.md) | Service delivery through a GitOps repo in the GitHub org | Accepted |
| [0008](0008-scaffolder-actions-credentials.md) | Anchorlane scaffolder actions and their credentials | Accepted |
| [0009](0009-react-vite-and-nextjs-frontend-templates.md) | React (Vite) and Next.js frontend templates instead of a micro-frontend | Accepted |
| [0010](0010-library-registry-github-packages.md) | ts-library publishes to GitHub Packages | Accepted |
| [0011](0011-supply-chain-signing-and-admission.md) | Image scanning, signing, SBOMs, admission checks and GHCR pull credentials | Accepted |
| [0012](0012-promotion-and-canary-rollouts.md) | Promotion to prod by pull request and canary releases with Argo Rollouts | Accepted |
| [0013](0013-release-models-tags-and-release-branches.md) | Release models: trunk, git tags and release branches | Accepted |
| [0014](0014-cloud-mode-eks.md) | Cloud mode: EKS with Terraform, the same platform through Argo CD | Accepted |
| [0015](0015-byo-apps-and-tiered-contract.md) | Bring your own apps: registration, a shared chart and a tiered contract | Accepted |
| [0016](0016-in-cluster-builds-argo-workflows-buildkit.md) | In-cluster builds with Argo Workflows and BuildKit | Accepted |
| [0017](0017-byo-secrets-intake.md) | Secrets for brought-in apps: a separate endpoint, no scaffolder secret fields | Accepted |
| [0018](0018-team-tenancy-and-onboarding.md) | Team tenancy and onboarding | Accepted |
| [0019](0019-portal-health-cards-and-grafana-viewer-token.md) | Portal health cards and the shared Grafana Viewer token | Accepted |
| [0020](0020-byo-repo-credentials-via-secrets-endpoint.md) | BYO repo credentials through the secrets endpoint, stored as Argo CD Secrets | Accepted |
| [0021](0021-lite-platform-profile.md) | A lite platform profile for small machines | Accepted |
| [0022](0022-swagger-ui-keycloak-sign-in.md) | Sign in with Keycloak on the `/docs` page of services | Accepted |
| [0023](0023-rename-to-anchorlane.md) | Rename to Anchorlane in a new repo | Accepted |
| [0024](0024-docker-or-podman-local-engine.md) | Docker or Podman for the local cluster, named anchorlane | Accepted |
| [0025](0025-rename-identifiers-to-anchor.md) | Use `anchor` for the technical identifiers | Accepted |
| [0026](0026-roll-back-failed-service-creation.md) | Roll back a failed service creation | Accepted |
| [0027](0027-dashboards-in-git.md) | Keep the services dashboard in Git and give Grafana storage | Accepted |
| [0028](0028-permission-required-license.md) | Require permission before anyone uses Anchorlane | Accepted |
| [0029](0029-register-a-ready-made-image.md) | Register an app from a ready-made image | Accepted |
| [0030](0030-builds-without-credentials-in-the-build.md) | Builds: no credentials in the build step, and the portal closes the loop | Accepted |
| [0031](0031-teams-are-set-up-in-the-portal.md) | Teams are set up in the portal and approved in Git | Accepted |
