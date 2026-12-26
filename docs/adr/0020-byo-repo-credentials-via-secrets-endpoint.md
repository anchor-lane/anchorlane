# 0020. BYO repo credentials through the secrets endpoint, stored as Argo CD Secrets

- **Status:** Accepted
- **Date:** 2026-12-22

## Context
A brought-in app's GitOps repo or source repo may be private. Argo CD needs a repository credential
for it, and Argo CD reads these only as Kubernetes Secrets in its own namespace (`argocd`). The
design ([BYO design](../byo/design.md), action table) first said a scaffolder action writes that
Secret. [ADR 0017](0017-byo-secrets-intake.md) keeps secret values out of the scaffolder, so the
action cannot take the value. Cloud mode uses Secrets Manager and an ExternalSecret for other
secrets, but Argo CD still reads the credential from a Kubernetes Secret.

## Decision
1. **Values enter through the secrets endpoint.** `POST /api/anchor-secrets/:team/repo-credentials`
   takes `{url, username, token}` for HTTPS, or `{url, sshPrivateKey}` for SSH. The SSH user must be
   `git`, and the host must already be in Argo CD's known hosts. It never takes an account password.
   The endpoint writes Secret `argocd/anchor-repo-<team>-<10 hex of sha256(normalised URL)>`, labelled
   `argocd.argoproj.io/secret-type: repository` and `app.kubernetes.io/managed-by: anchor-secrets`, with
   `project: byo-<team>`. Only that team's AppProject can use it. The URL must match the team
   AppProject's `sourceRepos`. URLs are normalised as Argo CD 3.x does (lowercase, trailing `.git`
   removed, scp and `ssh://` forms equivalent), so case variants share one Secret.
2. **The scaffolder action takes no values.** `anchor:byo:repo-credentials` reads the team's index
   ConfigMap, `anchor-repo-credentials-<team>` in the portal namespace. It fails if the credential is
   missing, and otherwise returns `secretName` and `project`. The task user must be a direct member of
   the team or of the platform group. This amends the [design](../byo/design.md), which said the action
   writes the Secret.
3. **The same in local and cloud mode.** The credential is a Kubernetes Secret in `argocd` in both modes.
   This departs from [ADR 0017](0017-byo-secrets-intake.md) ("Secrets Manager in cloud") for this one
   credential type.
4. **Index and limits.** The index ConfigMap (one per team) holds only non-secret fields: team, URL,
   `updatedAt`, `updatedBy`. If the index update fails after the Secret is written, the endpoint retries
   up to 5 times, then returns 503 and asks the caller to retry. Each team may hold 20 credentials
   (`anchor.secrets.repoCredentials.maxPerTeam`). Above that, the endpoint returns 409.
5. **Status and delete.** `POST .../repo-credentials/status` takes `{url}` in the body, so URLs never
   appear in request logs. `DELETE .../repo-credentials` takes `{url}` and is limited to the platform
   group. It is idempotent.
6. **Guardrails.**
   - The portal ServiceAccount has `create`, `update` and `delete` on Secrets in `argocd`, and no `get`,
     `list`, `watch` or `patch`. It cannot read Argo CD's own secrets or read back what it wrote. It can
     `get` AppProjects and the ConfigMap `argocd-ssh-known-hosts-cm`.
   - ValidatingAdmissionPolicies in the portal chart (`infra/platform/portal/templates/repo-credentials-policy.yaml`)
     limit what the portal can write. Secrets must have the repository shape: no ownerReferences,
     finalizers, immutable flag, extra labels or extra annotations, and a URL that starts with
     `https://`, `ssh://` or `git@`. DELETE applies only to `anchor-repo-<team>-<10 hex>` Secrets labelled
     `managed-by=anchor-secrets`. Index ConfigMap writes apply only to `anchor-repo-credentials-<team>`
     with the managed-by and team labels.
   - Admission sees Secret data as base64 text, and Kubernetes CEL has no decoder. The policy
     compares encoded prefixes: `type` is `git`, `project` starts with `byo-`, and the URL scheme
     is one of the three above. The exact `byo-<team>` project is the portal's check.
   - The policies are built from the release namespace. They sync before the Roles (waves -2 and -1).
     `scripts/lint-platform.sh` fails if a Role that writes Secrets or ConfigMaps renders without a
     matching policy.
   - An SSH host must already be in Argo CD's known hosts. Adding a host key is a platform-team change.
     `insecure` is never set.
   - Writes are create, then an unconditional replace. The portal does not read first.
   - Errors and logs never contain the URL.

## Alternatives considered
- **The action copies a credential from the team namespace into `argocd`.** Rejected: the value passes
  through the scaffolder process and exists in two places.
- **Secrets Manager with an ExternalSecret in cloud mode.** Rejected for now: it adds IAM, RBAC and
  moving parts for a Secret that Argo CD reads in the cluster anyway.
- **The portal reads `argocd` Secrets to check that a credential exists.** Rejected: `get` on Secrets in
  `argocd` would expose `argocd-secret` and the cluster credentials. The index ConfigMap answers the
  same question.

## Consequences
- The index ConfigMap can drift. If someone deletes the Secret by hand, the action may still report that
  it exists.
- Nothing deletes repo credentials automatically. The platform-only delete endpoint exists. Team
  offboarding (week 12) must call it for each of the team's credentials.
- The per-team cap is checked before the write and is not atomic. Concurrent requests can overshoot
  the cap by a few.
- SSH to a self-hosted git server needs a platform PR that adds the host key.
- The portal cannot check that a credential works. Argo CD's repository connection status is the check.
- Limits are listed in [security](../byo/security.md#known-limits).
