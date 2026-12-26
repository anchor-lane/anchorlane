# 0013. Release models: trunk, git tags and release branches

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
ADR 0012 promotes a commit of `main` to prod: CI publishes and signs images only for pushes to
the default branch, and `promote.yml` takes a commit SHA. Many teams release differently: they
name releases with git tags (`v1.4.0`, GitHub Releases), or keep release branches
(`release/1.4`) to patch an older version while `main` moves on. The deploy side already copes,
because prod pins chart and image to one commit, not to a branch. What ties teams to `main` is
which pushes get a signed image and what `promote` accepts.

## Decision
`ci-v2.2` supports three release models in the same pair of callers, with trunk as the default:
- **Trunk:** unchanged. A push to `main` publishes a signed image and deploys it to dev; the
  promotion pull request is the release.
- **Git tags:** `promote` takes a `ref` input (tag, branch or commit of the service repo) and
  resolves it to the commit SHA. Publishing a GitHub release runs `promote` for its tag. The PR
  title and commit name the release (`Promote product v1.4.0 (42c8b2c) to prod`). No extra
  build: the tagged commit's image was built on `main` or a release branch.
- **Release branches:** a push to a branch matching `release-branches` (default `release/*`)
  publishes and signs an image like `main` does, but does not deploy it to dev: dev keeps
  following `main`. That image reaches prod only through `promote`.

Prod accepts only images signed by a CI run on the default branch or a branch matching
`source-branches` (default `release/*`): `promote` checks the branch recorded in the signing
certificate (`cosign verify --certificate-github-workflow-ref`). Image tags become immutable: CI
never overwrites an existing `<sha>` tag (a commit on both `main` and a release branch, or a
re-run); it signs the existing digest again.

## Alternatives considered
- **Per-environment branches in gitops** (prod follows a `prod` branch): conflicts with
  the folder per environment layout (ADR 0007) and branches drift between merges.
- **Build again on tag pushes:** a second image for a commit that already has a tested one;
  the tag only names a commit, so resolving it is enough.
- **Kyverno check of the source branch:** possible (certificate extension), but admission
  would then need to know each team's branch names. The promotion step is the gate; Kyverno
  keeps checking the signer (ADR 0011).
- **A template form option per model:** all three work in the same callers, so nothing to choose
  at creation time.

## Consequences
- Hotfixes from a release branch can reach prod without running in dev. `promote` warns when the
  promoted commit is not the one in dev, and the promotion PR stays the gate.
- `promote` finds the signing branch by trying the default branch and each existing branch
  matching `source-branches`, so a release branch deleted before its promotion can no longer be
  promoted from.
- Service repos move to `ci-v2.2` by updating both callers (`ref` replaces `tag`; `tag` still
  works). Existing repos stay on `ci-v2.1` until then.
