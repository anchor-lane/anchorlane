#!/usr/bin/env bash
# Builds the Anchorlane portal image and loads it into the kind cluster. Run by `make portal-image`
# (and by `make up` before bootstrap, since the Deployment never pulls: pullPolicy Never).
#   scripts/portal-image.sh [cluster-name] [image]
# With ANCHOR_PORTAL_PUSH=<registry/repo:tag> it pushes the image there instead of loading it into
# kind (cloud mode, ADR 0014; scripts/cloud.sh logs in to ECR first).
set -euo pipefail

CLUSTER=${1:-anchorlane}
IMAGE=${2:-localhost/anchor-portal:dev}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ENGINE=$("$ROOT/scripts/container-engine.sh")
# kind must use the same engine when this script runs outside make.
export KIND_EXPERIMENTAL_PROVIDER=$ENGINE
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

cd "$ROOT/portal"
echo "==> yarn install (immutable)"
yarn install --immutable >/dev/null
echo "==> type-check and build the backend bundle (includes the frontend)"
yarn tsc
yarn build:backend >/dev/null
echo "==> $ENGINE build $IMAGE"
"$ENGINE" build -f packages/backend/Dockerfile -t "$IMAGE" .

if [[ -n ${ANCHOR_PORTAL_PUSH:-} ]]; then
  echo "==> push $ANCHOR_PORTAL_PUSH"
  "$ENGINE" tag "$IMAGE" "$ANCHOR_PORTAL_PUSH"
  "$ENGINE" push --quiet "$ANCHOR_PORTAL_PUSH"
  echo "Done: $ANCHOR_PORTAL_PUSH"
  exit 0
fi

echo "==> load into kind cluster '$CLUSTER'"
archive=$(mktemp --suffix=.tar)
trap 'rm -f "$archive"' EXIT
"$ENGINE" save "$IMAGE" -o "$archive"
kind load image-archive "$archive" --name "$CLUSTER"

# Same tag, new content: restart so the running pod picks it up (no-op on a fresh cluster).
if kubectl --context "kind-$CLUSTER" -n portal get deployment anchor-portal >/dev/null 2>&1; then
  kubectl --context "kind-$CLUSTER" -n portal rollout restart deployment anchor-portal
fi
echo "Done: $IMAGE"
