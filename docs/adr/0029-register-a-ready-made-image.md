# 0029. Register an app from a ready-made image

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

In week 8 a team registers an app whose image already exists ([design](../byo/design.md),
[ADR 0015](0015-byo-apps-and-tiered-contract.md)). The design left some points open: where the
app's catalog entry lives, which images are allowed, what happens in prod before signing exists
(week 11), how a new version is deployed, and where alerts go.

## Decision

1. **The catalog entry lives in the team's GitOps repo,** next to the app's values and in the same
   pull request. This replaces the "Anchorlane-side catalog file" in ADR 0015. Anchorlane still never
   writes to a source repo. The portal accepts an entry from a team's GitOps repo only when that team
   owns it.
2. **Images may come from public and private registries,** but the form accepts only the registries
   in `teams/<team>.yaml`. The registry login goes through the secrets endpoint and becomes a pull
   secret. The portal can then check that an image exists without calling an address that a user typed.
   The cluster doesn't enforce the list until signing arrives in week 11.
3. **Any Git host.** A pull request on GitHub, GitLab and Bitbucket, a pushed branch elsewhere. GitHub
   uses the GitHub App. For other hosts the team enters a token for its GitOps repo only; it is kept in
   `byo-<team>-build`, where none of the team's apps run.
4. **Only dev is deployed.** The form also takes the prod settings. Secrets go to `byo-<team>-prod`,
   and plain values to `prod/<app>/values.yaml` without the `config.yaml` that would deploy them.
   Promotion adds that file (week 11).
5. **Updates are pull requests in the team's GitOps repo.** They come from an "Update app" form or
   from a script in the team's own pipeline. They change only the given fields, so edits made by hand
   stay.
6. **Monitoring needs nothing from the app.** Requests come from Traefik, health from a blackbox probe,
   the rest from Kubernetes. One set of alert rules covers all teams, instead of one per team.
7. **Alerts show in Grafana and send no messages.** Alertmanager stays off. It needs memory, and every
   team would need an address to send to.

## Alternatives considered

- **Catalog entries in the Anchorlane repo.** Every app would need a second pull request and a second
  approval, and app entries would mix with the project's own code.
- **Any image from anywhere.** The portal couldn't check an image safely, and a typing mistake could
  run a stranger's image.
- **Enforce registries in the cluster now.** Safer, but signing replaces most of it in week 11.
- **Deploy to prod from the form.** The image would be neither scanned nor signed.
- **Watch registries for new versions** (Argo CD Image Updater). Another component with its own registry
  logins.

## Consequences

- One merge by the team deploys the app and makes its page appear.
- A team can still point its GitOps repo at another registry, or add `config.yaml` for prod, by hand.
  Both are known limits until week 11.
- The probe exporter requests any URL it is given, so a NetworkPolicy allows only the monitoring
  namespace to call it.
- Nobody is told about an alert who doesn't open Grafana.
- The lite profile has the probe, the metrics and the alerts, but no logs.
