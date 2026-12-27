# BYO security

- **Status:** Proposed. Planned for weeks 7 to 12. Week 7 code is merged to `main` (PR #13). The
  policies were tested on a kind cluster and the IAM policy with the AWS IAM policy simulator on
  2026-12-22; see [Known limits](#known-limits). The Argo CD repository credential endpoint was
  reviewed by security and tested on kind the same day.
- **Decisions:** [ADR 0017](../adr/0017-byo-secrets-intake.md) (secrets),
  [ADR 0018](../adr/0018-team-tenancy-and-onboarding.md) (tenancy),
  [ADR 0019](../adr/0019-portal-health-cards-and-grafana-viewer-token.md) (portal health)
- **Existing rules:** [ADR 0008](../adr/0008-scaffolder-actions-credentials.md) (scaffolder
  credentials), [ADR 0011](../adr/0011-supply-chain-signing-and-admission.md) (signing and admission)

## Git credentials

| Use | Credential | Scope |
|---|---|---|
| Read source | Username and access token, or SSH deploy key with a pinned known_hosts entry | Read-only |
| Write GitOps | The Anchorlane GitHub App, or a token for the team's GitOps repo (https only). The token is in the Secret `gitops-write` in `byo-<team>-build`. | Contents and pull requests on that repo only |
| Pull images | Username and token for one registry, in a pull secret in `byo-<team>-dev` and `-prod` | Read-only |
| Argo CD pull | Repository Secret in `argocd`, labelled with the team project. Entered through the secrets endpoint, not the scaffolder. | Read-only, usable only by that project ([ADR 0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md)) |

- **No account passwords.** Anchorlane never asks for a password. Most git hosts no longer accept
  account passwords over HTTPS, and a password would grant the whole account, not one repo.
- **Read and write are separate.** The source credential cannot push. The GitOps credential
  cannot read anything but the GitOps repo.
- **Known hosts are pinned.** For SSH, the form takes the host key, and the clone fails when it
  does not match.

## Secrets endpoint

Secret values never go through the scaffolder task. The portal has a separate backend plugin
(`portal/plugins/anchor-secrets-backend`) with these routes:

| Route | Does |
|---|---|
| `POST /api/anchor-secrets/:team/:name?env=dev\|prod` | Stores the values. The body is only `{values}`. `env` defaults to `dev`. |
| `GET /api/anchor-secrets/:team/:name/status?env=dev\|prod` | Returns `{exists, updatedAt}` only |
| `GET /api/anchor-secrets/:team/byo/access` | Says which logins are stored. Never returns one. |
| `POST /api/anchor-secrets/:team/byo/gitops-login` | Stores the login for the team's GitOps repository |
| `POST /api/anchor-secrets/:team/byo/registry-login` | Stores the login for one of the team's registries |

1. The caller must be a direct member of the catalog group `group:default/<team>` (no inheritance
   from child groups). Members of the platform group may write for any team.
2. The values go straight to the storage backend (below).
3. Nothing is logged. No values are returned.
4. The POST response is `{reference, keys, namespace}`. `reference` is the Secret name, for example
   `users`. The namespace is `byo-<team>-<env>`. The template receives only the name. The key names
   come back, so the form can show them.
5. The body is parsed by hand, so a parse error cannot echo the input. A canary test checks that
   values never reach logs, errors or responses.

### Argo CD repository credentials

Argo CD reads repository credentials only from Secrets in `argocd`, so these always go to a K8s
Secret there, in local and cloud mode ([ADR 0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md)).

| Route | Does |
|---|---|
| `POST /api/anchor-secrets/:team/repo-credentials` | Body `{url, username, token}` (HTTPS) or `{url, sshPrivateKey}` (SSH). Writes the Secret. |
| `POST /api/anchor-secrets/:team/repo-credentials/status` | Body `{url}`. Returns whether the credential exists. A POST keeps URLs out of request logs. |
| `DELETE /api/anchor-secrets/:team/repo-credentials` | Body `{url}`. Platform group only. Idempotent. |

- The URL must match the team's `sourceRepos`. The SSH user must be `git`, and the host must be in
  Argo CD's known hosts. Passwords are refused.
- A team may hold at most 20 credentials (`anchor.secrets.repoCredentials.maxPerTeam`). Above that, 409.
- The portal keeps a non-secret index ConfigMap per team, `anchor-repo-credentials-<team>`, in its own
  namespace. The scaffolder action reads only that index.
- Errors and logs never contain the URL or the credential.

### Logins for Git and registries

The user never enters an address for a login. The portal takes the GitOps repository and the
registries from the team's AppProject, which only the platform team can change. So a token goes only
to the host that the platform team approved. The portal checks that the Git login may push before it
stores it. It checks a registry login when the app is added.

- The Git login is used by the portal to push branches and open pull requests, and by Argo CD to read
  the same repository. Members of the team can replace it, but nobody can read it in the portal.
- The portal follows no redirects when it talks to a Git host. It refuses a repository that is over 10 MB
  to download, over 50 MB unpacked, or has a file over 1 MB or more than about 20,000 files and folders. It checks this,
  and how the download is packed, before it uses anything, so a team's repository cannot stop the
  portal for the others.
- The registry login becomes a Secret of type `kubernetes.io/dockerconfigjson`, named
  `registry-<hash of the registry>`. The admission policy allows the portal this type only with such a name.
- A registry can name another host for its login service. The portal sends the login there only if it
  knows that host: `auth.docker.io` for Docker Hub, `gitlab.com` for `registry.gitlab.com`, and the ones
  in `anchor.byo.registryTokenHosts`.
- Catalog namespaces other than `default` belong to the teams' own apps. The portal refuses a
  `catalog-info.yaml` from anywhere else that uses one, so nobody can take the page of a team's app.

### Storage

| Environment | Where the value lives | How it reaches the app |
|---|---|---|
| Local (kind) | K8s Secret `<name>` in namespace `byo-<team>-<env>` | Mounted through `envFromSecret` |
| Cloud (EKS) | One Secrets Manager entry, id `<prefix>/byo-<team>-<env>/<name>`, holding the whole secret as one JSON object (KMS-encrypted) | An ExternalSecret with `dataFrom.extract` syncs it into a K8s Secret |

**Local.** The store refuses (409) to overwrite a Secret that lacks the label
`app.kubernetes.io/managed-by: anchor-secrets`. A Secret that another tool owns is never replaced.
A ValidatingAdmissionPolicy (`infra/platform/kyverno/portal-secrets-vap.yaml`) limits the portal
ServiceAccount's Secret writes in byo namespaces to Anchorlane-labelled Opaque Secrets:

- CREATE needs the label.
- UPDATE needs the old object to carry the label, and the label must stay on the new object.

**Cloud.**

- The AWS store describes the secret first and refuses (409) unless it carries the tag
  `app.kubernetes.io/managed-by=anchor-secrets`. The two tag keys `app.kubernetes.io/managed-by`
  and `anchor.dev/team` are set when the secret is created. The create race is handled.
- The pod identity has these permissions, all scoped to `<prefix>/byo-*/*`:
  - `DescribeSecret` on `<prefix>/byo-*/*`, without a tag condition. A name that does not exist then
    returns "not found" rather than "access denied", so the store can tell create from update without
    reading any value.
  - `PutSecretValue`, only when the resource has the tag `managed-by` (`aws:ResourceTag` condition)
  - `CreateSecret` and `TagResource`, only when the request carries the `managed-by` tag
    (`aws:RequestTag`), limited to the two tag keys (`aws:TagKeys`) and to the `secretsmanager:Name` condition
  - `TagResource` also requires that the secret's existing `managed-by` tag, if any, is
    `anchor-secrets` (`StringEqualsIfExists` on `aws:ResourceTag`), so the portal cannot re-tag a secret
    that another tool owns and then overwrite it
  - No `GetSecretValue`, so the portal cannot read values back.
  - KMS permissions only when a key variable is set.
- The config keys are under `anchor.secrets.*`: `store`, `platformGroup`, `teamPattern`, `maxKeys`,
  `maxBytes` and `aws.prefix`. The environment variables are `ANCHOR_SECRETS_STORE` and
  `ANCHOR_SECRETS_PREFIX`.

Values are never read back. The status route shows only whether a value exists and when it was
set. Key names are shown; values never are. To change a value, the user enters it again (rotation).

## Env files

The `.env` intake works in the browser:

1. The user pastes or uploads a `.env` file, per app and per environment.
2. The browser parses it and suggests which keys are secrets (for example `*PASSWORD*`,
   `*TOKEN*`, `*SECRET*`, `*KEY*`, and `DATABASE_URL`).
3. The user confirms each classification.
4. Plain keys go to `values.yaml` under `env`. Secret keys go through the secrets endpoint.
5. The file itself is not stored and not sent to the server.

`VITE_*` keys are built into the browser bundle, so they are public. The form refuses any
secret-classified key for a `VITE_*` name.

## Expiry and rotation

- Each token has an expiry date stored with its reference.
- The portal warns before the date. The warnings are part of week 12.
- Rotation is re-entering the value through the same endpoint. The old value is replaced.

## Image signing for brought images

- **Golden paths** keep keyless signing from Anchorlane's GitHub Actions CI ([ADR 0011](../adr/0011-supply-chain-signing-and-admission.md)).
- **Build from repo** signs during the build, with Anchorlane's key (Cosign key pair, or AWS KMS in cloud).
- **Use my image** is pulled by digest, scanned with Trivy, given a Syft SBOM, and signed with
  Anchorlane's key in the team's registry. Nothing is rebuilt.
- **Admission.** Kyverno in `byo-<team>-prod` admits only digests with an Anchorlane key signature. An
  unsigned digest is refused.

Keyless signing needs GitHub's OIDC issuer, so it does not work for every git host. That is why
brought images use a key.

## Tenancy guardrails

| Guardrail | Effect |
|---|---|
| AppProject per team | Named `byo-<team>`, so a team file cannot overwrite `default` or `services`. A team's apps can use only its own repos and namespaces. The cluster-scoped whitelist is empty. It blacklists NetworkPolicy, ResourceQuota, LimitRange, Role and RoleBinding, so a team cannot remove its own default deny or quota, and cannot create RBAC. |
| Golden-path `services` project | Denies the `!byo-*` namespaces and blacklists NetworkPolicy, Role and RoleBinding. The deny covers the in-cluster server URL only. |
| Namespaces `byo-<team>-dev`, `byo-<team>-prod`, `byo-<team>-build` | Separate per team and per environment. Labelled `app.kubernetes.io/managed-by: anchor-byo-team` and `anchor.dev/team`. |
| Team names | Cannot start with `byo-` or contain `--`. The chart fails if a release name contains `--`. |
| Hosts | `ingress.host` must be `<team>.<domain>` or end with `.<team>.<domain>`. The issuer is pinned by the platform. The Kyverno policy `anchor-byo-hosts` covers IngressRoute, IngressRouteTCP (`HostSNI` inside the team domain; `HostSNI(`*`)` rejected), Ingress, Gateway API HTTPRoute and TLSRoute (`spec.hostnames` required, inside the team domain), and Certificate. Tested live except HTTPRoute and TLSRoute ([known limits](#known-limits)). |
| NetworkPolicy | Ingress is denied by default. It is allowed from Traefik, monitoring and the same namespace. A second policy, `anchor-cnpg-operator`, lets the CloudNativePG operator reach `cnpg.io/cluster` pods on TCP 8000 (5432 is not opened; 8000 is enough, tested live). Egress is open, so apps can reach their databases and the internet. |
| Teams and RBAC | Teams cannot create Role or RoleBinding (blacklisted in the team project). The portal's own Role comes from the platform's `byo-team-<team>` Application. |
| ResourceQuota and LimitRange | Caps CPU, memory and object counts per team |
| Chart hardening | `ghcr-pull` is denied in `envFromSecret` and `imagePullSecrets`. The `ghcr-pull` copy policy skips byo namespaces. Analysis templates and arguments are restricted. `..` is rejected in paths. |
| Portal permissions | A user acts only on the teams they are a direct member of (catalog group `group:default/<team>`, synced from Keycloak). Group `platform` can act on any team. |
| Argo CD repo credentials | Labelled `project: byo-<team>`, so one team cannot use another's. The portal can create, update and delete Secrets in `argocd`, but cannot read them. ValidatingAdmissionPolicies in the portal chart limit writes to the repository shape and to Anchorlane-managed Secrets. The URL must match the team's `sourceRepos`, and SSH hosts must already be in Argo CD's known hosts ([ADR 0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md)). |
| Pod logs | The `kubernetes.proxy` permission is given to group `platform` only (see below) |

## Shared Grafana Viewer token

The portal's Grafana cards call Grafana through a GET-only proxy. The proxy uses one
service-account token with the Viewer role. [ADR 0019](../adr/0019-portal-health-cards-and-grafana-viewer-token.md)
records this trade-off.

- **Consequence.** Every portal user sees what the Viewer token sees, which can be more than
  their team's dashboards.
- **Limits.** The token stays in the portal backend. The proxy allows GET only. The token has
  no write role.

## Pod logs

Pod logs can contain secrets that an app printed. The Kubernetes tab's log view therefore needs
the `kubernetes.proxy` permission. That permission goes to Keycloak group `platform` only.

## npm tokens

An npm token for a private registry is a BuildKit secret mount
(`RUN --mount=type=secret`). It is read during the build and is never written to an image layer.

## Checks in CI

A Kyverno CLI check runs in CI on each values change. It rejects plaintext `env` values whose
key names match `*PASSWORD*` or `*TOKEN*`. This catches a secret that was pasted into a values
file by mistake. `scripts/lib/check-teams.py` checks team files in `make lint`.

## Builds

A build runs code that nobody at Anchorlane has seen: the Dockerfile and the scripts of every npm package
in it. [ADR 0030](../adr/0030-builds-without-credentials-in-the-build.md) has the reasons for this design.

| Protection | How |
|---|---|
| No credentials for the team's code | Each step mounts only its own secret. The build step has none, and the pod mounts no Kubernetes token. `make lint` checks it. |
| No way into the cluster | A NetworkPolicy blocks private addresses and the cloud's metadata service. |
| No false scan result | The scan server needs a token that only the scan step has, and no build uses the results of another. |
| What was scanned is what runs | The scan step works on a copy that the build step cannot reach. Only that copy is pushed, and its digest is signed. Images for several platforms are refused. |
| Only your team's sources | The portal connects only to addresses that match `sourcePatterns` in the team file. |
| Logins go to one address | The login for a source is stored with its address, and redirects are refused. |
| Only the team's registries | The push step refuses other addresses. |
| No other Workflows | The controller runs only Workflows that name our template and add nothing to it. |

A build that breaks out of its container reaches the node, and with it the secrets on it. Builds on
separate nodes would help; a local cluster has one node.

**Who can do what:** whoever can write to a team's GitOps repository can start builds of the team's
sources and push to its registries, with the stored logins but without seeing them. Someone who takes over
the portal can have images signed.

**Known limits of builds:** stored logins cannot be removed in the portal yet; all teams share one signing key; the signature names the team. A local cluster
sets no limit for the processes of a pod, so a build limits its own to 8192. Values for a build are
public: with the team's own Dockerfile they can end up in the history of the image.

## Audit

- The scaffolder task log records who registered or changed which app, and when.
- Secret values are never written to the task log.

## Known limits

**"Use my image" (week 8):**

- **Registries** are enforced by the form and the portal server only. Someone who can merge in the
  team's GitOps repository can still write another image into `values.yaml`. The cluster rule comes in
  week 11.
- **Cloud mode:** the portal stores the settings in AWS Secrets Manager, but it does not yet create the
  ExternalSecret that brings them to the app. Git and registry logins are Kubernetes Secrets in both modes.
- **Updates:** a new secret setting is stored before the pull request is merged. Anyone who may write for
  the team can change the app's secrets without a review; the pull request shows only their names.
- **The pipeline script** needs a token that can write to the GitOps repository. Whoever can change the
  pipeline can use it, so limit the token to that repository and the job to protected version tags.
- **Version tags** are not pinned to a digest yet, so the registry's owner can still change what a tag means.

**Platform (week 7):**

Tested on 2026-12-22: the Kubernetes items on a fresh kind cluster (Kubernetes 1.37, Argo CD 3.6,
Kyverno 1.20) with a throwaway team, and the IAM policy with the AWS IAM policy simulator. "Open" items
are accepted or tracked, not solved.

| Item | Status | Result |
|---|---|---|
| `services` project `!byo-*` deny | Verified | Argo CD rejects a `services` Application aimed at `byo-<team>-dev` ("do not match any of the allowed destinations"); a control aimed at another `*-dev` namespace gets no destination error, so the deny wins over the `*-dev` glob. |
| `anchor-byo-hosts` policy | Verified, partly | 13 of 13 cases correct: platform hosts, another team's host, a look-alike suffix (`evil<team>`), an `\|\|` clause, `HostSNI(*)`, and Certificates or Ingresses for platform hosts are denied; the team's own hosts are allowed. `HTTPRoute` and `TLSRoute` are untested because the Gateway API CRDs are not installed. |
| Portal Secret VAP | Verified | As the portal ServiceAccount: unlabelled create, non-Opaque type, taking over a foreign Secret and dropping the label are denied; a labelled create and a replace that keeps the label are allowed. RBAC denies `patch`, `delete`, `list` and every non-team namespace. |
| Portal read gap | Open, accepted | Confirmed: the portal can `get` any Secret in a byo namespace (RBAC cannot filter by label) but cannot `list` them. The VAP limits writes, not reads. |
| `ghcr-pull` exclusion | Verified | Not copied into `byo-*` namespaces; still present in golden-path namespaces. |
| CNPG operator port | Verified | A CNPG Cluster in a team namespace became healthy in about 30 s. The operator reaches TCP 8000; 5432 is closed to it, and other namespaces are blocked on both. 8000 is enough. |
| IAM tag conditions | Verified (simulator) | `DescribeSecret` is allowed on any `byo-*` name, so a new name gets "not found" and the store reaches `CreateSecret`. Put on untagged, other-owner or platform paths, `GetSecretValue`, creates without the tag, with an extra tag key or outside `byo-*`, and `UntagResource` are all denied. |
| Claiming an untagged secret under `byo-*` | Open, accepted | `TagResource` uses `StringEqualsIfExists` on the resource tag because AWS does not document which resource tags a secret has while `CreateSecret` is authorised. So a secret that someone else created under `byo-*` without a `managed-by` tag can still be tagged, then overwritten, by a compromised portal. Nothing else writes under `byo-*` (Terraform and External Secrets use other paths), and the portal code never tags an existing secret. Closing it needs a live AWS test of a strict `StringEquals`. |
| Secrets endpoint in a running portal | Verified | A signed-in member of `platform` wrote `byo-acme-dev/week7-demo`; the values were found nowhere else (portal logs, events, other Secrets and ConfigMaps, the portal database, and the git history of the Anchorlane and GitOps repos). Unauthenticated calls get 401. |
| No per-run prod gate | Open, planned | Until weeks 9 to 11, the prod ApplicationSet tracks the team's HEAD, and BYO images are not verified in prod. |
| Negation covers one URL | Open, accepted | The `!byo-*` deny covers the in-cluster server URL only. Only that server is registered today; another cluster added to Argo CD would need its own deny entry. |
| Index can drift from the Secret if it is deleted by hand | Open, accepted | The index ConfigMap `anchor-repo-credentials-<team>` is not updated, so the action may report that the credential exists. |
| Repo credentials are not removed on offboarding | Open, accepted | A platform-only delete endpoint exists. Nothing deletes a team's credentials automatically. Team offboarding (week 12) must call the delete endpoint for each of the team's credentials ([ADR 0020](../adr/0020-byo-repo-credentials-via-secrets-endpoint.md)). |
| Repo credential cap is not atomic | Open, accepted | The per-team cap (20) is checked before the write. Concurrent requests can overshoot it by a few. |
| The portal cannot read back or verify a repo credential | Open, accepted | Argo CD's repository connection status is the check. |
| Repo credential endpoint live test | Verified | On kind, as the portal service account: no get, list, watch or patch on `argocd` Secrets; 3 valid shapes admitted; 18 bad ones refused, each by its own rule (cluster type, project `default` or `platform`, `insecure`, a `stringData` bypass, `file://` and `http://` URLs, finalizers, ownerReferences, `immutable`, a tracking annotation, another team's name, replacing or deleting `argocd-secret`, a team takeover); planting `anchor-local-ca` refused. Through the portal: store, status, 403 for a URL outside `sourceRepos`, 400 for a token in the URL, platform-only delete (idempotent). Argo CD used the credential for `byo-acme` only: with a dummy token for the Anchorlane repo under `byo-acme`, the platform's `default` apps kept syncing. The dummy token was found nowhere else. |
| Repo credential policy checks the project prefix only | Open, accepted | Admission sees Secret data as base64 text and Kubernetes CEL has no decoder, so the policy compares encoded prefixes: `type` is `git`, `project` starts with `byo-`, and `url` starts with `https:/`, `ssh://` or `git@`. It keeps out `default` and other non-team projects. The exact `byo-<team>` is checked by the portal; a compromised portal could still point a credential at another team's project. |

## Related

- [Bring your own apps](index.md)
- [Contract](contract.md)
- [Design](design.md)
