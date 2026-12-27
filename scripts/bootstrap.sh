#!/usr/bin/env bash
# Bootstraps the Anchorlane platform on an existing cluster. Called by `make bootstrap` / `make up`.
# Idempotent: safe to run again at any time.
#
#   1. Local CA (kept outside the repo so browsers trust it across cluster re-creations)
#   2. Namespaces + generated secrets (never committed)
#   3. CoreDNS rewrite: *.ANCHOR_DOMAIN -> Traefik, so pods use the same URLs as browsers
#   4. Argo CD (the only component installed with Helm directly)
#   5. Root Application -> infra/bootstrap/platform-apps (everything else, by sync wave)
#   6. Wait for all apps to be Synced/Healthy, then print URLs
#
# Environment:
#   ANCHOR_PROFILE    full or lite (ADR 0021; `make bootstrap PROFILE=lite`)  default: full
#                    Not remembered: a run without it returns the cluster to full.
#   ANCHOR_DOMAIN     base domain (ADR 0002)             default anchor.localtest.me
#   ANCHOR_REPO_URL   git repo Argo CD pulls from         default: origin remote, as https
#   ANCHOR_REVISION   branch/tag/SHA Argo CD tracks       default: main
#   ANCHOR_WAIT       seconds to wait for healthy apps    default: 1200 (0 = don't wait)
#   ANCHOR_GITHUB_ORG org the GitHub App discovers       default: anchor-lane (ADR 0005)
#   ANCHOR_GHCR_PULL_TOKEN_FILE  GHCR token (read:packages) default: ~/.local/share/anchor/ghcr-pull-token (ADR 0011)
#
# Cloud mode (ADR 0014; scripts/cloud.sh sets these from the Terraform outputs):
#   ANCHOR_CLOUD            aws = secrets go to Secrets Manager and External Secrets creates the
#                          Kubernetes Secrets; unset = kind (secrets created with kubectl)
#   ANCHOR_AWS_REGION       region of the Secrets Manager entries
#   ANCHOR_SECRETS_PREFIX   entry names <prefix>/<namespace>/<name>     default: anchor
#   ANCHOR_PLATFORM_VALUES  YAML file merged into the root Application's Helm values
#   ANCHOR_CA_DIR           CA directory; cloud mode defaults to ~/.local/share/anchor/cloud-ca, a
#                          separate CA limited to *.sslip.io (ANCHOR_CA_PERMITTED_DNS)
set -euo pipefail

CONTEXT=${1:-kind-anchorlane}
ROOT=$(cd "$(dirname "$0")/.." && pwd)

ARGOCD_CHART_VERSION=10.20.12

# Checked before anything touches the cluster.
ANCHOR_PROFILE=${ANCHOR_PROFILE:-full}
platform_profile=() argocd_profile=()
case $ANCHOR_PROFILE in
  full) ;;
  lite)
    platform_profile=(--profile "$ROOT/infra/bootstrap/profiles/lite.yaml")
    argocd_profile=(-f "$ROOT/infra/bootstrap/profiles/lite-argocd.yaml")
    ;;
  *) echo "unknown profile '$ANCHOR_PROFILE': use full (the default) or lite" >&2; exit 1 ;;
esac
ANCHOR_DOMAIN=${ANCHOR_DOMAIN:-anchor.localtest.me}
ANCHOR_REVISION=${ANCHOR_REVISION:-main}
ANCHOR_WAIT=${ANCHOR_WAIT:-1200}
ANCHOR_GITHUB_ORG=${ANCHOR_GITHUB_ORG:-anchor-lane}
if [[ -z ${ANCHOR_REPO_URL:-} ]]; then
  ANCHOR_REPO_URL=$(git -C "$ROOT" remote get-url origin 2>/dev/null \
    | sed -E 's#^git@github\.com:#https://github.com/#')
  ANCHOR_REPO_URL=${ANCHOR_REPO_URL:-https://github.com/anchor-lane/anchorlane.git}
fi
ANCHOR_CLOUD=${ANCHOR_CLOUD:-}
if [[ $ANCHOR_CLOUD == aws ]]; then
  : "${ANCHOR_AWS_REGION:?ANCHOR_AWS_REGION is required in cloud mode}"
  ANCHOR_SECRETS_PREFIX=${ANCHOR_SECRETS_PREFIX:-anchor}
  # A separate CA for the internet-facing cloud platform, name-constrained to sslip.io, so the
  # local CA (trusted by this machine for every name) never leaves it.
  CA_DIR=${ANCHOR_CA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/anchor/cloud-ca}
  ANCHOR_CA_PERMITTED_DNS=${ANCHOR_CA_PERMITTED_DNS:-sslip.io}
  # shellcheck source=lib/aws-secrets.sh
  source "$ROOT/scripts/lib/aws-secrets.sh"
elif [[ -n $ANCHOR_CLOUD ]]; then
  echo "ANCHOR_CLOUD must be aws or empty" >&2; exit 1
else
  CA_DIR=${ANCHOR_CA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/anchor/ca}
  ANCHOR_CA_PERMITTED_DNS=${ANCHOR_CA_PERMITTED_DNS:-}
fi

k() { kubectl --context "$CONTEXT" "$@"; }
log() { printf '\n==> %s\n' "$*"; }
rand() { openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | head -c 24; }

ensure_ns() { k create namespace "$1" --dry-run=client -o yaml | k apply -f - >/dev/null; }

# ensure_secret <namespace> <name> <kubectl create secret args...> : create only if absent
ensure_secret() {
  local ns=$1 name=$2; shift 2
  if k -n "$ns" get secret "$name" >/dev/null 2>&1; then
    echo "  secret $ns/$name exists"
  else
    k -n "$ns" create secret "$@" >/dev/null
    echo "  secret $ns/$name created"
  fi
}

# secret_value <namespace> <secret> <key> : decoded value, empty if absent
secret_value() {
  # jsonpath yields "" for a missing key (go-template would print its error to stdout instead)
  local v
  v=$(k -n "$1" get secret "$2" -o jsonpath="{.data.$3}" 2>/dev/null || true)
  if [[ -n $v ]]; then base64 -d <<<"$v"; fi
}

# ensure_keys <namespace> <secret> <key>... : add a random value for every missing key,
# keep existing values (so re-runs never rotate credentials behind running apps)
ensure_keys() {
  local ns=$1 name=$2 key; shift 2
  k -n "$ns" get secret "$name" >/dev/null 2>&1 || k -n "$ns" create secret generic "$name" >/dev/null
  for key in "$@"; do
    if [[ -z $(secret_value "$ns" "$name" "$key") ]]; then
      k -n "$ns" patch secret "$name" --type merge -p "{\"stringData\":{\"$key\":\"$(rand)\"}}" >/dev/null
      echo "  secret $ns/$name: generated $key"
    fi
  done
}

# copy_secret <ns> <name> <key>=<value>... [-- <label>...] : (re)apply a secret with these values
copy_secret() {
  local ns=$1 name=$2 args=() labels=(); shift 2
  while (( $# )); do
    if [[ $1 == -- ]]; then shift; labels=("$@"); break; fi
    args+=(--from-literal="$1"); shift
  done
  k -n "$ns" create secret generic "$name" "${args[@]}" --dry-run=client -o yaml \
    | { if (( ${#labels[@]} )); then k label --local -f - "${labels[@]}" -o yaml; else cat; fi; } \
    | k apply -f - >/dev/null
  echo "  secret $ns/$name applied"
}

log "Profile: $ANCHOR_PROFILE"
if [[ $ANCHOR_PROFILE == lite ]]; then
  echo "  no Loki or Alloy; sample services listed in infra/bootstrap/profiles/lite.yaml are not deployed."
fi
log "Cluster: $CONTEXT  domain: $ANCHOR_DOMAIN  repo: $ANCHOR_REPO_URL@$ANCHOR_REVISION${ANCHOR_CLOUD:+  cloud: $ANCHOR_CLOUD}"
k get nodes >/dev/null
if [[ $ANCHOR_PROFILE == lite && ${ANCHOR_CONFIRM_LITE:-} != yes ]] \
    && [[ -n $(k get crd applications.argoproj.io --ignore-not-found -o name) ]]; then
  # What this cluster runs that lite leaves out: Loki, and the excluded services in any environment.
  skipped=$(sed -n '/^services:/,/^[a-z]/s/^    - //p' "$ROOT/infra/bootstrap/profiles/lite.yaml" | paste -sd'|')
  apps=$(k -n argocd get applications.argoproj.io -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}')
  doomed=$(grep -xE "loki|(${skipped:?no services.exclude in lite.yaml})-[a-z0-9]+" <<<"$apps" | paste -sd' ' || true)
  if [[ -n $doomed ]]; then
    echo "error: this cluster runs the full profile. Lite would DELETE: $doomed" >&2
    echo "  with their databases and all stored logs. To do that, run again with ANCHOR_CONFIRM_LITE=yes." >&2
    exit 1
  fi
fi

log "Local CA ($CA_DIR)"
if [[ ! -s $CA_DIR/ca.crt || ! -s $CA_DIR/ca.key ]]; then
  mkdir -p "$CA_DIR" && chmod 700 "$CA_DIR"
  ca_args=(-subj "/O=Anchorlane/CN=Anchorlane Local CA")
  if [[ -n $ANCHOR_CA_PERMITTED_DNS ]]; then
    # Only this domain (no IP addresses at all: IPv4 and IPv6 excluded), server certificates only.
    ca_args=(-subj "/O=Anchorlane/CN=Anchorlane Cloud CA ($ANCHOR_CA_PERMITTED_DNS)"
             -addext "nameConstraints=critical,permitted;DNS:.$ANCHOR_CA_PERMITTED_DNS,excluded;IP:0.0.0.0/0.0.0.0,excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0"
             -addext "extendedKeyUsage=serverAuth")
  fi
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -sha256 \
    -days 3650 "${ca_args[@]}" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout "$CA_DIR/ca.key" -out "$CA_DIR/ca.crt" 2>/dev/null
  chmod 600 "$CA_DIR/ca.key"
  echo "  created new CA: $CA_DIR/ca.crt"
else
  if [[ -n $ANCHOR_CA_PERMITTED_DNS ]]; then
    ca_ext=$(openssl x509 -noout -ext nameConstraints -in "$CA_DIR/ca.crt" 2>/dev/null || true)
    if ! { grep -q "DNS:.$ANCHOR_CA_PERMITTED_DNS" <<<"$ca_ext" && grep -q "0.0.0.0/0.0.0.0" <<<"$ca_ext"; }; then
      echo "error: $CA_DIR/ca.crt lacks the cloud name constraints (made before they existed)." >&2
      echo "  Move $CA_DIR aside and run again; the new CA then has to be trusted again." >&2
      exit 1
    fi
  fi
  echo "  reusing $CA_DIR/ca.crt"
fi

log "Namespaces and secrets"
# kyverno is created here, before Argo CD installs Kyverno, because it holds ghcr-pull (below).
for ns in argocd cert-manager monitoring keycloak portal kyverno anchor-builds; do ensure_ns "$ns"; done
if [[ $ANCHOR_CLOUD == aws ]]; then
  # Cloud mode: values go to Secrets Manager; infra/platform/aws maps them to the same Secrets
  # (including the copies below: argocd-oidc, grafana-oidc, portal-secrets' Keycloak keys).
  tmp=$(mktemp -d) && chmod 700 "$tmp"
  python3 -I - "$CA_DIR" "$tmp/ca.json" <<'PY'
import json, sys
d, out = sys.argv[1], sys.argv[2]
json.dump({"tls.crt": open(f"{d}/ca.crt").read(), "tls.key": open(f"{d}/ca.key").read()}, open(out, "w"))
PY
  sm_merge_file cert-manager anchor-local-ca "$tmp/ca.json"
  echo '{"admin-user":"admin"}' > "$tmp/grafana.json"
  sm_merge_file monitoring grafana-admin "$tmp/grafana.json"
  sm_ensure_keys monitoring grafana-admin admin-password
  sm_ensure_keys keycloak anchor-realm-secrets demo-user-password orders-dev-password acme-dev-password \
    portal-client-secret argocd-client-secret grafana-client-secret scaffolder-client-secret
  sm_ensure_keys portal portal-secrets auth-session-secret
  rm -rf "$tmp"
else
# The CA secret is re-applied every run so a rotated CA on disk reaches the cluster.
k -n cert-manager create secret tls anchor-local-ca \
  --cert="$CA_DIR/ca.crt" --key="$CA_DIR/ca.key" --dry-run=client -o yaml | k apply -f - >/dev/null
echo "  secret cert-manager/anchor-local-ca applied"
ensure_secret monitoring grafana-admin generic grafana-admin \
  --from-literal=admin-user=admin --from-literal=admin-password="$(rand)"
# Keycloak realm secrets: the three example users + one client secret per OIDC client (realm import placeholders)
ensure_keys keycloak anchor-realm-secrets demo-user-password orders-dev-password acme-dev-password \
  portal-client-secret argocd-client-secret grafana-client-secret scaffolder-client-secret
# ...copied into each consuming app's namespace
ensure_keys portal portal-secrets auth-session-secret
k -n portal patch secret portal-secrets --type merge -p "{\"stringData\":{\"keycloak-client-secret\":\"$(secret_value keycloak anchor-realm-secrets portal-client-secret)\"}}" >/dev/null
echo "  secret portal/portal-secrets: keycloak-client-secret synced"
# anchor-scaffolder service account for anchor:keycloak:create-client (ADR 0008)
k -n portal patch secret portal-secrets --type merge --patch-file /dev/stdin >/dev/null <<JSON
{"stringData":{"keycloak-scaffolder-client-secret":"$(secret_value keycloak anchor-realm-secrets scaffolder-client-secret)"}}
JSON
echo "  secret portal/portal-secrets: keycloak-scaffolder-client-secret synced"
copy_secret argocd argocd-oidc "clientSecret=$(secret_value keycloak anchor-realm-secrets argocd-client-secret)" \
  -- app.kubernetes.io/part-of=argocd
# Builds of Bring Your Own apps (ADR 0030): the token of the scan server and the key that signs images.
# A new key would make every image signed so far invalid, so an existing one is never replaced.
ensure_keys anchor-builds build-keys trivy-token cosign-password
if [[ -z $(secret_value anchor-builds build-keys 'cosign\.key') ]]; then
  command -v cosign >/dev/null || { echo "error: cosign is missing. Run: make tools" >&2; exit 1; }
  key_dir=$(mktemp -d); chmod 700 "$key_dir"
  trap 'rm -rf "$key_dir"' EXIT
  (cd "$key_dir" && COSIGN_PASSWORD=$(secret_value anchor-builds build-keys cosign-password) cosign generate-key-pair >/dev/null 2>&1)
  k -n anchor-builds create secret generic build-keys --dry-run=client -o json \
      --from-file="$key_dir/cosign.key" --from-file="$key_dir/cosign.pub" \
    | python3 -I -c 'import json, sys; print(json.dumps({"data": json.load(sys.stdin)["data"]}))' \
    | k -n anchor-builds patch secret build-keys --type merge --patch-file /dev/stdin >/dev/null
  rm -rf "$key_dir"
  trap - EXIT
  echo "  secret anchor-builds/build-keys: generated the signing key"
fi
copy_secret monitoring grafana-oidc \
  "GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET=$(secret_value keycloak anchor-realm-secrets grafana-client-secret)"
fi

# GitHub App credentials (ADR 0005), written by `yarn backstage-cli create-github-app <org>`.
# Optional: without them the portal runs with GitHub discovery off. The file is never printed.
gh_creds=${ANCHOR_GITHUB_APP_CREDENTIALS:-}
if [[ -z $gh_creds ]]; then
  shopt -s nullglob
  found=("$CA_DIR"/../github-app-*-credentials.yaml "$ROOT"/portal/github-app-*-credentials.yaml)
  shopt -u nullglob
  if (( ${#found[@]} > 1 )); then
    echo "  more than one GitHub App credentials file; set ANCHOR_GITHUB_APP_CREDENTIALS to pick one:" >&2
    printf '    %s\n' "${found[@]}" >&2
    exit 1
  fi
  gh_creds=${found[0]:-}
fi
if [[ -n $gh_creds && $ANCHOR_CLOUD == aws ]]; then
  tmp=$(mktemp -d) && chmod 700 "$tmp"
  python3 -I - "$gh_creds" "$ANCHOR_GITHUB_ORG" "$tmp/gh.json" <<'PY'
import json, sys
path, org, out = sys.argv[1:]
json.dump({"credentials.yaml": open(path).read(), "org": org}, open(out, "w"))
PY
  gh_result=$(sm_merge_file portal github-app "$tmp/gh.json"); rm -rf "$tmp"; echo "$gh_result"
  if [[ $gh_result == *": changed" ]] && k -n portal get deployment anchor-portal >/dev/null 2>&1; then
    es_sync portal github-app || echo "  external secret portal/github-app did not refresh within 60 s" >&2
    k -n portal rollout restart deployment anchor-portal >/dev/null
    echo "  deployment portal/anchor-portal restarted to load the GitHub App"
  fi
elif [[ -n $gh_creds ]]; then
  # The CLI names the file after the App, not the org, so the org is a setting.
  gh_org=$ANCHOR_GITHUB_ORG
  before=$({ k -n portal get secret github-app -o jsonpath='{.data}' 2>/dev/null || true; } | sha256sum)
  k -n portal create secret generic github-app \
    --from-file=credentials.yaml="$gh_creds" --from-literal=org="$gh_org" \
    --dry-run=client -o yaml | k apply -f - >/dev/null
  echo "  secret portal/github-app applied (org $gh_org)"
  # The portal reads it only at start-up, so restart it when the credentials changed.
  if [[ $before != $(k -n portal get secret github-app -o jsonpath='{.data}' | sha256sum) ]] \
    && k -n portal get deployment anchor-portal >/dev/null 2>&1; then
    k -n portal rollout restart deployment anchor-portal >/dev/null
    echo "  deployment portal/anchor-portal restarted to load the GitHub App"
  fi
else
  echo "  no GitHub App credentials found: catalog discovery stays off (see infra/bootstrap/README.md)"
fi

# GHCR pull credentials (ADR 0011): a classic PAT with only read:packages, mode 600, outside
# the repo. It becomes kyverno/ghcr-pull, which Kyverno copies into every *-dev / *-prod
# namespace and uses to read signatures. The token never reaches argv or output: Python reads
# the file and writes the Secret manifest straight to kubectl's stdin.
# The Secret must exist even without a token (Kyverno's generate and verify policies read it),
# so it is then created once with no credentials; anonymous pulls work for public images.
ghcr_token_file=${ANCHOR_GHCR_PULL_TOKEN_FILE:-${XDG_DATA_HOME:-$HOME/.local/share}/anchor/ghcr-pull-token}
ghcr_apply() { k apply --server-side --field-manager=anchor-bootstrap --force-conflicts -f - >/dev/null; }
if [[ $ANCHOR_CLOUD == aws ]]; then
  # Same Secret through Secrets Manager: {".dockerconfigjson": ...}; no token = anonymous pulls.
  if [[ -f $ghcr_token_file ]] || ! sm_has_value kyverno ghcr-pull; then
    tmp=$(mktemp -d) && chmod 700 "$tmp"
    python3 -I - "$ghcr_token_file" "$ANCHOR_GITHUB_ORG" "$tmp/ghcr.json" <<'PY'
import base64, json, os, sys
path, user, out = sys.argv[1:]
config = {"auths": {}}
if os.path.isfile(path):
    token = open(path).read().strip()
    if not token or any(c.isspace() for c in token):
        sys.exit(f"  {path} must hold exactly one token (a classic PAT with read:packages)")
    auth = base64.b64encode(f"{user}:{token}".encode()).decode()
    config = {"auths": {"ghcr.io": {"username": user, "password": token, "auth": auth}}}
json.dump({".dockerconfigjson": json.dumps(config)}, open(out, "w"))
PY
    sm_merge_file kyverno ghcr-pull "$tmp/ghcr.json"; rm -rf "$tmp"
  else
    echo "  no GHCR pull token at $ghcr_token_file: keeping the existing ${ANCHOR_SECRETS_PREFIX}/kyverno/ghcr-pull"
  fi
elif [[ -f $ghcr_token_file ]]; then
  python3 -I - "$ghcr_token_file" "$ANCHOR_GITHUB_ORG" <<'PY' | ghcr_apply
import base64, json, sys
path, user = sys.argv[1], sys.argv[2]
with open(path) as f:
    token = f.read().strip()
if not token or any(c.isspace() for c in token):
    sys.exit(f"  {path} must hold exactly one token (a classic PAT with read:packages)")
b64 = lambda s: base64.b64encode(s.encode()).decode()
config = {"auths": {"ghcr.io": {"username": user, "password": token, "auth": b64(f"{user}:{token}")}}}
json.dump({"apiVersion": "v1", "kind": "Secret", "type": "kubernetes.io/dockerconfigjson",
           "metadata": {"name": "ghcr-pull", "namespace": "kyverno"},
           "data": {".dockerconfigjson": b64(json.dumps(config))}}, sys.stdout)
PY
  echo "  secret kyverno/ghcr-pull applied from $ghcr_token_file"
elif k -n kyverno get secret ghcr-pull >/dev/null 2>&1; then
  echo "  no GHCR pull token at $ghcr_token_file: keeping the existing kyverno/ghcr-pull (no token = service images must be public)"
else
  # data = base64('{"auths":{}}')
  printf '%s' '{"apiVersion":"v1","kind":"Secret","type":"kubernetes.io/dockerconfigjson","metadata":{"name":"ghcr-pull","namespace":"kyverno"},"data":{".dockerconfigjson":"eyJhdXRocyI6e319"}}' | ghcr_apply
  echo "  no GHCR pull token at $ghcr_token_file: service images must be public (see infra/bootstrap/README.md)"
fi

# Pods that call Keycloak over HTTPS trust the local CA through this ConfigMap.
for ns in argocd monitoring portal; do
  k -n "$ns" create configmap anchor-local-ca --from-file=ca.crt="$CA_DIR/ca.crt" \
    --dry-run=client -o yaml | k apply -f - >/dev/null
done
echo "  configmap anchor-local-ca applied to argocd, monitoring, portal"

log "CoreDNS: *.$ANCHOR_DOMAIN -> traefik.traefik.svc.cluster.local"
corefile=$(k -n kube-system get configmap coredns -o jsonpath='{.data.Corefile}')
domain_re=${ANCHOR_DOMAIN//./\\.}
# Anchored so only *.ANCHOR_DOMAIN matches (qnames may carry the trailing root dot).
ANCHOR_DNS_RULE="    rewrite name regex ^(.+\\.)?${domain_re}\\.?\$ traefik.traefik.svc.cluster.local answer auto # anchor-domain-rewrite"
export ANCHOR_DNS_RULE
# Drop any previous anchor rule, then insert the current one after the root server block.
# The rule goes through ENVIRON, not -v: awk would interpret the backslashes in -v values.
new_corefile=$(awk '/anchor-domain-rewrite/ {next} {print} /^\.:53 \{/ && !done {print ENVIRON["ANCHOR_DNS_RULE"]; done=1}' <<<"$corefile")
if [[ $new_corefile == "$corefile" ]]; then
  echo "  rewrite up to date"
else
  k -n kube-system create configmap coredns --from-literal=Corefile="$new_corefile" \
    --dry-run=client -o yaml | k replace -f - >/dev/null
  k -n kube-system rollout restart deployment coredns >/dev/null
  k -n kube-system rollout status deployment coredns --timeout=120s >/dev/null
  echo "  rewrite applied"
fi

log "Argo CD (chart $ARGOCD_CHART_VERSION)"
# Keycloak SSO for Argo CD. Generated per machine because rootCA is the local CA.
oidc_values=$(mktemp)
trap 'rm -f "$oidc_values"' EXIT
{
  echo "configs:"
  echo "  cm:"
  if [[ ${ANCHOR_CLOUD:-} == aws ]]; then echo '    admin.enabled: "false"'; fi
  echo "    oidc.config: |"
  echo "      name: Keycloak"
  echo "      issuer: https://keycloak.$ANCHOR_DOMAIN/realms/anchor"
  echo "      clientID: argocd"
  echo "      clientSecret: \$argocd-oidc:clientSecret"
  echo "      requestedScopes: [openid, profile, email]"
  echo "      rootCA: |"
  sed 's/^/        /' "$CA_DIR/ca.crt"
} > "$oidc_values"
# shellcheck source=lib/charts.sh
source "$ROOT/scripts/lib/charts.sh"
argocd_chart=$(fetch_chart https://argoproj.github.io/argo-helm argo-cd "$ARGOCD_CHART_VERSION")
helm --kube-context "$CONTEXT" upgrade --install argocd "$argocd_chart" \
  --namespace argocd -f "$ROOT/infra/bootstrap/argocd-values.yaml" "${argocd_profile[@]}" -f "$oidc_values" \
  --set global.domain="argocd.$ANCHOR_DOMAIN" \
  --wait --timeout 10m >/dev/null
echo "  argocd ready"

log "Root application -> infra/bootstrap/platform-apps"
# Generated values deep-merged with ANCHOR_PLATFORM_VALUES (one key each, even for install: or cloud:).
platform_values=$(python3 -I "$ROOT/scripts/lib/merge-values.py" "${platform_profile[@]}" "${ANCHOR_PLATFORM_VALUES:-}" \
  repoURL="$ANCHOR_REPO_URL" targetRevision="$ANCHOR_REVISION" domain="$ANCHOR_DOMAIN" install.anchorOrg="$ANCHOR_GITHUB_ORG")
k apply -f - >/dev/null <<EOF
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: platform
  namespace: argocd
  finalizers:
    - resources-finalizer.argocd.argoproj.io/foreground
spec:
  project: default
  destination:
    server: https://kubernetes.default.svc
    namespace: argocd
  source:
    repoURL: $ANCHOR_REPO_URL
    targetRevision: $ANCHOR_REVISION
    path: infra/bootstrap/platform-apps
    helm:
      valuesObject:
$(printf '%s\n' "$platform_values" | sed 's/^/        /')
  # Argo CD adds pre-delete finalizers at runtime to child Applications whose chart has PreDelete
  # hooks (kyverno). They are not in git; without this the root app is permanently OutOfSync.
  # RespectIgnoreDifferences keeps a sync from stripping them.
  ignoreDifferences:
    - group: argoproj.io
      kind: Application
      jqPathExpressions:
        - '.metadata.finalizers[]? | select(startswith("pre-delete-finalizer.argocd.argoproj.io"))'
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - RespectIgnoreDifferences=true
EOF
# Re-read the repo now: on a re-run the root app may still show the old revision as healthy.
k -n argocd annotate applications.argoproj.io platform argocd.argoproj.io/refresh=hard --overwrite >/dev/null
want_sha=$(git ls-remote "$ANCHOR_REPO_URL" "$ANCHOR_REVISION" "refs/heads/$ANCHOR_REVISION" 2>/dev/null | awk 'NR==1{print $1}')
[[ $ANCHOR_REVISION =~ ^[0-9a-f]{40}$ ]] && want_sha=$ANCHOR_REVISION
echo "  applied (${ANCHOR_REVISION} = ${want_sha:-unresolved})"

# "name sync health" per application. Synced/Healthy alone can be the state from before a change:
# it only counts once the root app is at the requested commit, Argo CD has compared the current
# spec of the app, and no sync is still running. Otherwise a later step can talk to a pod that is
# about to be replaced (the Grafana token below).
app_states() {
  python3 -I -c '
import json, sys
want = sys.argv[1]
empty = (None, [], {}, {"repoURL": ""})
for app in json.load(sys.stdin)["items"]:
    name, spec, status = app["metadata"]["name"], app["spec"], app.get("status", {})
    sync = status.get("sync", {})
    compared = sync.get("comparedTo", {})
    state, health = sync.get("status") or "Unknown", status.get("health", {}).get("status") or "Unknown"
    if name == "platform" and want and sync.get("revision") != want:
        state = "OldRevision"
    elif any(spec.get(f) != compared.get(f) and not (spec.get(f) in empty and compared.get(f) in empty) for f in ("source", "sources")):
        state = "NotComparedYet"
    elif app.get("operation") or status.get("operationState", {}).get("phase") == "Running":
        state = "Syncing"
    print(name, state, health)
' "$1"
}

if (( ANCHOR_WAIT > 0 )); then
  log "Waiting up to ${ANCHOR_WAIT}s for all applications to be Synced/Healthy"
  deadline=$(( SECONDS + ANCHOR_WAIT )); last=""
  while :; do
    status=$(k -n argocd get applications.argoproj.io -o json 2>/dev/null | app_states "$want_sha" || true)
    pending=$(awk 'NF && !($2=="Synced" && $3=="Healthy")' <<<"$status")
    count=$(grep -c . <<<"$status" || true)
    if [[ -z $pending && $count -gt 1 ]]; then echo "  all $count applications Synced/Healthy"; break; fi
    if [[ $pending != "$last" ]]; then
      echo "  [$(date +%T)] waiting on: $(awk '{printf "%s(%s/%s) ", $1, $2, $3}' <<<"$pending")"
      last=$pending
    fi
    if (( SECONDS > deadline )); then
      echo "  timed out; inspect with: kubectl --context $CONTEXT -n argocd get applications" >&2
      exit 1
    fi
    sleep 10
  done
fi

# Keycloak fine-grained admin permissions (FGAP v2) for anchor-scaffolder (ADR 0008): view and
# manage groups and map client roles, so anchor:keycloak:create-client can grant a service's
# roles to its team without the realm-wide manage-users role. The realm import cannot express
# FGAP v2, so this step uses the Admin API with the initial admin, idempotently.
if (( ANCHOR_WAIT > 0 )); then
  log "Keycloak admin permissions for anchor-scaffolder"
  kc_url="https://keycloak.$ANCHOR_DOMAIN"
  kc_admin_token=$(curl -fsS --retry 5 --retry-all-errors --cacert "$CA_DIR/ca.crt" -K - \
    "$kc_url/realms/master/protocol/openid-connect/token" <<<"data = \"grant_type=password&client_id=admin-cli&username=$(secret_value keycloak keycloak-initial-admin username)&password=$(secret_value keycloak keycloak-initial-admin password)\"" \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
  kc() { curl -fsS --cacert "$CA_DIR/ca.crt" -K - -H 'Content-Type: application/json' "$@" <<<"header = \"Authorization: Bearer $kc_admin_token\""; }
  kc_realm="$kc_url/admin/realms/anchor"
  jfield() { python3 -c "import json,sys; d=json.load(sys.stdin); print(next((x[\"$1\"] for x in (d if isinstance(d, list) else [d]) if x.get(\"clientId\", x.get(\"name\")) == \"$2\"), \"\"))"; }
  if [[ $(kc "$kc_realm" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("adminPermissionsEnabled", False))') != True ]]; then
    kc -X PUT "$kc_realm" -d '{"adminPermissionsEnabled":true}'
    echo "  admin permissions enabled on realm anchor"
  fi
  ap=$(kc "$kc_realm/clients?clientId=admin-permissions" | jfield id admin-permissions)
  sc=$(kc "$kc_realm/clients?clientId=anchor-scaffolder" | jfield id anchor-scaffolder)
  authz="$kc_realm/clients/$ap/authz/resource-server"
  if [[ -z $(kc "$authz/policy?name=anchor-scaffolder&exact=true" | jfield id anchor-scaffolder) ]]; then
    kc -X POST "$authz/policy/client" -o /dev/null \
      -d "{\"name\":\"anchor-scaffolder\",\"logic\":\"POSITIVE\",\"clients\":[\"$sc\"]}"
    echo "  policy anchor-scaffolder created"
  fi
  for perm in "anchor-scaffolder-groups Groups view,manage" "anchor-scaffolder-clients Clients map-roles"; do
    read -r pname ptype pscopes <<<"$perm"
    if [[ -z $(kc "$authz/permission?name=$pname&exact=true" | jfield id "$pname") ]]; then
      kc -X POST "$authz/permission/scope" -o /dev/null -d "$(python3 -c 'import json,sys; print(json.dumps({"name":sys.argv[1],"resourceType":sys.argv[2],"scopes":sys.argv[3].split(","),"policies":["anchor-scaffolder"]}))' "$pname" "$ptype" "$pscopes")"
      echo "  permission $pname ($ptype: $pscopes) created"
    fi
  done
  unset kc_admin_token
  echo "  anchor-scaffolder may manage groups and map client roles"
fi

# Grafana service account for anchor:grafana:create-dashboard (ADR 0008). Grafana has no
# declarative service accounts, so this step makes one through the API, idempotently: a token
# that still works is kept, otherwise a new one replaces it. Needs Grafana up (after the wait).
if (( ANCHOR_WAIT > 0 )); then
  log "Grafana service account anchor-scaffolder"
  g_url="https://grafana.$ANCHOR_DOMAIN"
  g_auth="$(secret_value monitoring grafana-admin admin-user):$(secret_value monitoring grafana-admin admin-password)"
  gcurl() { curl -fsS --retry 5 --retry-all-errors --cacert "$CA_DIR/ca.crt" -K - "$@" <<<"user = \"$g_auth\""; }
  token=$(secret_value portal portal-secrets grafana-scaffolder-token)
  if [[ -n $token ]] && curl -fsS -o /dev/null --cacert "$CA_DIR/ca.crt" -K - "$g_url/api/search?limit=1" \
      <<<"header = \"Authorization: Bearer $token\"" 2>/dev/null; then
    echo "  token in portal/portal-secrets still valid"
  else
    sa_id=$(gcurl "$g_url/api/serviceaccounts/search?query=anchor-scaffolder" \
      | python3 -c 'import json,sys; print(next((a["id"] for a in json.load(sys.stdin)["serviceAccounts"] if a["name"] == "anchor-scaffolder"), ""))')
    if [[ -z $sa_id ]]; then
      sa_id=$(gcurl -X POST -H 'Content-Type: application/json' "$g_url/api/serviceaccounts" \
        -d '{"name":"anchor-scaffolder","role":"Editor"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
      echo "  created service account (id $sa_id)"
    fi
    token=$(gcurl -X POST -H 'Content-Type: application/json' "$g_url/api/serviceaccounts/$sa_id/tokens" \
      -d "{\"name\":\"portal-$(date +%Y%m%d%H%M%S)\"}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["key"])')
    if [[ $ANCHOR_CLOUD == aws ]]; then
      tmp=$(mktemp -d) && chmod 700 "$tmp"
      python3 -I -c 'import json,sys; json.dump({"grafana-scaffolder-token": sys.stdin.read().strip()}, open(sys.argv[1], "w"))' \
        "$tmp/token.json" <<<"$token"
      sm_merge_file portal portal-secrets "$tmp/token.json"; rm -rf "$tmp"
      es_sync portal portal-secrets || echo "  external secret portal/portal-secrets did not refresh within 60 s" >&2
    else
      k -n portal patch secret portal-secrets --type merge --patch-file /dev/stdin >/dev/null <<JSON
{"stringData":{"grafana-scaffolder-token":"$token"}}
JSON
    fi
    unset token
    echo "  new token stored in portal/portal-secrets"
    if k -n portal get deployment anchor-portal >/dev/null 2>&1; then
      k -n portal rollout restart deployment anchor-portal >/dev/null
      echo "  deployment portal/anchor-portal restarted to load it"
    fi
  fi
fi

if [[ ${ANCHOR_CLOUD:-} == aws ]]; then
  argocd_login="Keycloak (group platform = admin); the local admin account is disabled"
  argocd_pw_hint=""
else
  argocd_login="Keycloak (group platform = admin), or user: admin"
  argocd_pw_hint="
            password: kubectl --context $CONTEXT -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d"
fi

cat <<EOF

Anchorlane platform is up (profile: $ANCHOR_PROFILE).

  Argo CD   https://argocd.$ANCHOR_DOMAIN    $argocd_login$argocd_pw_hint
  Portal    https://portal.$ANCHOR_DOMAIN    sign in with Keycloak (realm "anchor", user demo)
  Grafana   https://grafana.$ANCHOR_DOMAIN   Keycloak, or user: admin
            password: kubectl --context $CONTEXT -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d
  Keycloak  https://keycloak.$ANCHOR_DOMAIN  (admin console)
            user/password: kubectl --context $CONTEXT -n keycloak get secret keycloak-initial-admin -o jsonpath='{.data.username}' | base64 -d  (and .data.password)
            realm "anchor", user demo: kubectl --context $CONTEXT -n keycloak get secret anchor-realm-secrets -o jsonpath='{.data.demo-user-password}' | base64 -d
            team-orders developer, user orders-dev: the same command with .data.orders-dev-password

  Trust the local CA once so browsers accept the certificates: $CA_DIR/ca.crt
  (Fedora: sudo trust anchor --store $CA_DIR/ca.crt ; Firefox: Settings > Certificates > Import)
EOF
