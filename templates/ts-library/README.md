# ts-library

Golden path for a TypeScript library published to GitHub Packages
([ADR 0010](../../docs/adr/0010-library-registry-github-packages.md)). Not deployed: no
Dockerfile, chart, Keycloak client, GitOps entry or dashboard.

## What it generates

**Repository** `dev-forge-tiger/<name>` (public, `main` protected, 0 required reviews):

| Path | What |
|---|---|
| `src/index.ts` | Public API (an example function to replace) |
| `test/` | Vitest |
| `tsup.config.ts` | ESM build, `.d.ts`, source maps, platform-neutral |
| `package.json` | `@dev-forge-tiger/<name>`, version `0.0.0-semantically-released`, `exports`, `files: [dist]`, `publishConfig.registry` GitHub Packages, `repository`, scripts `lint` (eslint + `tsc --noEmit`), `test`, `build`; pnpm 12 pinned |
| `.releaserc.json` | semantic-release on `main`: Conventional Commits preset, npm publish, GitHub release (no PR/issue comments, nothing committed back) |
| `.npmrc` | `@dev-forge-tiger:registry=https://npm.pkg.github.com` only (no token) |
| `.github/workflows/ci.yml` | Only calls `anchor-lane/anchorlane/.github/workflows/reusable-library-ci.yml@lib-v1` |
| `catalog-info.yaml` | Component, `spec.type: library` |
| `docs/`, `mkdocs.yml` | TechDocs, including consumer setup (`.npmrc`, `read:packages` token) |

**Catalog registration** of `catalog-info.yaml`.

## Parameters

| Parameter | Notes |
|---|---|
| `name` | `^[a-z][a-z0-9-]{1,38}[a-z0-9]$`; repo and package name |
| `description` | One sentence |
| `owner` | Group |
| `system` | System entity |
| `repoUrl` | `github.com`, owner `dev-forge-tiger` |

## How to test it

```sh
node scripts/render-template.mjs templates/ts-library /tmp/out my-lib   # scaffolder dry-run API
cd /tmp/out
pnpm install --frozen-lockfile && pnpm lint && pnpm test && pnpm build
pnpm pack --dry-run      # dist/, package.json, README.md
```

semantic-release itself only runs in CI on `main` (it needs Node.js 26.13+, the repo's tags and
a token); the library workflow checks the package contract on every run.

## Maintaining

- `pnpm-lock.yaml` is generated from a render (copied without Nunjucks).
- The contract checked by `reusable-library-ci.yml` (package name, registry, `.releaserc.json`,
  `.npmrc`) and this skeleton change together.
