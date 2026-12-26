# 0018. Team tenancy and onboarding

- **Status:** Accepted
- **Date:** 2026-12-21

## Context
Today one AppProject accepts only the Anchorlane org's repos, and one ApplicationSet reads one GitOps
repo ([ADR 0007](0007-service-delivery-gitops-repo.md)). Many teams in one cluster need isolation:
their repos, namespaces, network access and resources must stay separate. A team's GitOps repo may
be on GitHub, GitLab, Bitbucket or another host ([design](../byo/design.md) §2).

## Decision
1. **A team file in the Anchorlane config repo.** `teams/<team>.yaml` holds `name`, `gitopsRepoURL`,
   `sourcePatterns`, `registry` and `quota` (`small`, `medium` or `large`). The config repo defaults to
   this repo's `teams/` folder. A portal action opens a PR, and the platform team merges it.
   Onboarding is gated by review. Files named `*.example.yaml` are ignored. `name` must equal the file
   name. `sourcePatterns` need a literal host and org. `gitopsRepoURL` is unique across teams and has no
   wildcard. `scripts/lib/check-teams.py` checks these in `make lint`.
2. **Per team, Argo CD gets an AppProject `byo-<team>` and an ApplicationSet `<team>-apps` in that
   project.** The project's source repos are the team's patterns, the Anchorlane chart repo and the team's
   GitOps repo. Its destinations are the team's namespaces. Its cluster-scoped whitelist is empty. It
   blacklists NetworkPolicy, ResourceQuota, LimitRange, Role and RoleBinding, so a team cannot remove
   its own default deny or quota, and cannot create RBAC. The `byo-` prefix stops a team file from
   overwriting platform projects such as `default` or `services`. The platform's portal Role comes from
   the `byo-team-<team>` Application in the platform's own project. Application names are
   `<team>--<name>-<env>`, because Argo CD Application names are global. The `--` separator is
   reserved: team names cannot contain it, and the chart fails on a release name that does.
3. **Namespaces `byo-<team>-dev`, `byo-<team>-prod` and `byo-<team>-build`,** each with a ResourceQuota
   and LimitRange. The `byo-` prefix keeps them out of the golden-path `services` project, whose
   `*-dev` glob would otherwise match them. The services project denies `!byo-*` and blacklists
   NetworkPolicy, Role and RoleBinding. Team names cannot start with `byo-`. The namespaces carry
   `Delete=false`, so removing a team file does not delete them. Their data stays until an operator
   removes them.
4. **NetworkPolicy: ingress default deny,** allowing Traefik, monitoring and the same namespace.
   **Egress is open,** so apps can reach their own databases and external services. A second policy,
   `anchor-cnpg-operator`, lets the CloudNativePG operator reach `cnpg.io/cluster` pods on TCP 8000.
   Port 5432 is not opened; a live test on 2026-12-22 showed 8000 is enough.
5. **The GitOps repo is chosen per registration.** On GitHub, GitLab and Bitbucket, Anchorlane opens a PR
   or MR. On other hosts it pushes a branch for the team to merge. Prod changes always go through review.
6. **Repo credentials are per team.** Argo CD repository Secrets are labelled `project: byo-<team>`,
   so only that project can use them (entered through the portal secrets endpoint, ADR 0020).
7. **Portal permissions follow team membership** (Keycloak group).

## Alternatives considered
- **One shared AppProject for all teams.** Simpler to run. Rejected: one team's app could deploy into
  another team's namespace, and one project's credentials would be usable by all.
- **Strict egress (allow-list only).** Stronger isolation. Rejected for now: each brought app has its
  own external dependencies, and an allow-list per app is a separate onboarding step. Revisit once
  apps list their dependencies.
- **Namespace per app.** Finer isolation. Rejected: it multiplies namespaces, quotas and NetworkPolicies
  without a clear gain for a team-sized boundary.

## Consequences
- Onboarding a team needs one PR and one merge by the platform team.
- Egress is open, so a compromised app can reach external hosts. Ingress rules limit what can reach it.
- Each team needs a quota size chosen up front. Changing it is a PR to the team file.
- The per-team chart `infra/platform/byo-team/` and its ApplicationSet become platform code to maintain.
- Egress is open, and the golden-path deny covers only the in-cluster server URL. Another cluster
  registered in Argo CD is not covered by it.

### Security review
A security review of the week-7 code led to fixes in four areas: namespace isolation between the
golden-path and BYO projects (the `byo-` prefix and the `services` deny), team-file validation (the
team name and file name rules, the source pattern rules and the unique GitOps URL), host and ingress
policy (the `<team>.<domain>` rule, the pinned issuer and the `anchor-byo-hosts` policy), and chart
input validation (the reserved names, the denied pull secret, the restricted analysis and the `..`
rule on paths). The secret handling fixes are in [ADR 0017](0017-byo-secrets-intake.md). The
remaining limits are listed in [security](../byo/security.md#known-limits). The CEL policies are not
yet tested on a cluster.
