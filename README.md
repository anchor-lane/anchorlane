![Anchorlane](docs/assets/readme-header.svg)

# Anchorlane

**A steady path to production.**

A self-hosted internal developer portal on Backstage with golden-path templates. One form
creates a production-ready service: repo, CI pipeline, signed container image, Helm chart,
Keycloak client, Grafana dashboard and Argo CD deployment, live over HTTPS in about 5 minutes
of automated work.

```mermaid
flowchart LR
  dev([Developer]) -->|form| portal["Backstage<br/>scaffolder"]
  portal --> repo["GitHub repo<br/>+ reusable CI"]
  portal --> kc["Keycloak client"]
  portal --> graf["Grafana dashboard"]
  portal --> gitops["gitops entry"]
  repo -->|signed image| ghcr[("GHCR")]
  repo -->|image tag| gitops
  gitops --> argo["Argo CD"] --> live["Canary rollout<br/>https://name.dev.…"]
  ghcr -.-> live
```

## See it in 47 seconds

https://github.com/user-attachments/assets/72347d52-38e6-462d-861d-f3d04cb88e55

Setting up one service by hand took me 59 minutes. With Anchorlane it is one form and about
5 minutes of automated work. [Visit the website](https://anchor-lane.github.io)

## What you get

- **Golden paths:** NestJS, Express and FastAPI services, a React app and a TypeScript library.
  Every service follows one [service contract](docs/architecture/service-contract.md): probes,
  RED metrics, Keycloak JWT validation, OpenAPI, a canary Helm chart and its own PostgreSQL.
- **One pipeline for every repo:** a reusable GitHub Actions workflow lints, tests, builds,
  blocks fixable CRITICAL CVEs, pushes to GHCR, attaches an SBOM and signs the image keylessly.
- **GitOps delivery:** dev updates on every merge; prod moves only through a promotion pull
  request, admits only signed images, and aborts a bad canary on its own.
- **One catalog:** owners, docs, deploy status, Kubernetes state and dashboards per service.
- **Everything as code:** the cluster, platform, portal, Keycloak realm and dashboards come up
  with one command, on a laptop or on AWS.

## Results

| | |
|---|---|
| Template to live HTTPS endpoint | 5 min 12 s automated (target < 10 min) |
| Manual steps removed per service | 15 |
| Bad release rolled back | ~58 s after the first 5xx, with nobody acting |
| Services passing the scorecard | 5 of 5 created from templates |
| EKS environment | 38 min to healthy, 14 min to tear down |

How each number was measured: [docs/metrics.md](docs/metrics.md).

## Quick start

> **Ask first.** You may read this code, but you need written permission before you run it on your
> own system. [Ask for permission](https://github.com/anchor-lane/anchorlane/issues/new?template=permission-request.md) · [License](LICENSE)

### Local (kind on Docker or Podman)

```bash
make tools    # install pinned, checksum-verified CLIs into ~/.local/bin
make doctor   # check CLIs and host settings
make up       # kind cluster, portal image, Argo CD, the whole platform
make down     # delete the cluster
```

Then open https://portal.anchor.localtest.me (trust the local CA at
`~/.local/share/anchor/ca/ca.crt` to avoid certificate warnings). Settings, the GitHub App and
the GHCR pull token: [infra/bootstrap/README.md](infra/bootstrap/README.md).

#### Lite profile (smaller machines)

```bash
make up PROFILE=lite          # or, on an existing cluster: make bootstrap PROFILE=lite
```

Lite leaves out log search (Loki, Alloy), the API server metrics and the services already in the
GitOps repo, and gives Keycloak, Prometheus, Grafana and Argo CD less memory. Sign-in, Kyverno,
GitOps, metrics and golden paths stay. It used about 5.4 GiB instead of 7.2 GiB when measured
([ADR 0021](docs/adr/0021-lite-platform-profile.md)).

- On a cluster running the full platform, lite would **delete** those services with their
  databases, and the stored logs. It stops and lists them unless you set `ANCHOR_CONFIRM_LITE=yes`.
- The profile is not remembered. `make bootstrap` (or `make up`) without `PROFILE=lite` returns
  to the full platform.

### Cloud (AWS EKS)

```bash
aws login
make cloud-plan   # terraform plan: VPC, EKS, IAM
make cloud-up     # create EKS and bootstrap the same platform (costs money while up)
make cloud-status # URLs and app health
make cloud-down   # remove load balancers and volumes, then terraform destroy
```

Details and trade-offs: [ADR 0014](docs/adr/0014-cloud-mode-eks.md).

## Docs

- [Architecture overview](docs/architecture/overview.md): components, flows, environments, security
- [Service contract](docs/architecture/service-contract.md): what every template guarantees
- [Architecture decisions](docs/adr/README.md): every change from the original design, with the reasons
- [Metrics](docs/metrics.md) and the [manual baseline](docs/manual-baseline.md)
- [Demo script](docs/demo-script.md) · [Roadmap](docs/roadmap.md)
- [Bring your own apps](docs/byo/index.md): run a ready-made image today; the rest is planned for weeks 9 to 12 of the [roadmap](docs/roadmap.md)

## Layout

| Path | What lives there |
|---|---|
| `portal/` | Backstage app and the `anchor:*` scaffolder actions |
| `templates/` | Golden-path templates (`template.yaml` + `skeleton/`) |
| `.github/workflows/` | Reusable service CI and promotion workflows |
| `infra/kind/`, `infra/bootstrap/`, `infra/platform/` | Local cluster, Argo CD app-of-apps, in-repo platform charts |
| `infra/terraform/` | VPC, EKS and IAM for cloud mode |
| `observability/` | Grafana dashboard templates |
| `scripts/` | Bootstrap, cloud, lint and scorecard scripts behind the Makefile |
| [`anchor-lane/gitops`](https://github.com/anchor-lane/gitops) | Per-service deployment config ([ADR 0007](docs/adr/0007-service-delivery-gitops-repo.md)) |

## License

Anchorlane is not open source. The code is public to read. Running, copying, changing or
distributing it needs written permission first: [ask here](https://github.com/anchor-lane/anchorlane/issues/new?template=permission-request.md).
The full terms are in [LICENSE](LICENSE). Third-party software keeps its own license.
