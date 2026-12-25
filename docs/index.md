# Anchorlane

![Anchorlane](assets/readme-header.svg)

**A steady path to production.** Formerly Forge: the `forge:*` actions, URLs and cluster
resources keep the `forge` name ([ADR 0023](adr/0023-rename-to-anchorlane.md)).

Anchorlane is a self-hosted internal developer portal on Backstage. A developer picks a golden-path
template, fills a short form, and gets a running service: repository, CI pipeline, container
image, Helm chart, Keycloak client, Grafana dashboard and Argo CD deployment.

- [Architecture overview](architecture/overview.md)
- [Service contract](architecture/service-contract.md): what every scaffolded service guarantees
- [Roadmap](roadmap.md) and [decisions](adr/README.md)
- [Bring your own apps](byo/index.md): planned design for registering existing apps (proposed)
- [Metrics](metrics.md): measured times, and the [manual baseline](manual-baseline.md) they compare against

## Local platform

| | URL |
|---|---|
| Portal | https://portal.forge.localtest.me |
| Argo CD | https://argocd.forge.localtest.me |
| Grafana | https://grafana.forge.localtest.me |
| Keycloak | https://keycloak.forge.localtest.me |

Bring it up with `make up`; see `infra/bootstrap/README.md` in the repository. Cloud mode
(`make cloud-up`, [ADR 0014](adr/0014-cloud-mode-eks.md)) serves the same apps on
`*.<elastic-ip>.sslip.io`.
