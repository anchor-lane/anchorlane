# 0021. A lite platform profile for small machines

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

The full platform uses about 7.2 GiB in the kind cluster, and a 15 GiB laptop swaps and stutters
with it. A smaller platform is also attractive for a small production install. It must not get
there by weakening sign-in, admission policy, GitOps delivery or monitoring.

## Decision

`make up PROFILE=lite` and `make bootstrap PROFILE=lite` select a profile. No `PROFILE` (or
`full`) is the platform as before.

- The profile is a values file, `infra/bootstrap/profiles/lite.yaml`, merged by
  `scripts/lib/merge-values.py` over the `platform-apps` defaults, plus
  `lite-argocd.yaml` for the Argo CD install. `ANCHOR_PLATFORM_VALUES` wins over the profile.
- **Dropped:** Loki, Alloy and the Grafana Loki datasource; the Prometheus scrape of the API
  server with its recording rules and dashboard; the services already in the GitOps repo
  (`services.exclude`); plugins that Grafana preinstalls.
- **Smaller:** Keycloak heap and memory limit, Prometheus retention and memory, the Argo CD
  application controller, a soft Go memory limit for Grafana. The values and the readings they
  come from are in the two profile files.
- **Kept:** Keycloak sign-in, Kyverno policies, Argo CD GitOps, Prometheus and Grafana, Argo
  Rollouts, the portal, golden paths and Bring Your Own teams. Access control and
  policy don't change, but there is less evidence after an incident: logs go with their pod and
  metrics are kept for 12 hours. Don't use lite where logs must be kept.
- The `services` ApplicationSet stays and only skips the listed names, so a service created
  from a template deploys as usual. The GitOps repo is not edited.

The profile is not stored in the cluster: each bootstrap applies the profile it is given.

## Alternatives considered

- `services.enabled: false`: removes the ApplicationSet and its AppProject, so new services
  would never deploy.
- Deleting the sample entries from the GitOps repo: removes them for every install and profile.
- Replacing the Keycloak operator: a larger change, to be decided on its own.
- A longer Prometheus scrape interval: the canary analysis uses a 2 minute rate window.

## Consequences

- No log search; use `kubectl logs`. Logs of replaced pods are gone, and the logs panel of the
  "Services and apps" dashboard has no data source.
- Switching a running cluster to lite deletes the listed services with their databases, and
  Loki with its stored logs, so bootstrap refuses unless `ANCHOR_CONFIRM_LITE=yes` is set.
  Switching back creates them again, empty.
- A new service must not reuse a name in `services.exclude`: it would not be deployed. The
  list names this install's services; another install sets its own.
- The catalog still shows the skipped services, with no deployment.
- Measured once with `kubectl top node`: 5,512 MiB on lite against 7,365 MiB on full, about 25%
  less. Around 690 MiB of that is the sample services. The two readings are not from identical
  runs: full had been up for about two hours on Docker, lite for about 20 minutes on Podman, and
  Prometheus grows with time. The Kubernetes API server (1.7 GiB) is the largest part of both.
- Local use only so far: `make cloud-up` has no `PROFILE`, and lite is untested on EKS.
