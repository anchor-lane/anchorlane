# 0024. Docker or Podman for the local cluster, named anchorlane

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

The repo started on Podman and moved to Docker Engine, with `docker` hard-coded as kind's provider.
On a machine where `docker` is the podman-docker shim, `make up` then fails while creating the kind
network, because Podman rejects an option kind passes to Docker. The cluster was still named `anchor`.

## Decision

1. Both engines are supported. `scripts/container-engine.sh` picks `podman` when `docker` is missing
   or is the Podman shim, and `docker` otherwise. `KIND_EXPERIMENTAL_PROVIDER` overrides it.
2. The local kind cluster is named `anchorlane` (context `kind-anchorlane`). Hosts, the realm and
   other identifiers follow in [ADR 0025](0025-rename-identifiers-to-anchor.md).
3. On Podman, `make cluster` raises the node's process limit to 8192 (`scripts/raise-pids-limit.sh`).
   Podman allows 2048 per container, and the whole platform runs in one. With seven services it
   reached the limit: programs could not start threads and pods kept restarting.

## Alternatives considered

- **Podman only.** Rejected: people with Docker could no longer run the project.
- **Docker only.** Rejected: fails on Fedora setups that ship the podman-docker shim.

## Consequences

- Two engines to keep working, and nothing tests either in CI.
- An existing cluster is not renamed. Delete it with `make down CLUSTER_NAME=<old name>`, then run
  `make up`.
