---
name: new-golden-path-template
description: Create or change an Anchorlane golden-path template under templates/ (nestjs-service, express-service, fastapi-service, react-app, nextjs-app, ts-library or a new one). Use when adding a template, editing a template.yaml or skeleton, or when a generated repo fails to build, deploy or appear in the catalog.
---

# Golden-path template workflow

Read `docs/architecture/service-contract.md` and `templates/README.md` first. Delegate the
work to the `template-author` agent if you're running as the main session.

## 1. Define the form (`template.yaml`)
- `apiVersion: scaffolder.backstage.io/v1beta3`, `kind: Template`, `metadata.name` = folder name,
  `spec.owner: group:platform`, `spec.type: service | website | library`, tags.
- Parameters (keep it short): `name` (pattern `^[a-z][a-z0-9-]{1,38}[a-z0-9]$`), `description`,
  `owner` (OwnerPicker, `kind: [Group]`), `system` (EntityPicker), `repoUrl` (RepoUrlPicker,
  `allowedHosts: [github.com]`). Add stack-specific options only if teams genuinely differ.

## 2. Steps (service templates)
```yaml
steps:
  - id: preflight        # anchor:scaffolder:preflight, always first -> output passed (ADR 0026)
  - id: fetch            # fetch:template, url: ./skeleton, values: name, owner, system, ...
  - id: publish          # publish:github, protectDefaultBranch: true, defaultBranch: main,
                         #   topics: ['task-${{ context.task.id }}'] (needed for the rollback)
  - id: keycloak         # anchor:keycloak:create-client -> output clientId, issuerUrl
  - id: gitops           # anchor:gitops:add-app -> output pullRequestUrl
  - id: dashboard        # anchor:grafana:create-dashboard -> output dashboardUrl
  - id: register         # catalog:register, catalogInfoPath: /catalog-info.yaml
  - id: rollback         # anchor:scaffolder:rollback, always last, if: ${{ failure() }}
output:
  links: [repo, GitOps PR, Grafana dashboard, catalog entity]
```
Keycloak outputs that the service needs at runtime go into the GitOps Helm values (issuer
URL, client ID). They are not secret; a client secret, if any, goes to a Kubernetes Secret
created by the action, never into git.

## 3. Skeleton checklist (every service template)
- [ ] `Dockerfile`: multi-stage, non-root, distroless/alpine, pinned base
- [ ] `.github/workflows/ci.yml`: calls `reusable-service-ci.yml@<tag>` only
- [ ] `charts/${{ values.name }}/`: Deployment, Service, Ingress, HPA, ServiceMonitor,
      limits, probes, securityContext per the contract
- [ ] `catalog-info.yaml`: owner, system, lifecycle, providesApis, contract annotations
- [ ] `docs/index.md` + `mkdocs.yml`
- [ ] `/healthz`, `/readyz`, `/metrics` (RED histogram), JWT validation against Keycloak
      JWKS, OpenAPI at the contract path
- [ ] Tests covering health, metrics and a protected route (401 without a token)
- [ ] `README.md` in the skeleton explaining run, test, deploy

Nunjucks gotchas: escape GitHub Actions expressions in skeleton files with
`${{ '${{' }} ... }}` or use `copyWithoutTemplating` for `.github/**`. Same for Helm's `{{ }}`:
put the chart under `copyWithoutTemplating` and pass the name through `values.yaml`.

## 4. Verify (no edits allowed to the output)
1. Render into a temp dir (Template Editor dry-run, or a local render script).
2. In the output: install deps, lint, test, `docker build .`,
   `helm lint charts/*`, `helm template charts/* | kubeconform -strict -summary`.
3. End-to-end once the platform is up: run the template from the portal, watch CI, the
   GitOps PR, Argo CD sync, `curl https://<name>.<domain>/healthz`, dashboard, TechDocs.
4. Record the "create to live HTTPS" time in `docs/metrics.md` when doing a full run.
