# BYO onboarding guide

> **Works today (week 8):** section 1 by hand, and section 2, "use my image", for services in dev, with updates.
> **Planned:** everything else. Week 10 covers frontends and the gateway, week 12 libraries and
> removing an app.

This walkthrough uses an example team, `acme`, and example apps: `users` (service), `config`
(service), `gateway` (gateway), `shell` (micro-frontend shell) and `users-ui` (remote). Replace
them with your own names. Field names in the planned sections may change.

Hosts and registries in the examples: git `git.example.com`, registry `registry.example.com`,
domain `<domain>`.

## 1. Onboard the team (once)

Today the platform team does this by hand. A portal action is planned.

1. The team creates an empty GitOps repository, with at least one commit (a README is enough).
   It is for settings only: the portal refuses a repository with a file over 1 MB.
2. The platform team adds `teams/acme.yaml`; [`teams/README.md`](https://github.com/anchor-lane/anchorlane/blob/main/teams/README.md)
   explains the fields. The main ones are `gitopsRepoURL`
   (`https://git.example.com/acme/gitops.git`), `sourceRepos` and `registries`
   (`registry.example.com/acme`). The app form accepts images only from these registries.
3. After the merge, Argo CD creates `byo-acme-dev`, `byo-acme-prod` and `byo-acme-build`, the
   `byo-acme` AppProject, the NetworkPolicy and the quota.
4. The platform team adds the group `acme` and its people to `portal/catalog/org.yaml`, and to
   Keycloak so that they can sign in. The file is part of the portal image, so this needs a new image
   (`make portal-image`). Only these people, and the platform team, can register apps for the team.

## 2. Register a service: "use my image"

You need an image that is ready to run. It must:

- have a fixed version. `latest` and similar tags are refused, because a new image behind the same
  tag is not deployed.
- run as a user that is not root, and write only to `/tmp`. The file system is read-only.
- answer with status 200 on a health path, without a login.
- listen on a port from 1024 up. Anchorlane sets `PORT` to the port that you enter.

Then:

1. In the portal, open **Create** and choose **Bring your own app**.
2. **App.** Enter the name (`users`), a description and your team. The system and the link to the
   source are optional.
3. **Access and image.** The page shows your GitOps repository.
    - If the portal has no access yet, enter a username and a token for this repository only:

      | Host | Token | Username |
      |---|---|---|
      | GitHub | Fine-grained token: contents and pull requests, read and write. Not needed when the Anchorlane GitHub App can write to the repository. | Your GitHub name |
      | GitLab | Project access token, role Developer, scopes `api` and `write_repository`. If your plan has none: a personal access token with the same scopes | Any name |
      | Bitbucket Cloud | Repository access token, from the settings of the repository: write access to repositories and pull requests. Tokens for a workspace or project need a paid plan | Not asked. In a pipeline: `x-token-auth`, not the email address that Bitbucket shows |
      | Other | A token that can push to the repository | As the host asks |

      A personal token, such as a personal access token on GitLab, reaches every
      repository of that person. Give it a short life, or use an account that sees only this repository.

    - Pick the registry, then enter the image name and version.
    - Tick **The image is private** if it needs a login, and enter one that can only read.
4. **Runtime.** Enter the port and the health path. Leave the readiness path empty to use the health
   path. Enter a metrics path only if the app has Prometheus metrics.
5. **Settings.** Paste or choose the `.env` file for dev, and press **Read settings**. Check which
   settings are secret, and press **Store secrets**. You can do the same for prod now; the app is not
   deployed there yet.
6. Press **Create**. Anchorlane checks everything first, creates the dashboard and opens a pull
   request in your GitOps repository. On a host without pull requests it pushes the branch
   `add-users`.
7. Merge it. Argo CD deploys the app as `acme--users-dev` within about three minutes, at
   `https://users.dev.acme.<domain>`. Its page appears in the catalog.

If something fails, nothing stays behind except the logins and secrets that you stored. Correct the
form and send it again.

### Change the app later

Every change is a pull request in your GitOps repository. Merge it to deploy. There are three ways:

**In the portal.** Open **Create**, choose **Update your own app**, and pick the app. Enter only what
changes: the version, port, paths or settings. The rest of `values.yaml` stays as it is, also what you
edited by hand. New secret settings are added to the stored ones, and the app restarts when you merge.

- A secret is stored when you press **Store**, before the pull request. The running app does not read
  it until it restarts for any reason.
- Secret settings cannot be removed in the portal yet. In cloud mode they cannot be changed either.

**From your pipeline.** Copy
[`update-image.sh`](https://github.com/anchor-lane/anchorlane/blob/main/examples/pipelines/update-image.sh)
into your source repository and run it after the image is pushed. It proposes the new version and
changes nothing else. There are examples for
[GitHub Actions](https://github.com/anchor-lane/anchorlane/blob/main/examples/pipelines/github-actions.yml),
[GitLab CI](https://github.com/anchor-lane/anchorlane/blob/main/examples/pipelines/gitlab-ci.yml) and
[Bitbucket Pipelines](https://github.com/anchor-lane/anchorlane/blob/main/examples/pipelines/bitbucket-pipelines.yml).
Any other system that has `sh`, `git` 2.31 or later, `curl`, `awk` and `base64` works too.

- It needs a token for the GitOps repository only, from the table above. Keep it as a protected secret
  of your pipeline, and run the script only for version tags. The portal never sees this token.
- Running it again for the same version does nothing. A pull request for an older version stays open:
  close it.

**By hand.** Edit `dev/users/values.yaml`.

## 3. Register a service: "build from repo"

1. Create the entity as in step 2. Set **Kind** to `service`.
2. **Source:** Git URL `https://git.example.com/acme/config.git`, with its token.
3. **Image:** `build from repo`. **Dockerfile path** is empty, so `anchor:repo:analyze` detects the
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
3. The portal opens a PR that adds `prod/users/` to `acme/gitops`.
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
