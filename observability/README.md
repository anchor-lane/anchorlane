# observability/

- `dashboards/anchor-services.json`: **Services and apps**, Grafana's home page. It finds every service
  and app by itself. Argo CD deploys it (`kustomization.yaml`, [ADR 0027](../docs/adr/0027-dashboards-in-git.md)).
- `dashboards/red-service.json`: a template for one service, filled in by
  `anchor:grafana:create-dashboard`.
- `dashboards/byo-app.json`: the same for a Bring Your Own app (`template: byo-app`). It needs no
  metrics from the app.
- `alerts/byo-apps.yaml`: alerts for every Bring Your Own app. They show in Grafana under Alerting
  and on the app's dashboard; nothing sends messages ([ADR 0029](../docs/adr/0029-register-a-ready-made-image.md)).
  `make alerts-test` runs their unit tests.

The RED dashboard relies on the metric names in the
[service contract](../docs/architecture/service-contract.md#metrics-shared-names-so-one-red-dashboard-works-for-every-stack).
