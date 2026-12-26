# observability/

- `dashboards/anchor-services.json`: **Services and apps**, Grafana's home page. It finds every service
  and app by itself. Argo CD deploys it (`kustomization.yaml`, [ADR 0027](../docs/adr/0027-dashboards-in-git.md)).
- `dashboards/red-service.json`: a template for one service, filled in by
  `anchor:grafana:create-dashboard`.

The RED dashboard relies on the metric names in the
[service contract](../docs/architecture/service-contract.md#metrics-shared-names-so-one-red-dashboard-works-for-every-stack).
