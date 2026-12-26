# 0026. Roll back a failed service creation

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

A template run creates a GitHub repository, a Keycloak client, a GitOps pull request and a Grafana
dashboard. When a step failed, everything before it stayed. The next attempt then failed because the
repository name was taken, and someone had to clean up by hand.

## Decision

1. **Check first.** `anchor:scaffolder:preflight` is the first step of every template. Before anything is
   created it checks that the repository name is free, that the owner has a Keycloak group, and that the
   service name is unused in Keycloak and in the GitOps repo, open pull requests included.
2. **Undo after a failure.** `anchor:scaffolder:rollback` is the last step, with `if: ${{ failure() }}`. It
   closes the pull request and deletes its branch, then the dashboard, the Keycloak client and the
   repository. If one removal fails it continues with the rest and names what is left.
3. **Only what the run created.** Each step marks what it creates with the task ID, and the rollback
   removes only what carries that mark:

   | Resource | Mark |
   |---|---|
   | Repository | topic `task-<id>` |
   | GitOps branch | commit trailer `Anchor-Task: <id>`, and none from another task |
   | Keycloak client | attribute `anchor.task-id` |
   | Dashboard | tag `task:<id>` |

   Creating a client or a GitOps branch also stops when it carries another task's mark, so two runs
   with the same service name cannot share one. If the GitOps pull request is already merged, nothing
   is removed, because Argo CD is deploying the service.
4. **A task passes the first check once.** Backstage can retry any finished task, also a successful one,
   under the same ID. That retry fails because the repository exists, and the marks match, so a rollback
   would delete a live service. The first check therefore refuses a second pass, and the rollback does
   nothing unless the check passed in the same attempt. Backstage's task recovery would restore the
   check's result without running it, so both actions refuse to run when `scaffolder.taskRecovery` is on.

## Alternatives considered

- **Keep the repository after a failure.** Rejected: the name stays taken, which is the common complaint.
- **Archive and rename it.** Rejected: failed repositories pile up in the organization.
- **Trust the step outputs instead of marks.** Rejected: a publish step that fails halfway has no output,
  and an output does not prove who created the resource.

## Consequences

- The portal deletes repositories without asking. It could already do so: creating repositories needs the
  App permission `Administration: write`, which includes deleting them.
- **Retry** does not work for a run that got past the first check. Use **Start over**.
- A cancelled run, or a portal that stops during a run, is not rolled back: Backstage starts no further
  steps. Remove what is left by hand; the marks show which task made it.
- If GitHub refuses the topic, the repository is not deleted and the run reports it.
- A name with leftovers from an earlier service (a Keycloak client, a GitOps branch) is refused until
  they are deleted. Before, they were reused.
- Every generated repository keeps its `task-<id>` topic.
