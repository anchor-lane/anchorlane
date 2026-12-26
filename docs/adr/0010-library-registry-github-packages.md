# 0010. ts-library publishes to GitHub Packages

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
The `ts-library` template needs a private npm registry (design: "package published to the private
npm registry with semantic-release"). Service CI runs on GitHub-hosted runners, which cannot reach
the local kind cluster, so a registry inside the cluster could only receive packages in cloud mode
or through a self-hosted runner.

## Decision
Libraries publish to GitHub Packages, `https://npm.pkg.github.com`, under the org scope
`@anchor-lane`.
- Package name `@anchor-lane/<name>`, `publishConfig.registry` set to GitHub Packages, and the
  repo's `.npmrc` maps the scope to it.
- Releases come from semantic-release on `main` (Conventional Commits), which writes the version,
  the changelog, a git tag and a GitHub release.
- Generated repos call a second reusable workflow, `.github/workflows/reusable-library-ci.yml` in
  this repo (inputs `node-version`; pull requests: install, lint, test, build; push to `main`:
  semantic-release). It publishes with the workflow's own `GITHUB_TOKEN` (`packages: write`,
  `contents: write`), so no org secret is needed.
- Consumers add `@anchor-lane:registry=https://npm.pkg.github.com` and a token with
  `read:packages`. In GitHub Actions the package grants the consuming repo access, and the job's
  `GITHUB_TOKEN` (`packages: read`) is enough.

## Alternatives considered
- **Verdaccio in the cluster:** fully as code, but GitHub-hosted CI cannot publish to it on kind.
- **npmjs.com:** easiest to install from, but not private, and needs an npm org and token.

## Consequences
- GitHub Packages requires authentication to install even public packages; templates document
  the `.npmrc` line and the token.
- Library CI and service CI stay separate workflows with separate version tags.
