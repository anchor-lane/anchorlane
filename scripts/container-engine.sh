#!/usr/bin/env bash
# Prints the container engine to use, docker or podman (ADR 0024). KIND_EXPERIMENTAL_PROVIDER
# wins when set. Otherwise: docker, unless `docker` is missing or is the podman-docker shim.
set -euo pipefail

if [[ -n ${KIND_EXPERIMENTAL_PROVIDER:-} ]]; then
  echo "$KIND_EXPERIMENTAL_PROVIDER"
  exit 0
fi
version=$(docker --version 2>/dev/null || true)
if [[ -n $version && ${version,,} != *podman* ]]; then
  echo docker
elif command -v podman >/dev/null 2>&1; then
  echo podman
else
  echo docker # neither is installed; `make doctor` reports it
fi
