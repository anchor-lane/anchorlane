# @anchor-lane/${{ values.name }}

${{ values.description }}

A TypeScript library created from the Anchorlane `ts-library` golden path. Owner: `${{ values.team }}`.
Docs: TechDocs in the portal (`docs/`), including how to install it from GitHub Packages.

## Develop

Needs Node.js 22.12+ and corepack.

```sh
corepack enable
pnpm install
pnpm lint    # eslint + tsc --noEmit
pnpm test    # vitest
pnpm build   # tsup: dist/index.js (ESM) + dist/index.d.ts
```

`pnpm pack --dry-run` lists what would be published (`dist/`, `package.json`, `README.md`).

## Release

Merge to `main` with Conventional Commit messages (`fix:`, `feat:`, `feat!:`). CI
(`.github/workflows/ci.yml`, the platform's reusable library pipeline) runs semantic-release,
which publishes the next version to GitHub Packages and creates the GitHub release. Never
publish by hand and never edit `version` in `package.json`.

## Use it from another project

```ini
# .npmrc
@anchor-lane:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

`NODE_AUTH_TOKEN` is a token with `read:packages` (in GitHub Actions: `secrets.GITHUB_TOKEN`
with `permissions: { packages: read }`). Then `pnpm add @anchor-lane/${{ values.name }}`.

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Public API (everything exported is under semver) |
| `test/` | Vitest |
| `tsup.config.ts` | Build: ESM, type declarations, source maps |
| `.releaserc.json` | semantic-release (do not add `@semantic-release/git`: `main` is protected) |
| `.npmrc` | Maps `@anchor-lane` to GitHub Packages; never put a token here |
