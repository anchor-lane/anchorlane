#!/usr/bin/env bash
# Installs the CLIs Anchorlane needs as official release binaries into $BIN_DIR (no sudo).
# Every download is verified against the project's published SHA-256 checksums.
#
#   scripts/install-tools.sh                # install missing tools
#   scripts/install-tools.sh kind helm      # only these
#   FORCE=1 scripts/install-tools.sh        # reinstall even if present
#
# Bump versions here; `make doctor` checks they are on PATH.
set -euo pipefail

KIND_VERSION=v0.33.0
KUBECTL_VERSION=v1.38.0
HELM_VERSION=v4.3.3
TERRAFORM_VERSION=1.17.3
TRIVY_VERSION=0.77.0
COSIGN_VERSION=v3.1.6
SYFT_VERSION=1.58.0
KUBECONFORM_VERSION=v0.8.0
ACTIONLINT_VERSION=1.7.12
ARGOCD_VERSION=v3.6.7

BIN_DIR=${BIN_DIR:-$HOME/.local/bin}
ALL_TOOLS=(kind kubectl helm terraform trivy cosign syft kubeconform actionlint argocd)

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) echo "Only linux/amd64 is supported by this script; install tools manually." >&2; exit 1 ;;
esac

GH=https://github.com
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$BIN_DIR"

# fetch <url> <dest>
fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }

# verify <file> <checksum-file-or-url-content> : checksum file has "<hash>  <name>" lines, or a bare hash
verify() {
  local file=$1 sums=$2 name expected actual
  name=$(basename "$file")
  expected=$(awk -v n="$name" '$2==n || $2=="*"n {print $1}' "$sums" | head -1)
  [[ -z $expected ]] && expected=$(awk 'NF==1 {print $1; exit}' "$sums")
  actual=$(sha256sum "$file" | awk '{print $1}')
  if [[ -z $expected || $expected != "$actual" ]]; then
    echo "  checksum MISMATCH for $name (expected '${expected:-none}', got $actual)" >&2
    return 1
  fi
}

# install_bin <src> <tool>
install_bin() { install -m 0755 "$1" "$BIN_DIR/$2"; echo "  installed $BIN_DIR/$2"; }

# get <tool> <asset-url> <checksum-url> [binary path inside archive]
get() {
  local tool=$1 url=$2 sums_url=$3 inner=${4:-} d asset
  d="$WORK/$tool"; mkdir -p "$d"
  asset="$d/$(basename "$url")"
  fetch "$url" "$asset"
  fetch "$sums_url" "$d/SUMS"
  verify "$asset" "$d/SUMS"
  case "$asset" in
    *.tar.gz) tar -xzf "$asset" -C "$d" "${inner:-$tool}"; install_bin "$d/${inner:-$tool}" "$tool" ;;
    *.zip)    unzip -q -o "$asset" "${inner:-$tool}" -d "$d"; install_bin "$d/${inner:-$tool}" "$tool" ;;
    *)        install_bin "$asset" "$tool" ;;
  esac
}

install_tool() {
  case "$1" in
    kind)
      get kind "$GH/kubernetes-sigs/kind/releases/download/$KIND_VERSION/kind-linux-amd64" \
               "$GH/kubernetes-sigs/kind/releases/download/$KIND_VERSION/kind-linux-amd64.sha256sum" ;;
    kubectl)
      get kubectl "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/linux/amd64/kubectl" \
                  "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/linux/amd64/kubectl.sha256" ;;
    helm)
      get helm "https://get.helm.sh/helm-$HELM_VERSION-linux-amd64.tar.gz" \
               "https://get.helm.sh/helm-$HELM_VERSION-linux-amd64.tar.gz.sha256sum" linux-amd64/helm ;;
    terraform)
      get terraform "https://releases.hashicorp.com/terraform/$TERRAFORM_VERSION/terraform_${TERRAFORM_VERSION}_linux_amd64.zip" \
                    "https://releases.hashicorp.com/terraform/$TERRAFORM_VERSION/terraform_${TERRAFORM_VERSION}_SHA256SUMS" ;;
    trivy)
      get trivy "$GH/aquasecurity/trivy/releases/download/v$TRIVY_VERSION/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz" \
                "$GH/aquasecurity/trivy/releases/download/v$TRIVY_VERSION/trivy_${TRIVY_VERSION}_checksums.txt" ;;
    cosign)
      get cosign "$GH/sigstore/cosign/releases/download/$COSIGN_VERSION/cosign-linux-amd64" \
                 "$GH/sigstore/cosign/releases/download/$COSIGN_VERSION/cosign_checksums.txt" ;;
    syft)
      get syft "$GH/anchore/syft/releases/download/v$SYFT_VERSION/syft_${SYFT_VERSION}_linux_amd64.tar.gz" \
               "$GH/anchore/syft/releases/download/v$SYFT_VERSION/syft_${SYFT_VERSION}_checksums.txt" ;;
    kubeconform)
      get kubeconform "$GH/yannh/kubeconform/releases/download/$KUBECONFORM_VERSION/kubeconform-linux-amd64.tar.gz" \
                      "$GH/yannh/kubeconform/releases/download/$KUBECONFORM_VERSION/CHECKSUMS" ;;
    actionlint)
      get actionlint "$GH/rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz" \
                     "$GH/rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION/actionlint_${ACTIONLINT_VERSION}_checksums.txt" ;;
    argocd)
      get argocd "$GH/argoproj/argo-cd/releases/download/$ARGOCD_VERSION/argocd-linux-amd64" \
                 "$GH/argoproj/argo-cd/releases/download/$ARGOCD_VERSION/cli_checksums.txt" ;;
    *) echo "unknown tool: $1" >&2; return 1 ;;
  esac
}

tools=("$@"); (( ${#tools[@]} )) || tools=("${ALL_TOOLS[@]}")
failed=()
for t in "${tools[@]}"; do
  if [[ -z ${FORCE:-} ]] && command -v "$t" >/dev/null 2>&1; then
    echo "$t: already installed ($(command -v "$t")), skipping"
    continue
  fi
  echo "$t:"
  install_tool "$t" || failed+=("$t")
done

case ":$PATH:" in *":$BIN_DIR:"*) ;; *) echo "NOTE: add $BIN_DIR to your PATH" ;; esac
if (( ${#failed[@]} )); then echo "FAILED: ${failed[*]}" >&2; exit 1; fi
echo "Done."
