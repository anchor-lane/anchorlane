# Anchorlane

![Anchorlane](assets/readme-header.svg)

**A steady path to production.**

Anchorlane is a self-hosted internal developer portal on Backstage. A developer picks a golden-path
template, fills a short form, and gets a running service: repository, CI pipeline, container
image, Helm chart, Keycloak client, Grafana dashboard and Argo CD deployment.

- [Architecture overview](architecture/overview.md)
- [Service contract](architecture/service-contract.md): what every scaffolded service guarantees
- [Roadmap](roadmap.md) and [decisions](adr/README.md)
- [Bring your own apps](byo/index.md): planned design for registering existing apps (proposed)
- [Metrics](metrics.md): measured times, and the [manual baseline](manual-baseline.md) they compare against

## Local platform

You need written permission before you run Anchorlane on your own system
([ask here](https://github.com/anchor-lane/anchorlane/issues/new?template=permission-request.md), [ADR 0028](adr/0028-permission-required-license.md)).

| | URL |
|---|---|
| Portal | https://portal.anchor.localtest.me |
| Argo CD | https://argocd.anchor.localtest.me |
| Grafana | https://grafana.anchor.localtest.me |
| Keycloak | https://keycloak.anchor.localtest.me |

Bring it up with `make up`; see `infra/bootstrap/README.md` in the repository. Cloud mode
(`make cloud-up`, [ADR 0014](adr/0014-cloud-mode-eks.md)) serves the same apps on
`*.<elastic-ip>.sslip.io`.
