#!/usr/bin/env bash
# Raises the process limit of the kind nodes on Podman (ADR 0024). Podman allows 2048 processes and
# threads per container; the whole platform runs in one node and needs more. Docker sets no limit.
# Usage: raise-pids-limit.sh <cluster name>
set -euo pipefail

cluster=${1:?cluster name}
limit=${ANCHOR_PIDS_LIMIT:-8192}
[[ $("$(dirname "$0")/container-engine.sh") == podman ]] || exit 0

for node in $(kind get nodes --name "$cluster" 2>/dev/null); do
  podman update --pids-limit "$limit" "$node" >/dev/null
  echo "$node: process limit $limit"
done
