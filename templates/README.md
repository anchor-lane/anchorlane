# Golden-path templates

| Template | Status |
|---|---|
| `nestjs-service/` | Week 3; week 5 moved it to an Argo Rollouts canary chart and `ci-v2`. Verified end to end (`orders-api`) |
| `express-service/` | Week 3 (ADR 0006); week 5 canary chart and `ci-v2`. Verified end to end (`product`) |
| `fastapi-service/` | Week 5: verified end to end (`inventory-api`) |
| `react-app/` | Week 5 (ADR 0009): verified end to end (`web`) |
| `nextjs-app/` | Paused (ADR 0009); in the roadmap's stretch list |
| `ts-library/` | Week 5 (ADR 0010): verified end to end (`utils` on GitHub Packages) |
| `byo-team/`, `byo-update-team/` | Week 9 (ADR 0031): propose a team or a change of one to the platform team. `byo-team/gitops/` is the first content of its GitOps repository |
| `byo-app/` | Week 8 (ADR 0029): registers an app that a team already has, from its ready-made image. No `skeleton/`: it creates no repository |
| `byo-build-app/` | Week 9 (ADR 0030): registers an app that Anchorlane builds from its repository. No `skeleton/` |
| `byo-update-app/` | Week 8 (ADR 0029): proposes a change of such an app in the team's GitOps repository. No `skeleton/` |

Each template folder holds `template.yaml` (Backstage `scaffolder.backstage.io/v1beta3`),
`skeleton/`, and a `README.md`. Service templates also hold `gitops/`, the entry they propose to
`anchor-lane/gitops`. A template is done only when a repo generated from it, with no
edits, builds, deploys, and appears in the catalog. Contract:
[docs/architecture/service-contract.md](../docs/architecture/service-contract.md).

Render a template locally through the scaffolder dry-run API:
`node scripts/render-template.mjs templates/<name> <out dir> [service name]` (needs the portal
backend running; see a template's README).

Owner: `template-author` agent. Workflow: `/new-golden-path-template`.
