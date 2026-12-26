# 0027. Keep the services dashboard in Git and give Grafana storage

- Status: Accepted
- Date: 2026-12-26

## Context

The portal creates one dashboard per service through Grafana's API (ADR 0008). They existed only in
Grafana, whose data was in an `emptyDir`. After a new cluster, or when the Grafana pod was replaced,
every dashboard was gone, and so was the service account the portal uses to create them. React apps
never had a dashboard: they have no metrics of their own.

## Decision

1. One dashboard, **Services and apps** (`observability/dashboards/anchor-services.json`), covers
   everything. It lists each Rollout in a `*-dev` or `*-prod` namespace, so a new service needs no
   setup and shows up without traffic. The Argo CD app `dashboards` deploys it as a ConfigMap, and
   Grafana's sidecar loads it. It is Grafana's home page.
2. Requests and errors come from Traefik, so they work for every app. Latency comes from the
   service's own metrics, or from Traefik for apps without any. Traefik gets finer latency buckets.
3. Grafana stores its data on a 1 GiB volume. The volume has one writer, so an update stops the old pod
   before it starts the new one (`maxSurge: 0`). `Recreate` would do the same, but Kubernetes refuses
   to switch an existing Deployment to it with server-side apply.
4. The portal still creates the detailed dashboard per service, because its link works at once.

## Alternatives considered

- **One dashboard per service from Git.** Rejected: one more object per service to deploy, for the
  same charts. Filtering one dashboard gives the same view.
- **A dashboard in each service's Helm chart.** Rejected: every existing repo would need the change,
  and a fix to the charts would have to be repeated in each.
- **Storage only.** Rejected: a new cluster would still start empty, and React apps would stay missing.

## Consequences

- A new cluster still loses the detailed dashboards made by the portal. The shared one replaces them.
- Grafana is away for a moment when its pod is replaced.
- On an existing cluster this change moves Grafana to an empty volume once: run `make bootstrap`
  afterwards, so the portal gets a new token.
- Team namespaces (`byo-<team>-<env>`) are listed too, when their apps use a Rollout.
