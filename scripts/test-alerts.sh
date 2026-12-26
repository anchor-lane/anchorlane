#!/usr/bin/env bash
# Unit-tests the alert rules in observability/alerts with promtool, from the Prometheus image that
# the pinned kube-prometheus-stack chart deploys.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ENGINE=$("$ROOT/scripts/container-engine.sh")
source "$ROOT/scripts/lib/charts.sh"
version=$(sed -n 's/^  kubePrometheusStack: *\([^ ]*\).*/\1/p' "$ROOT/infra/bootstrap/platform-apps/values.yaml")
chart=$(fetch_chart https://prometheus-community.github.io/helm-charts kube-prometheus-stack "$version")
image=$(helm show values "$chart" | python3 -I -c '
import sys, yaml
i = yaml.safe_load(sys.stdin)["prometheus"]["prometheusSpec"]["image"]
print("{registry}/{repository}:{tag}".format(**i))')
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT; chmod 755 "$OUT"
for rules in "$ROOT"/observability/alerts/*.yaml; do
  [[ $rules == *.test.yaml ]] && continue
  name=$(basename "$rules" .yaml)
  python3 -I -c 'import sys, yaml; yaml.safe_dump(yaml.safe_load(open(sys.argv[1]))["spec"], sys.stdout)' "$rules" > "$OUT/$name.rules.yaml"
  cp "$ROOT/observability/alerts/$name.test.yaml" "$OUT/"
done
chmod 644 "$OUT"/*
for t in "$OUT"/*.test.yaml; do
  "$ENGINE" run --rm --network none -v "$OUT:/rules:ro,Z" -w /rules --entrypoint promtool "$image" test rules "$(basename "$t")"
done
