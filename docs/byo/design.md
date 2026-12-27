# BYO design

- **Status:** Proposed. Planned for weeks 7 to 12. Week 7 code (install values, the `byo-team`
  chart and ApplicationSet, the `anchor-app` chart, the secrets plugin, the policies) is merged to
  `main` (PR #13). The policies were tested on a kind cluster on 2026-12-22; results are in
  [Security: known limits](security.md#known-limits). Later weeks are not built.
- **Overview:** [Bring your own apps](index.md)
- **Decisions:** [0015](../adr/0015-byo-apps-and-tiered-contract.md) to [0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md)

## Context

Teams already have services, micro-frontends, shared libraries, their own auth, gateway and
database. They want to register those apps from the portal and have Anchorlane use them as they are.
Anchorlane adds the mandatory monitoring. It adds auth, a gateway or a database only when the team
opts in.

Today the platform assumes a single source of truth: one GitOps repo (`gitopsRepoURL` in
`infra/bootstrap/platform-apps/values.yaml`), one AppProject that accepts only
`https://github.com/anchor-lane/*` (`infra/bootstrap/platform-apps/templates/60-services.yaml`),
GitHub-only Octokit code in `anchor:gitops:add-app`, and a Kyverno policy that admits only
GitHub-keyless signatures from Anchorlane CI (`infra/platform/kyverno/verify-images.yaml`). The BYO
design removes these limits one at a time, and keeps each golden path working throughout.

## 1. Install config

Self-installed copies and the shared instance use the same chart. The differences go into an
`install:` block in `infra/bootstrap/platform-apps/values.yaml`:

| Key | Meaning |
|---|---|
| `domain` | Base domain for ingress hosts. Empty means the top-level domain set by `scripts/bootstrap.sh`. |
| `anchorOrg` | Git org where Anchorlane's own repos live |
| `anchorConfigRepo` | Repo with `teams/*.yaml`, by default `anchor-lane/teams` ([ADR 0031](../adr/0031-teams-are-set-up-in-the-portal.md)). Empty means this repo, at its tracked revision. |
| `registry` | Default OCI registry for Anchorlane's own images. Defined now; used from week 9. |
| `cosign` | Name of the signing key Secret (local) or a KMS key ARN (cloud). Defined now; used from week 9. |

A separate `byoTeams.enabled` switch turns the team ApplicationSet on or off.

`ANCHOR_PLATFORM_VALUES` names a values file. `scripts/lib/merge-values.py` deep-merges it into the
generated root values, and the file wins on conflicts. An install can therefore override `install.*`
without writing a duplicate key.

The hardcoded `anchor-lane` values are replaced by these keys in the AppProject,
`gitopsRepoURL`, the portal `app-config*.yaml` files and `scripts/bootstrap.sh`. Existing golden
paths keep working with the current values.

## 2. Team onboarding

Onboarding happens once per team. It is separate from registering an app. The platform team
gates it.

1. The form "Set up a team" opens a PR that adds `teams/<team>.yaml` to the Anchorlane config repo. The file
   has five fields: `name`, `gitopsRepoURL`, `sourcePatterns` (a list), `registry` and `quota`
   (`small`, `medium` or `large`). Example: `teams/acme.example.yaml`. The format is described in
   `teams/README.md`.
2. The platform team reviews and merges the PR.
3. The ApplicationSet `byo-teams` (`infra/bootstrap/platform-apps/templates/61-byo-teams.yaml`) reads
   `teams/*.yaml` with a git generator. It skips `teams/*.example.yaml`. For each team it creates
   the Application `byo-team-<team>`, which renders the chart `infra/platform/byo-team/`:
   - Namespaces `byo-<team>-dev`, `byo-<team>-prod` and `byo-<team>-build`, with ResourceQuota and
     LimitRange. They carry the labels `app.kubernetes.io/managed-by: anchor-byo-team` and
     `anchor.dev/team`, and the annotation `anchor.dev/domain`. They carry `Delete=false`, so
     removing a team file leaves them in place.
   - A NetworkPolicy: default deny on ingress, allowing Traefik, monitoring and the same namespace. Egress is open.
   - An AppProject `byo-<team>`. Its `sourceRepos` are the team's source patterns, the Anchorlane chart
     repo and the team's GitOps repo (the GitOps repo is needed as a values source). Its destinations
     are the team's namespaces. Its cluster-scoped whitelist is empty. It blacklists NetworkPolicy,
     ResourceQuota, LimitRange, Role and RoleBinding, so a team cannot remove its own default deny or
     quota, and cannot create RBAC. The platform's portal Role comes from the `byo-team-<team>`
     Application in the platform's own project, not from the team project. The project is named
     `byo-<team>` so that a team file cannot overwrite platform projects such as `default` or `services`.
   - An ApplicationSet `<team>-apps` in project `byo-<team>`, with a git generator on the team's
     GitOps repo. Application names are `<team>--<name>-<env>`, because Argo CD Application names are
     global. The `--` separator is reserved: a team name cannot contain `--`, and the chart fails if a
     release name contains `--`.
   - A second NetworkPolicy, `anchor-cnpg-operator`, in each team namespace. It lets the CloudNativePG
     operator (namespace from the `cnpgNamespace` value, default `cnpg-system`) reach pods labelled
     `cnpg.io/cluster` on TCP 8000. Port 5432 is not opened; a live test on 2026-12-22 showed 8000 is enough.
   - A ServiceAccount in `byo-<team>-build` for Argo Workflows.
4. The golden-path `services` AppProject denies the `!byo-*` namespaces and blacklists
   NetworkPolicy, Role and RoleBinding. Golden-path services therefore cannot land in a team
   namespace. Without the deny, the `*-dev` glob would match `byo-<team>-dev`. The deny covers the
   in-cluster server URL only.
5. Team names cannot start with `byo-`.
6. The config repo defaults to this repo (the `teams/` folder, at its tracked revision).
   `install.anchorConfigRepo` overrides it.
7. The Argo CD repository credentials are Secrets in the `argocd` namespace, labelled with
   `project: byo-<team>`. Only that team's project can use them. Values are entered through the
   secrets endpoint, not written by a scaffolder action ([ADR 0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md)).

Checks on team files, run by `scripts/lib/check-teams.py` in `make lint`:

- `name` must equal the file name.
- `sourcePatterns` need a literal host and org. A pattern such as `https://*` or `https://github.com/*` is rejected.
- `gitopsRepoURL` is an exact URL with no wildcard, and it is unique across teams.

Tenancy rules are in [ADR 0018](../adr/0018-team-tenancy-and-onboarding.md) and
[Security](security.md).

## 3. Shared chart `charts/anchor-app/`

One chart in the Anchorlane repo serves every brought-in app. Behaviour comes from values, not from
a copied chart per app.

| Value | Purpose |
|---|---|
| `kind` | `service` or `static` (micro-frontend or SPA). `static` renders an nginx `default.conf` (the image must be nginx-unprivileged style, with a `/healthz` location and an optional SPA fallback) and forbids `migration`, `database.cnpg`, `oidc` and `metrics.path`. `static.root` is checked for `..`. |
| `image` | `repository` plus a `tag` or a `digest`. Required. |
| `port` | Container port, 1024 or higher. Required. |
| `team`, `system` | Labels and catalog metadata. `team` and `domain` are set as platform Helm parameters and override the team's values. |
| `writablePaths` | Extra paths the app may write to, besides `/tmp`. `..` is rejected. |
| `imagePullSecrets` | Pull secret names. Default `[]`. `ghcr-pull` is denied. |
| `probes.livenessPath` | Liveness and health path |
| `probes.readinessPath` | Readiness path. Defaults to the liveness path. |
| `env` | Plain environment values. The names `PORT`, `NODE_EXTRA_CA_CERTS`, `DATABASE_URL`, `OIDC_ISSUER_URL` and `OIDC_AUDIENCE` are reserved and rejected. |
| `envFromSecret` | Names of Kubernetes Secrets to load as environment. `ghcr-pull` is denied. |
| `configFiles` | Path and content pairs, mounted from a ConfigMap (used for gateway route tables). Paths cannot be under `/tmp` or `/etc/anchor-ca`, and `..` is rejected. |
| `ingress` | Host and path rules on the team's API host, as a Traefik IngressRoute |
| `migration.command` | Without CNPG: an Argo CD PreSync Job. With CNPG: a Sync hook in wave 0, after the Cluster is healthy (see below). It mounts only `/tmp`, `anchor-ca` and the writable paths. |
| `database.cnpg.enabled` | Creates a CloudNativePG cluster (opt-in). The Cluster is never an Argo CD hook. It has sync-wave -1 and `Prune=false,Delete=false`, so a deploy cannot delete the database. With CNPG, the migration Job is a Sync hook in wave 0 (`BeforeHookCreation`, `backoffLimit: 3`), after the Cluster is healthy. The Rollout is wave 1. |
| `oidc` | Keycloak client settings (opt-in). Setting it adds `OIDC_ISSUER_URL` and `OIDC_AUDIENCE`. |
| `metrics.path` | Optional ServiceMonitor, only if the app declares `/metrics` |
| `probe.enabled` | Creates a blackbox `Probe` on the health path (on by default). Skipped if the Probe CRD is absent. The probe prober is fixed by the platform; the chart no longer takes a `probe.prober` value. |

The ServiceMonitor is skipped in the same way when its CRD is absent.

The chart uses a Rollout with a canary. `rollout.analysis.template` is limited to
`anchor-http-health` or `anchor-ingress-health`. The analysis arguments are limited to `interval`,
`rate-window` (durations), `count` and `failure-limit` (integers), and `max-error-ratio` and
`max-p95-seconds` (numbers). `anchor-ingress-health` is built on Traefik's
`traefik_service_requests_total` and duration metrics. It judges the whole Service. It does not
split by path, so there is no traffic router and no per-path strip-prefix Middleware. It runs only
when the app has an ingress.

### Hosts

- `ingress.host` must equal `<team>.<domain>` or end with `.<team>.<domain>`.
- `ingress.tls.clusterIssuer` is not configurable. It is pinned to the platform issuer
  (`anchor-local-ca` locally).
- A Kyverno ValidatingPolicy, `anchor-byo-hosts` (`infra/platform/kyverno/byo-hosts.yaml`), denies
  IngressRoute, IngressRouteTCP, Ingress, Gateway API HTTPRoute and TLSRoute, and Certificate objects
  in byo namespaces whose hosts fall outside `<team>.<domain>`. An IngressRouteTCP `HostSNI` must be
  inside `<team>.<domain>`, and `HostSNI(`*`)` is rejected. An HTTPRoute or TLSRoute must set
  `spec.hostnames`, and each name must be inside the team domain. IngressRoute rules must be `Host(`h`)`, optionally `&& PathPrefix(...)`.
  Certificates may set only `dnsNames` and `commonName`.
- **Tested live.** The host policy passed 13 of 13 cases on a kind cluster on 2026-12-22. HTTPRoute and
  TLSRoute are untested because the Gateway API CRDs are not installed. See
  [Security: known limits](security.md#known-limits).

The security defaults match the [service contract](../architecture/service-contract.md):
non-root, read-only root filesystem, `/tmp` as an emptyDir, and resource limits. `NODE_EXTRA_CA_CERTS`
is set from the `anchor-ca` bundle.

`values.schema.json` is strict (`additionalProperties: false`). It requires `kind`,
`image.repository`, `port` and a `tag` or `digest`. Helm enforces it on `lint`, `template` and
`install`. Checks run in `make lint`: `helm lint` and `helm template | kubeconform` on four value
permutations, and 14 invalid-value cases that the chart must reject. The portal form is planned to
validate against the same file.

## 4. Portal: "Bring your own app" template and actions

### Template

`templates/byo-app/template.yaml` has no skeleton: it creates no repository.

**Built in week 8 (services with a ready-made image, [ADR 0029](../adr/0029-register-a-ready-made-image.md)):**

| Page | Fields |
|---|---|
| App | Name, description, team, optional system, optional link to the source |
| Access and image | The team's GitOps repository, with a token if the portal has no access yet (`ByoGitopsAccess`). The image, from one of the team's registries, with a registry login if it is private (`ByoImage`) |
| Runtime | Port, health path, optional readiness and metrics paths |
| Settings | A `.env` file for dev, and optionally one for prod (`ByoEnv`) |

The task then runs three steps:

1. `anchor:byo:check-app` checks everything that a later step depends on. Nothing exists yet if it fails.
2. `anchor:grafana:create-dashboard` creates the dashboard.
3. `anchor:byo:add-app` pushes the branch `add-<name>` and opens the pull request.

If a step fails, `anchor:scaffolder:rollback` removes the dashboard, and `add-app` deletes its own branch.

The pull request adds:

| File | Holds |
|---|---|
| `dev/<name>/config.yaml` | The name. Argo CD deploys a folder that has this file. |
| `dev/<name>/values.yaml` | Settings that are not secret, for the chart `anchor-app` |
| `dev/<name>/catalog-info.yaml` | The app's page in the portal |
| `prod/<name>/values.yaml` | Only when prod settings were given. Without a `config.yaml` it is not deployed. |

**Updates.** `templates/byo-update-app/template.yaml` changes an app that is registered. Its one step,
`anchor:byo:update-app`, edits only the given fields of `<env>/<name>/values.yaml`, keeps comments and
everything else, and opens a pull request from the branch `update-<name>-<env>-<id>`. The id comes from
the change, so the same change cannot be proposed twice. New secret settings are merged into the stored
Secret, and `secretsUpdatedAt` in `values.yaml` gets a new time, which restarts the app after the merge.

A team's own pipeline can propose a new version with `examples/pipelines/update-image.sh`, a script for
`sh`, `git`, `curl`, `awk` and `base64` that changes only `image.tag`.

**Planned:** the full form, with one path for each app kind: service, frontend, gateway or library.

1. **Source.** Git URL, branch, and credential type (token or SSH key). The credential goes through the secrets endpoint. "Test connection" checks it before saving.
2. **Image.** "Build from repo" (Dockerfile path, or the Anchorlane stack Dockerfile; registry push credential; optional npm registry URL and token as a BuildKit secret mount) or "use my image" (image reference).
3. **Runtime.** Port (prefilled from `EXPOSE`), health path, optional readiness path, optional metrics path, and the `.env` intake per environment (`EnvFileField`). The form asks "Need migrations on deploy?" and takes a command if yes.
4. **Optional parts.** Own auth (issuer URL) or an Anchorlane Keycloak client. Own gateway or Traefik routing. Own database (`DATABASE_URL` as a secret) or an Anchorlane CloudNativePG database.
5. **Routes.** Route table (`RouteTableField`), prefix to service, for the team's gateway or the API host. Inter-service URLs (`*_SERVICE_URL`) are offered from the in-cluster Service URLs of the team's other apps.
6. **GitOps repo.** Taken from the team's onboarding file, with its credential.

The custom field extensions live in `portal/packages/app/src/modules/`.

### Catalog entries

The catalog provider in `portal/plugins/catalog-backend-module-anchor-byo` reads
`dev/<name>/catalog-info.yaml` (or `prod/`) from every team's GitOps repository. It looks every two
minutes, and downloads a repository only when its default branch has a new commit.

The provider takes the title, description, tags, links, type, lifecycle and system from the file. It
sets everything else itself: the owner is the team, the namespace is the team's own, and the
annotations point only to that team's app. An entry with another owner is skipped, with a warning in
the portal's log. If a repository cannot be read, its entries stay as they were.

### Secrets endpoint

A backend plugin, `portal/plugins/anchor-secrets-backend`, with these routes:

| Route | Does |
|---|---|
| `POST /api/anchor-secrets/:team/:name?env=dev\|prod` | Stores the values. The body is only `{values}`. `env` defaults to `dev`. With `mode=merge` the other stored values stay (not in cloud mode). |
| `GET /api/anchor-secrets/:team/:name/status?env=dev\|prod` | Returns `{exists, updatedAt}` only |
| `GET /api/anchor-secrets/:team/byo/access` | The team's GitOps repository and registries, and whether a login is stored for each |
| `POST /api/anchor-secrets/:team/byo/gitops-login` | Stores `{username, token}` for the GitOps repository |
| `POST /api/anchor-secrets/:team/byo/registry-login` | Stores `{registry, username, token}` as a pull secret in dev and prod, and with `push: true` also for builds |
| `POST /api/anchor-secrets/:team/byo/source` | Whether the portal can read a source repository, and its branches |
| `POST /api/anchor-secrets/:team/byo/source-login` | Stores `{url, username, token}` for one source repository |

The POST response is `{reference, keys, namespace}`. Key names come back. No values are returned.
The namespace is `byo-<team>-<env>`, and the Secret is named `<name>`.

The caller must be a user who is a direct member of the catalog group `group:default/<team>`
(no inheritance from child groups), or a user in the platform group, which may write for any team.
The body is parsed by hand, so a parse error cannot echo the input. A canary test checks that
values never reach logs, errors or responses.

The values go straight to a K8s Secret (local) or AWS Secrets Manager (cloud), chosen by
`anchor.secrets.store`. The template receives only the reference. Details are in
[Security](security.md) and [ADR 0017](../adr/0017-byo-secrets-intake.md).

Argo CD repository credentials use a separate route, `POST /api/anchor-secrets/:team/repo-credentials`,
with body `{url, username, token}` (HTTPS) or `{url, sshPrivateKey}` (SSH). It always writes a K8s Secret
in `argocd`. A status route (POST with `{url}`) and a platform-only `DELETE` exist too. The URL must match
the team's `sourceRepos`. See [Security](security.md#argo-cd-repository-credentials) and
[ADR 0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md).

### Actions

New actions live in `portal/plugins/scaffolder-anchor-actions/src/actions/byo/`. Each has zod
inputs, is idempotent, supports dry-run, and never logs secret inputs.

| Action | What it does |
|---|---|
| `anchor:byo:check-app` (built) | Checks that an app can be registered: membership, the team, a free name, the image and its registry, the stored secrets, and access to the GitOps repository. Read-only. |
| `anchor:byo:add-app` (built) | Pushes the branch `add-<name>` and opens the pull request |
| `anchor:byo:check-app` with `build` (built) | Also checks that the source can be read, the branch exists, and the login can push the image |
| `anchor:byo:update-app` (built) | Edits the given fields of `values.yaml` on a new branch and opens the pull request |
| `anchor:byo:secret-refs` | In cloud mode, adds the ExternalSecret. The check that the Secrets exist is in `anchor:byo:check-app`. |
| `anchor:byo:repo-credentials` | Checks that the team's Argo CD repository credential exists, from the team's index ConfigMap. Takes no values. Returns `secretName` and `project` ([ADR 0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md)). |
| `anchor:byo:sign-image` | For "use my image": pulls by digest, runs Trivy and Syft, and signs |
| `anchor:byo:remove-app` | Offboarding: deletes the GitOps folder (PR), Secrets, dashboard and catalog entity |

`anchor:gitops:add-app` stays for the golden paths. `anchor:byo:add-app` works with any Git host over
https (`portal/plugins/anchor-byo-node`):

| Host | Driver |
|---|---|
| GitHub, GitLab, Bitbucket Cloud | Pushes a branch with `isomorphic-git`, then opens a PR or MR through the host's API |
| Any other host | Pushes the branch. The team merges it. |

The files come from `src/actions/byo/app.ts`. A test checks the values against the chart's schema.

Two existing pieces are reused:

- `anchor:grafana:create-dashboard`, with a new template `observability/dashboards/byo-app.json` (Traefik RED, pod resources, Loki logs, probe status, alerts)
- `anchor:keycloak:create-client`, when the Keycloak fallback is ticked

## 5. Builds

Brought-in repos are built in the cluster, with no CI in the team's repo. See
[ADR 0016](../adr/0016-in-cluster-builds-argo-workflows-buildkit.md).

```mermaid
flowchart LR
  user["Portal user"] --> form["Portal form: byo-app template"]
  form --> secrets["Secrets endpoint POST /api/anchor-secrets/#lt;team#gt;/#lt;name#gt;?env=#lt;env#gt;"]
  secrets --> k8s["K8s Secret #lt;name#gt; in byo-#lt;team#gt;-#lt;env#gt; (local)"]
  secrets --> sm["Secrets Manager entry + ExternalSecret (cloud)"]
  form --> gitops["Team GitOps repo: PR or branch"]
  gitops --> appset["ApplicationSet #lt;team#gt;-apps"]
  appset --> dev["byo-#lt;team#gt;-dev namespace"]
  form --> build["anchor-build Workflow (Build and deploy button)"]
  poll["Portal: looks for new commits"] --> build
  build --> registry["Team registry"]
  build --> cosign["Cosign signature (Anchorlane key)"]
  registry --> kyverno["Kyverno admission in byo-#lt;team#gt;-prod"]
  cosign --> kyverno
```

**Built in week 9 ([ADR 0030](../adr/0030-builds-without-credentials-in-the-build.md)):** the
WorkflowTemplate `anchor-build` in every `byo-<team>-build` namespace
(`infra/platform/byo-team/templates/builds.yaml`). One pod runs one container per step:

| Step | Does | Credentials it can see |
|---|---|---|
| `clone` | Fetches the newest commit of the branch, without history | Login for the source, if it is private |
| `build` | Rootless BuildKit with the repository's Dockerfile, or a standard one if it has none | None. An `.npmrc`, if the team gives one |
| `scan` | Copies the image out of reach of the build step, then Trivy. Stops at a CRITICAL vulnerability that has a fix | Token of the scan server |
| `sbom` | Syft, as SPDX | None |
| `push` | Pushes the scanned image, tagged with the first 12 characters of the commit | Login for the registry |
| `sign` | Cosign signs the digest and attaches the SBOM | Login for the registry, signing key |

If a step fails, the later ones do not run, so an image that fails the scan is never pushed.

Other parts of the build design:

- **Standard Dockerfiles** for repositories without one, in `infra/platform/byo-team/builds/`:
  `node-service`, `python-service` and `static-spa`. They use the lockfile's package manager, run the
  `build` script, and start what `start` starts. They are never added to the team's repository.
- **Logins** are in three Secrets per build namespace: `source-logins`, `registry-logins` and
  `npm-logins`. A build names a key in them, never another Secret.
- **Scan server.** One Trivy server in `anchor-builds` holds the vulnerability database for all builds.
- **Keys.** `scripts/bootstrap.sh` creates the signing key and the token of the scan server in
  `anchor-builds/build-keys`. Kyverno copies them into each build namespace.
- **Network.** A build can use the internet. In the cluster it reaches only DNS, the scan server and
  the Kubernetes API, where it has no login.
- **One build at a time** by default (`builds.parallelism`), with at most 3 GB of memory and 30 minutes.
- **Triggers.** The portal plugin `anchor-builds-backend` looks at the source of every app that has a
  `dev/<name>/build.yaml` every two minutes. It builds a commit once, one build per team at a time. A
  change of `build.yaml` starts a build too. The tab **Builds** has the history, the logs and "Build now".
- **Deployment.** After a build the portal commits `image.tag` and `image.digest` to
  `dev/<name>/values.yaml`, and the first time the `config.yaml` that turns the deployment on. If a branch
  rule forbids commits, it opens a pull request.
- **Kyverno (week 11).** `infra/platform/kyverno/verify-images.yaml` gains a key-based attestor for BYO
  namespaces, next to the keyless one for golden paths.
- **Cloud mode** has no builds yet: the signing key belongs in AWS KMS there.
- **Kaniko** is not used. Its upstream project was archived in 2025.
- **npm token.** It is a BuildKit secret mount (`RUN --mount=type=secret`). It never ends up in an image layer.

Per-environment frontend builds mean a micro-frontend shell is built once for dev and once for
prod, with the remote URLs of that environment. The `VITE_*` values are public once bundled, so
they can never hold secrets. See [Security](security.md).

## 6. Promotion to prod

1. On the entity page, the "Promote" button runs `anchor:byo:sign-image` if the image is "use my image" and not yet signed.
2. Frontends get a prod build first.
3. The portal opens a PR or branch that adds `prod/<name>/` to the team's GitOps repo.
4. The team merges it. That merge is the manual gate.
5. Argo CD syncs `byo-<team>-prod`. Kyverno refuses any digest that Anchorlane did not sign.

Until weeks 9 to 11, the prod ApplicationSet tracks the team's HEAD, so there is no per-run prod
gate. BYO images are not verified in prod until then. See [Security](security.md#known-limits).

This follows [ADR 0012](../adr/0012-promotion-and-canary-rollouts.md) for golden paths.

## 7. Monitoring baseline

The app's code does not change. The baseline is the same for every brought-in app.

| Signal | Source | Change needed |
|---|---|---|
| RED metrics per route | Traefik ServiceMonitor (`infra/bootstrap/platform-apps/templates/10-traefik.yaml`). Check that its service labels give per-app series. | None |
| Logs | Alloy ships pod logs to Loki (`41-alloy.yaml`) | None |
| CPU, memory, restarts | kube-prometheus-stack | None |
| Health probe | New `prometheus-blackbox-exporter` (`32-blackbox-exporter.yaml`), with one `Probe` per app from the chart | None |
| App `/metrics` | ServiceMonitor, only if the app declares `metrics.path` | Optional |

Alerts are one PrometheusRule for all teams, `observability/alerts/byo-apps.yaml`: health check down,
app cannot start, restart loop, 5xx ratio and p95 latency. They show in Grafana and send no messages
([ADR 0029](../adr/0029-register-a-ready-made-image.md)). Error ratio and latency need an ingress and some
traffic.

Before each new platform add-on is added, its memory use is measured on the laptop.

## Diagram notes

The diagram uses Mermaid, like the other architecture pages. Angle brackets in node labels are
written as `#lt;` and `#gt;` so the Mermaid parser does not read them as HTML.
