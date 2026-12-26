# portal/

The Anchorlane Backstage app: Backstage 1.58, new frontend system (`@backstage/frontend-defaults`,
plugins discovered from `packages/app/package.json`) and new backend system.

| Path | What |
|---|---|
| `packages/app/src/modules/auth` | Keycloak sign-in: OIDC auth API + sign-in page (guest only on localhost) |
| `packages/backend/src/index.ts` | Backend features, incl. `auth-backend-module-oidc-provider` |
| `app-config.yaml` | Local `yarn start` (guest sign-in, embedded Postgres) |
| `app-config.production.yaml` | In-cluster config. **Self-contained**: the image loads only this file |
| `catalog/org.yaml` | Users and groups, mirroring the Keycloak realm `anchor` |
| `plugins/scaffolder-anchor-actions` | Custom `anchor:*` scaffolder actions (week 4) |

## Run locally
```bash
corepack enable --install-directory ~/.local/bin   # once: provides yarn
yarn install
yarn start            # http://localhost:3000, guest sign-in
```
TechDocs locally needs `pip install mkdocs-techdocs-core`.

## In the cluster
`make portal-image` builds `localhost/anchor-portal:dev` and loads it into kind; Argo CD deploys
`infra/platform/portal` (PostgreSQL 16 via CloudNativePG, ingress at
`https://portal.anchor.localtest.me`). Secrets come from `scripts/bootstrap.sh`.

Config files: `app-config.production.yaml` always; `app-config.github.yaml` on top when the
GitHub App Secret is mounted (setup: `infra/bootstrap/README.md`).

Owner: `backstage-developer` agent. Action workflow: `/new-scaffolder-action`.
