#!/usr/bin/env bash
# Checks the CLIs and host settings Anchorlane needs. Exit 1 if a required tool is missing.
set -uo pipefail

required=(git make kind kubectl helm gh)
recommended=(terraform trivy cosign syft kubeconform actionlint node pnpm uv argocd)
missing=0

check() {
  local tool=$1 level=$2
  if command -v "$tool" >/dev/null 2>&1; then
    printf '  ok    %s\n' "$tool"
  else
    printf '  %-5s %s\n' "$level" "$tool"
    [[ $level == MISS ]] && missing=1
  fi
}

echo "Required:"
for t in "${required[@]}"; do check "$t" MISS; done
echo "Recommended:"
for t in "${recommended[@]}"; do check "$t" warn; done

echo "Container runtime:"
provider=$("$(dirname "$0")/container-engine.sh")
if command -v "$provider" >/dev/null 2>&1; then
  printf '  ok    %s (kind provider)\n' "$provider"
else
  printf '  MISS  %s (kind provider)\n' "$provider"; missing=1
fi

if [[ $provider == docker && $(docker --version 2>/dev/null) == *podman* ]]; then
  echo "  MISS  'docker' is Podman here: unset KIND_EXPERIMENTAL_PROVIDER or set it to podman"; missing=1
fi

# .Host is Podman's field, .SecurityOptions is Docker's.
format='{{.SecurityOptions}}'; [[ $provider == podman ]] && format='{{.Host.Security.Rootless}}'
if "$provider" info --format "$format" 2>/dev/null | grep -qE 'true|rootless'; then
  port_start=$(sysctl -n net.ipv4.ip_unprivileged_port_start 2>/dev/null || echo 1024)
  if (( port_start > 80 )); then
    echo "  warn  rootless $provider cannot bind 80/443 (ip_unprivileged_port_start=$port_start)."
    echo "        Fix: sudo sysctl -w net.ipv4.ip_unprivileged_port_start=80"
  fi
fi

# Every container in the kind node shares the host's inotify limits. Below these, components
# that watch files (Argo CD repo-server, kubelet, Traefik) die with "too many open files".
echo "Host limits:"
instances=$(sysctl -n fs.inotify.max_user_instances 2>/dev/null || echo 0)
watches=$(sysctl -n fs.inotify.max_user_watches 2>/dev/null || echo 0)
if (( instances < 512 || watches < 524288 )); then
  echo "  MISS  inotify too low (max_user_instances=$instances, max_user_watches=$watches); need 512 / 524288."
  echo "        Fix: printf 'fs.inotify.max_user_instances=512\nfs.inotify.max_user_watches=524288\n' | sudo tee /etc/sysctl.d/99-kind-inotify.conf && sudo sysctl --system"
  missing=1
else
  echo "  ok    inotify (instances=$instances, watches=$watches)"
fi

if (( missing )); then
  echo "Prerequisites missing (see MISS above). Fix them, then re-run 'make doctor'." >&2
  exit 1
fi
echo "All prerequisites present."
