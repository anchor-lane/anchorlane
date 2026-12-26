#!/usr/bin/env bash
# Runs the anchor:keycloak and anchor:grafana actions against the local platform
# (portal/plugins/scaffolder-anchor-actions/src/live.test.ts) with the credentials bootstrap
# created. Credentials go through the environment of this process only and are never printed.
set -euo pipefail
CONTEXT=${1:-kind-anchorlane}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
CA=${ANCHOR_CA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/anchor/ca}/ca.crt
get() { kubectl --context "$CONTEXT" -n portal get secret portal-secrets -o jsonpath="{.data.$1}" | base64 -d; }

export ANCHOR_LIVE=1 CI=true NODE_EXTRA_CA_CERTS=$CA
KEYCLOAK_SCAFFOLDER_CLIENT_SECRET=$(get keycloak-scaffolder-client-secret)
GRAFANA_SCAFFOLDER_TOKEN=$(get grafana-scaffolder-token)
export KEYCLOAK_SCAFFOLDER_CLIENT_SECRET GRAFANA_SCAFFOLDER_TOKEN
cd "$ROOT/portal/plugins/scaffolder-anchor-actions"
exec yarn backstage-cli package test src/live.test.ts
