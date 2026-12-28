# BYO onboarding guide

> **Works today (week 8):** section 1, and section 2, "use my image", for services in dev,
> with updates, and section 3, "build from repo" (week 9).
> **Planned:** everything else. Week 10 covers frontends and the gateway, week 12 libraries and
> removing an app.

This walkthrough uses an example team, `acme`, and example apps: `users` (service), `config`
(service), `gateway` (gateway), `shell` (micro-frontend shell) and `users-ui` (remote). Replace
them with your own names. Field names in the planned sections may change.

Hosts and registries in the examples: git `git.example.com`, registry `registry.example.com`,
domain `<domain>`.

## Start here

**New to the portal? Press "Start here"** on the home page or in the menu. That page leads you from nothing
to a running app: get a team, add your app, merge the pull request, watch the build, open the app. It sees
what is done, says what comes next and has a button for it. You can leave and come back at any time.

The sections below explain each form in detail.

## 1. Set up the team (once)

Any user of the portal can do this. The platform team approves it.

1. In the portal, open **Create** and choose **Set up a team**.
2. **Team.** A name such as `acme`, one sentence, and the members. Add yourself. Members may add apps and
   store logins for the team.
3. **Code.** Where the code of your apps may come from: an account or group such as
   `https://git.example.com/acme`, or single repositories. Any Git host works.
4. **Settings and images.**
    - **Settings of your apps** are kept in a Git repository of the team. Let Anchorlane create one, or
      give the address of your own. Your own can be on any Git host. It needs a first commit, such as a
      README, and is for settings only: the portal refuses a repository with a file over 1 MB.
    - **Images** are stored in registries that you choose, such as `docker.io/acme`, `ghcr.io/acme` or
      `registry.example.com/acme`. You can enter several and pick one per app. The login comes later, with
      the first app.
5. Press **Create**. The platform team gets a pull request with the file `teams/acme.yaml` in
   [anchor-lane/teams](https://github.com/anchor-lane/teams) and merges it. That repository is public, so
   everyone can read the names and addresses that you enter.
6. About five minutes later the team is ready: `byo-acme-dev`, `byo-acme-prod` and `byo-acme-build`, its
   own Argo CD project, network rules and quota. If you do not see it, sign in again.

**To change something later,** choose **Change a team**. It shows the settings of today, and changes only
what you enter. If you move the settings to another repository, copy the folders `dev` and `prod` there
first.

New people need an account first: the platform team adds them to Keycloak and to
`portal/catalog/org.yaml`.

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

## 3. Register an app: "build from repo"

Anchorlane builds the image itself, for every new commit. Your repository needs no pipeline, and no
Dockerfile if it is one of these:

| Your repository has | Anchorlane builds it as |
|---|---|
| A `Dockerfile` | What it says. It must give an image for one platform that runs as a user that is not root. |
| `package.json` | A Node.js service that starts with your `start` script, such as `node server.js` |
| `pyproject.toml` or `requirements.txt` | A Python service: the `web` line of a `Procfile`, `python -m app`, `main.py` or `app.py` |
| `package.json`, and you choose **Frontend** | The site that your `build` script puts into `dist`, `build` or `out`, served by nginx |

A service must listen on all addresses, not only `127.0.0.1`. The standard Dockerfile sets `HOST=0.0.0.0`,
which many frameworks read. It can write only to `/tmp`.

1. In the portal, open **Create** and choose **Bring your own app, built from its repository**.
2. **App.** Name, description, team, and whether it is a service or a frontend.
3. **Code and image.**
    - The GitOps repository, as in section 2.
    - **Source repository:** enter its address and press **Check**. If it is private, enter a token that
      can only read it. The platform team decides which addresses your team may use (`sourcePatterns` in
      `teams/<team>.yaml`). Pick the branch, and the folder if the app is not at the top.
    - **Where the images go:** the registry, a name, and a login that can push, such as a GitLab deploy
      token with `read_registry` and `write_registry`.
4. **Runtime.** For a service, the port and the health path. A frontend needs nothing here.
5. **Settings.** As in section 2. The settings of a frontend become part of its files, where everyone can
   read them, so secrets are refused.
6. Press **Create** and merge the pull request.

The first build starts within two minutes. Anchorlane then commits the version to your GitOps repository,
which deploys it. The page of the app has a tab **Builds** with every build, its log, and **Build now**.

- **A build fails at the scan** when the image has a critical vulnerability that has a fix. The log names
  the package. Update it, or leave it out of the final image. A common one is the `npm` inside the official
  Node.js images.
- **A branch rule** that forbids commits to your GitOps repository is fine: Anchorlane then opens a pull
  request for every version.
- **To go back to an older version,** put its `tag` and `digest` into `dev/<name>/values.yaml`. It stays
  until the next commit in the source.
- **Not yet:** private npm registries, private base images, and a build cache.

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
