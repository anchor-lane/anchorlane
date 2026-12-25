# BYO onboarding guide

> **Planned: available from week 10/12.** Week 10 covers services, frontends and the gateway.
> Week 12 covers libraries and removing an app. Nothing on this page works yet.

This walkthrough uses an example team, `acme`, and example apps: `users` (service), `config`
(service), `gateway` (gateway), `shell` (micro-frontend shell) and `users-ui` (remote). Replace
them with your own names. Field names are the planned names and may change.

Hosts and registries in the examples: git `git.example.com`, registry `registry.example.com`,
domain `<domain>`.

## 1. Onboard the team (once)

1. Open the portal action "Onboard team".
2. Fill in: **Name** (`acme`), **GitOps repo URL** (`https://git.example.com/acme/forge-gitops.git`),
   **Source patterns** (`https://git.example.com/acme/*`), **Registry**
   (`registry.example.com/acme`), **Quota** (`small`, `medium` or `large`).
3. The action opens a PR that adds `teams/acme.yaml` to the Anchorlane config repo.
4. The platform team reviews and merges it.
5. Argo CD creates `byo-acme-dev`, `byo-acme-prod` and `byo-acme-build`, the `byo-acme` AppProject, the NetworkPolicy
   and the quota. A portal action then writes the repo credentials for the team's project.

## 2. Register a service: "use my image"

1. Create a new entity from the template "Bring your own app".
2. **Kind:** `service`.
3. **Source:** Git URL `https://git.example.com/acme/users.git`, branch `main`, credential type
   `token`. Enter the token in the secret field. The portal stores it through the secrets
   endpoint and fills the template with its reference name. Click **Test connection**.
4. **Image:** `use my image`. **Image reference:** `registry.example.com/acme/users@sha256:<digest>`.
   Pinning a digest is recommended.
5. **Runtime:** **Port** `3000` (prefilled if the Dockerfile has `EXPOSE`), **Health path** `/health`,
   **Readiness path** (leave empty to use the health path), **Metrics path** (empty: no `/metrics`).
6. **Env:** open the `.env` intake for each environment. Paste the file. Confirm the secret keys
   the browser suggests. Plain keys go to the values file. Secret keys go to the secrets endpoint.
7. **Migrations:** "Need migrations on deploy?" `No`, or `Yes` with a command (see section 7 below).
8. **Optional parts:** leave all empty to use the team's own auth and database.
9. Click **Create**. The action opens a PR in `acme/forge-gitops` that adds `dev/users/`.
   The team merges it, and Argo CD creates the Application `acme--users-dev` in `byo-acme-dev`.

## 3. Register a service: "build from repo"

1. Create the entity as in step 2. Set **Kind** to `service`.
2. **Source:** Git URL `https://git.example.com/acme/config.git`, with its token.
3. **Image:** `build from repo`. **Dockerfile path** is empty, so `forge:repo:analyze` detects the
   stack and uses the Anchorlane stack Dockerfile if the repo has none. **Registry** is
   `registry.example.com/acme`, with a push credential.
4. **Runtime** and **Env** as in step 2.
5. Click **Create**. The first registration opens a PR for `dev/config/`. Later pushes are
   built by the poll (every 5 minutes) or by the **Build & deploy** button, then deployed to dev.

## 4. Register the gateway with its route table

1. Create the entity. **Kind:** `gateway`.
2. **Source** and **Image** as in step 3. The gateway has no Dockerfile in the example, so the
   stack Dockerfile is used.
3. **Routes** (route table field), one row per prefix:

   | Prefix | Service | Port |
   |---|---|---|
   | `/api/users` | `users` | `3000` |
   | `/api/config` | `config` | `3000` |

4. **Gateway mode:** `team gateway` (the route table is written to a ConfigMap that the gateway
   mounts) or `Anchorlane Traefik` (path rules on the team's API host).
5. Click **Create**. Dev is served through the team's gateway once the sync is Healthy.

## 5. Register the shell and one remote

1. Create an entity for each. **Kind:** `frontend` for both. `shell` is the host app, `users-ui` the remote.
2. **Build:** `build from repo`, once per environment. The build reads that environment's values:

   | Environment | Build argument | Value |
   |---|---|---|
   | dev | `VITE_APP_USERS_REMOTE` | `https://users-ui.dev.<domain>/remoteEntry.js` |
   | prod | `VITE_APP_USERS_REMOTE` | `https://users-ui.<domain>/remoteEntry.js` |

   `VITE_*` values are public. Secret keys are refused for them.
3. Order: register `users-ui` first, then `shell`, so the shell build has the remote URL.
4. The shell and the remote are served from `byo-<team>-dev`. Check the sync status in the entity's
   Argo CD card.

## 6. Register a library

1. Create the entity. **Kind:** `library`.
2. **Source:** the repo URL and the release link (for example `https://git.example.com/acme/shared-utils`).
3. Click **Create**. The library is catalogued. Anchorlane does not publish it.

## 7. Run migrations on deploy

1. In step 2 or 3, answer **Need migrations on deploy?** `Yes`.
2. **Migration command:** for example `npm run db:migrate`. The command reads `DATABASE_URL`
   from the secret set in the Env step.
3. Anchorlane runs the command as an Argo CD hook before each sync: a PreSync Job, or, when the app uses an Anchorlane CloudNativePG database, a Sync hook that runs after the database is healthy. The command must be safe
   to run again.
4. If you answer `No`, run migrations yourself outside Anchorlane.

## 8. Promote to prod

1. Open the app's entity page. Click **Promote**.
2. For "use my image", Anchorlane signs the digest with its key, if it is not signed yet. Frontends
   get a prod build first.
3. The portal opens a PR that adds `prod/users/` to `acme/forge-gitops`.
4. A team member reviews and merges the PR. That is the gate.
5. Argo CD syncs `acme--users-prod` in `byo-acme-prod`. An unsigned digest is refused by Kyverno.

## 9. Remove an app

1. Open the entity page. Click **Remove app**.
2. The action opens a PR that deletes the GitOps folder for `dev/` and `prod/`.
3. After the PR merges, Anchorlane deletes the app's Secrets, its Grafana dashboard and its catalog entry.

## Related

- [Bring your own apps](index.md)
- [Design](design.md)
- [Security](security.md) (credentials and secret intake)
- [Contract](contract.md) (what each tier needs)
