# infra/bootstrap

How `make up` turns an empty kind cluster into the Anchorlane platform.

```
scripts/bootstrap.sh
  ├─ local CA          ~/.local/share/anchor/ca/ca.{crt,key}  (outside the repo, survives re-creation)
  ├─ secrets           cert-manager/anchor-local-ca, monitoring/grafana-admin, keycloak/anchor-realm-secrets,
  │                    kyverno/ghcr-pull
  ├─ CoreDNS rewrite   *.anchor.localtest.me -> traefik.traefik.svc (pods use browser URLs)
  ├─ Argo CD           helm upgrade --install, values in argocd-values.yaml
  └─ Application "platform" -> platform-apps/ (Helm app-of-apps)
        wave -1  prometheus-operator-crds
        wave  0  traefik, cert-manager, cloudnative-pg, keycloak-operator
        wave  1  cluster-issuer (infra/platform/cert-manager), trust-manager, metrics-server,
                 kyverno, argo-rollouts
        wave  2  ca-bundle (infra/platform/trust), kyverno-policies (infra/platform/kyverno),
                 rollout-analysis (infra/platform/rollouts), keycloak (infra/platform/keycloak),
                 kube-prometheus-stack
        wave  3  loki, alloy
        wave  4  portal (infra/platform/portal)
        wave  5  services AppProject + ApplicationSet (ADR 0007)
```

Waves wait for the previous wave to be **Healthy**: `argocd-values.yaml` adds the health check
for `Application` resources that Argo CD leaves out by default.

## Settings
| Variable | Default | Purpose |
|---|---|---|
| `ANCHOR_DOMAIN` | `anchor.localtest.me` | Base domain (ADR 0002) |
| `ANCHOR_REPO_URL` | `origin` remote as https | Repo Argo CD pulls from |
| `ANCHOR_REVISION` | `main` | Branch/tag Argo CD tracks. Test a branch: `ANCHOR_REVISION=my-branch make bootstrap` (push it first). For a branch with a slash, such as `fix/x`, give its full commit ID instead, or the portal can't load the templates |
| `ANCHOR_WAIT` | `1200` | Seconds to wait for Synced/Healthy (0 = don't wait) |
| `ANCHOR_GITHUB_APP_CREDENTIALS` | found automatically | GitHub App credentials file (see below) |
| `ANCHOR_GITHUB_ORG` | `anchor-lane` | Org that catalog discovery reads (ADR 0005) |
| `ANCHOR_GHCR_PULL_TOKEN_FILE` | `~/.local/share/anchor/ghcr-pull-token` | GHCR pull token (see below, ADR 0011) |

## GitHub App (catalog discovery)
Optional: without it the portal runs with discovery off. Once per org (ADR 0005):
```bash
cd portal && yarn backstage-cli create-github-app <org>   # pick read+write, then install it (see below)
mkdir -p ~/.local/share/anchor && chmod 600 github-app-*-credentials.yaml && mv github-app-*-credentials.yaml ~/.local/share/anchor/
cd .. && make bootstrap
```
Install the App on **Only select repositories**, and never on the platform repo (`anchorlane`). The App
can write code and workflows, and production trusts images signed by that repo's workflows
(ADR 0023). GitHub gives the App access to each repo it creates. The same goes for the CI App
(`ANCHOR_APP_CLIENT_ID`): it needs the GitOps repo only.

The portal still reads its templates from the platform repo, because that repo is public
(`publicAccess` in `portal/app-config.github.yaml`).

Bootstrap looks in `~/.local/share/anchor/` and `portal/` (gitignored), stores the file in the
`portal/github-app` Secret without printing it, and restarts the portal when it changes. The
portal then loads `app-config.github.yaml` and discovers every repo in the org that has a
root `catalog-info.yaml`, every 15 minutes.

## GHCR pull token (private service images)
GHCR creates every new package private. So that the cluster can pull them, and Kyverno can read
their signatures, store a classic personal access token with only `read:packages` (ADR 0011):
```bash
mkdir -p ~/.local/share/anchor && (umask 077 && cat > ~/.local/share/anchor/ghcr-pull-token)   # paste, Ctrl-D
make bootstrap
```
Bootstrap turns it into the `kubernetes.io/dockerconfigjson` Secret `kyverno/ghcr-pull` without
printing it (re-run after rotating the token). Kyverno copies it into every `*-dev` and `*-prod`
namespace and keeps the copies in sync; service charts use it as `imagePullSecrets`. Without the
file bootstrap creates the Secret with no credentials, and service images must be public.

## Supply chain and canaries
- `kyverno-policies`: Pods in `*-prod` namespaces with images from `ghcr.io/anchor-lane/*`
  must be Cosign-signed by `reusable-service-ci.yml@ci-v*` (keyless); `*-dev` only reports
  (`kubectl get policyreports -A`). Kyverno 1.20 runs only the `policies.kyverno.io` kinds, so the
  policies are `ImageValidatingPolicy` / `GeneratingPolicy`, not `ClusterPolicy`.
- `rollout-analysis`: the `ClusterAnalysisTemplate` `anchor-http-health` (5xx ratio < 5 %, p95 < 1 s,
  no traffic passes) used by the canary step of every service `Rollout` (ADR 0012).

## Cloud mode on AWS ([ADR 0014](../../docs/adr/0014-cloud-mode-eks.md))
The same platform on EKS. `infra/terraform` creates the VPC, cluster and IAM; `scripts/cloud.sh`
then runs this bootstrap with `ANCHOR_CLOUD=aws`.

```bash
aws login                 # credentials for the target account (region: aws configure get region)
make cloud-plan           # terraform plan; creates the state bucket anchor-tfstate-<account>-<region> once
make cloud-up             # apply (~15 min), portal image to ECR, bootstrap (~10 min); costs ~$0.35-0.50/h
make cloud-status         # nodes, Argo CD apps, URLs (https://<app>.<ip-with-dashes>.sslip.io)
make cloud-down           # delete the platform (NLB, EBS volumes), then terraform destroy
```

Differences from kind:
- Hosts are `<app>.<a-b-c-d>.sslip.io`, the first ingress Elastic IP. TLS comes from a separate
  cloud CA (`~/.local/share/anchor/cloud-ca/ca.crt`) that is valid for `*.sslip.io` only.
- Secrets live in Secrets Manager as `anchor/<namespace>/<name>`; External Secrets creates the
  Kubernetes Secrets. The GitHub App credentials and GHCR token are read from the same files.
- Scaffolded services (gitops) are not deployed: their hosts use the local domain.
- The Kubernetes API endpoint and the ingress (NLB source ranges, so the admin consoles too) only
  accept this machine's address. `ANCHOR_API_CIDRS` sets other IPv4 CIDRs, comma-separated; `0.0.0.0/0`
  is refused. If your address changes, run `make cloud-up` again to update both.
- If the address lookup fails, the scripts stop; they never fall back to an open range.
- The cloud CA excludes all IP addresses and is valid for server certificates only. A CA made before
  these constraints is refused: move `~/.local/share/anchor/cloud-ca` aside and run again.
- `make cloud-down` stops when the platform cannot be cleaned up first (the NLB and volumes would be
  left behind). `ANCHOR_FORCE_DESTROY=1` overrides that.

## Changing a component
1. Edit its Application in `platform-apps/templates/` (versions live in `platform-apps/values.yaml`).
2. `make lint` renders every chart with the exact values Argo CD will use and validates it.
3. Push; Argo CD picks it up within a minute (`timeout.reconciliation: 60s`).

Argo CD itself is not self-managed yet: re-run `make bootstrap` after changing `argocd-values.yaml`.
