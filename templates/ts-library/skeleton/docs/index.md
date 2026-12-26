# @anchor-lane/${{ values.name }}

${{ values.description }}

A TypeScript library created from the Anchorlane `ts-library` golden path. Owned by
`${{ values.team }}`, part of the `${{ values.system }}` system. Published to GitHub Packages
(`https://npm.pkg.github.com`) as ESM with type declarations.

## Install

GitHub Packages needs a token even to install, and must know which registry serves the
`@anchor-lane` scope. In the consuming repository's `.npmrc`:

```ini
@anchor-lane:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

- **On a laptop:** export `NODE_AUTH_TOKEN` as a GitHub classic personal access token with only
  the `read:packages` scope (or `gh auth token` after `gh auth refresh -s read:packages`).
- **In GitHub Actions:** give the job `permissions: { packages: read }` and set
  `NODE_AUTH_TOKEN: ${{ '${{' }} secrets.GITHUB_TOKEN }}`. The consuming repository needs read
  access in the package's settings (Manage Actions access) unless it is this repository.

Then:

```sh
pnpm add @anchor-lane/${{ values.name }}
```

```ts
import { toKebabCase } from '@anchor-lane/${{ values.name }}';
```

## Releases

Every push to `main` runs semantic-release, which picks the next version from the commit
messages since the last release (Conventional Commits):

| Commit | Release |
|---|---|
| `fix: ...` | patch (1.2.3 -> 1.2.4) |
| `feat: ...` | minor (1.2.3 -> 1.3.0) |
| `feat!: ...` or a `BREAKING CHANGE:` footer | major (1.2.3 -> 2.0.0) |
| `chore:`, `docs:`, `test:`, `refactor:` ... | none |

It then tags `v<version>`, publishes the package and writes the release notes to a GitHub
release; nothing is committed back to `main`. The version in `package.json` stays
`0.0.0-semantically-released` in git.
