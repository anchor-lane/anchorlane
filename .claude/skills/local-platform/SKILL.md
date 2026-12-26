---
name: local-platform
description: Bring up, inspect, debug and tear down the local Anchorlane platform on kind (Docker or Podman). Use when running make up / make down, when a platform component (Argo CD, Traefik, cert-manager, Keycloak, Prometheus, Grafana, Loki, portal) is not healthy, when an ingress host does not answer, or when the kind cluster fails to create.
---

# Local platform (kind on Docker or Podman)

Delegate debugging and changes to the `platform-engineer` agent when running as the main session.

## Commands
| Goal | Command |
|---|---|
| Install CLIs | `make tools` |
| Check prerequisites | `make doctor` |
| Validate manifests offline | `make lint` |
| Re-run bootstrap only | `make bootstrap` (`ANCHOR_REVISION=<branch>` to test a pushed branch) |
| Create cluster + bootstrap | `make up` |
| Delete cluster (asks first) | `make down` |
| Run the demo flow | `make demo` |

Cluster name `anchorlane`, config `infra/kind/cluster.yaml`, kube context `kind-anchorlane`.
Always pass `--context kind-anchorlane` (or check `kubectl config current-context`) before acting.

## Bring-up order (what `make up` does)
See `infra/bootstrap/README.md` for the full picture. In short: `make doctor` -> kind cluster ->
`scripts/bootstrap.sh` (local CA, secrets, CoreDNS rewrite, Argo CD, root Application) -> Argo CD
syncs `infra/bootstrap/platform-apps` by wave (-1 CRDs, 0 traefik/cert-manager/cnpg/keycloak-operator,
1 cluster-issuer, 2 keycloak/kube-prometheus-stack, 3 loki/alloy).

Argo CD pulls from GitHub, so **local edits do nothing until pushed**. Push a branch and run
`ANCHOR_REVISION=<branch> make bootstrap` to point the cluster at it.

Credentials are generated per cluster; the bootstrap output prints the commands to read them.
The local CA is at `~/.local/share/anchor/ca/ca.crt`.

## Health triage, in this order
1. `kubectl --context kind-anchorlane get nodes` (Ready?)
2. `kubectl get applications -n argocd` (anything not Synced/Healthy?)
   then `kubectl describe application <name> -n argocd` and read `status.conditions`
3. `kubectl get pods -A | grep -vE 'Running|Completed'`, then `kubectl describe pod` /
   `kubectl logs --previous`
4. Ingress: `kubectl get ingress -A`, then `curl -sI --cacert ~/.local/share/anchor/ca/ca.crt https://<host>`. If nothing answers on
   80/443, check the Docker port mapping (below) before touching ingress config.

5. In-cluster DNS: `kubectl run -it --rm dns --image=busybox:1.37 --restart=Never -- nslookup keycloak.anchor.localtest.me`
   should return Traefik's ClusterIP (CoreDNS rewrite), not 127.0.0.1.

## Known engine/kind issues
- **Provider:** `scripts/container-engine.sh` picks docker or podman (the Makefile exports it).
- **Rootless ports 80/443:** needs `sysctl net.ipv4.ip_unprivileged_port_start` <= 80.
  Fix (user must run, needs sudo): `sudo sysctl -w net.ipv4.ip_unprivileged_port_start=80`
  and persist in `/etc/sysctl.d/`. Ask the user; don't run sudo yourself.
- **cgroup delegation (rootless):** if the node fails to boot, systemd user delegation for
  cpu/cpuset/io/memory/pids may be missing; see the kind "rootless" docs.
- **Too many open files / inotify:** raise `fs.inotify.max_user_watches` and
  `max_user_instances` (user runs sudo).

## Rules
- Never `kubectl delete` platform namespaces or `kind delete cluster` without asking.
- Fixes go into git (values, manifests, scripts), not only into the live cluster.
