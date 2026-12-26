# 0017. Secrets for brought-in apps: a separate endpoint and no scaffolder secret fields

- **Status:** Accepted
- **Date:** 2026-12-21

## Context
Brought-in apps need credentials: git tokens, SSH keys, registry and npm tokens, `DATABASE_URL`,
and secret keys from a `.env` file. [ADR 0008](0008-scaffolder-actions-credentials.md) keeps Anchorlane's
own credentials in config. Team credentials are entered by users, so they need an intake path.
Scaffolder task secrets are stored in the Backstage task database with the task. The advisory
[CVE-2026-106499](https://access.redhat.com/security/cve/CVE-2026-106499) covers secret-derived values
exposed in task logs, and earlier advisories covered dry-run responses and log redaction
([security](../byo/security.md)).

## Decision
1. **A portal backend plugin** (`portal/plugins/anchor-secrets-backend`) takes the values on
   `POST /api/anchor-secrets/:team/:name?env=dev|prod`. The caller must be in the team's catalog group
   (`group:default/<team>`) or in the platform group. The values go straight to a K8s Secret
   (local, namespace `byo-<team>-<env>`) or to one AWS Secrets Manager entry with the id
   `<prefix>/byo-<team>-<env>/<name>` (cloud, synced by an ExternalSecret). The AWS store only writes
   to secrets that carry the tag `app.kubernetes.io/managed-by=anchor-secrets`. Nothing is logged. No values are returned. The response is the reference, the
   key names and the namespace. The body is parsed by hand, and a canary test checks that values
   never reach logs, errors or responses.
2. **The scaffolder task carries reference names only.** The template receives a reference name
   such as `users`, never a value.
3. **Values are never read back.** `GET .../status` returns only whether a value exists and when it
   was set. Rotation means entering the value again. Local mode refuses to overwrite a Secret that
   another tool owns (no `app.kubernetes.io/managed-by: anchor-secrets` label). The portal has a
   namespaced Role for Secrets in each team namespace, and no ClusterRole.
4. **`.env` files are parsed in the browser.** The browser suggests which keys are secret, and the
   user confirms. Plain keys go to `values.yaml`. Secret keys go to the endpoint. The file is not stored.
5. **Secret keys are refused for `VITE_*` names,** because those values are public in the bundle.
6. **Expiry dates** are stored with each token. The portal warns before they pass.
7. **`DescribeSecret` is open on the name, `PutSecretValue` is tag-gated.** The AWS store describes the
   secret before it writes. `DescribeSecret` on `<prefix>/byo-*/*` has no tag condition. A name that
   does not exist then returns "not found", not "access denied". The store can therefore tell create
   from update without reading any value. `PutSecretValue` keeps the `managed-by` tag condition, so the
   store cannot overwrite a secret that another tool owns. The change is recorded here because it
   relaxes one permission on purpose.

## Alternatives considered
- **Scaffolder secret fields.** The built-in way to take a secret in a template. Rejected: the value
  is stored with the task, and the advisories above show it can leak through logs and events.
- **Sealed Secrets.** Encrypts secrets for git. Rejected: values would still have to be typed
  somewhere first, and the sealed form would be committed to team GitOps repos.
- **OpenBao (Vault fork).** A full secrets manager. Rejected for now: it is another stateful service
  to run and operate. Secrets Manager covers cloud mode, and a K8s Secret covers local mode.

## Consequences
- The portal needs a route that takes secret values. It is the only place that does. It needs tests
  that show values never reach logs or outputs.
- Local mode stores secrets as plain K8s Secrets. Access to the cluster therefore controls them.
- RBAC cannot filter Secrets by label. The portal can still `get` any Secret in byo namespaces, and
  it mounts an API token. A ValidatingAdmissionPolicy limits the portal's writes only. This read gap
  is accepted and listed in [security](../byo/security.md#known-limits).
- The CEL policies (the Secret VAP and the host policy) were tested on a kind cluster on 2026-12-22, and the IAM policy with the AWS IAM policy simulator. `TagResource` checks the resource's existing `managed-by` tag with `StringEqualsIfExists`; an untagged secret that someone else created under `byo-*` can still be claimed (accepted, see [security](../byo/security.md#known-limits)).
- Cloud mode depends on the External Secrets Operator and Secrets Manager permissions.
- A user who loses a value must enter it again. Anchorlane cannot show it.
