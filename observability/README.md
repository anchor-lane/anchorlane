# observability/

`dashboards/`: Grafana dashboard JSON templates, rendered per service by
`anchor:grafana:create-dashboard`. The RED dashboard relies on the metric names in the
[service contract](../docs/architecture/service-contract.md#metrics-shared-names-so-one-red-dashboard-works-for-every-stack).
