import { Config } from '@backstage/config';
import { randomUUID } from 'node:crypto';
import { ConflictError, InputError } from '@backstage/errors';

/**
 * Marks that say which scaffolder task created a resource. A rollback removes only what carries
 * the mark of its own task, so it cannot delete something that existed before the run.
 */
export const KEYCLOAK_TASK_ATTRIBUTE = 'anchor.task-id';
export const dashboardTaskTag = (taskId: string) => `task:${taskId}`;
/** Repository topic the templates pass to publish:github (`task-${{ context.task.id }}`). */
export const repoTaskTopic = (taskId: string) => `task-${taskId}`.toLowerCase();
export const commitTaskTrailer = (taskId: string) => `Anchor-Task: ${taskId}`;

/** Task IDs named by the trailers of these commits. */
export const commitTasks = (commits: { commit: { message: string } }[]) =>
  commits.flatMap(c =>
    [...c.commit.message.matchAll(/^Anchor-Task: (\S+)$/gm)].map(m => m[1]),
  );

/**
 * "Retry" on a finished task keeps its ID and what its steps remember. Passing the first check twice
 * would let a retry skip creating the repository, or let a rollback remove what an earlier,
 * successful attempt created. So a task passes once.
 */
export async function passOnce(ctx: {
  checkpoint(options: {
    key: string;
    fn: () => Promise<string>;
  }): Promise<string>;
}) {
  const attempt = randomUUID();
  const passedBy = await ctx.checkpoint({
    key: 'preflight.passed',
    fn: async () => attempt,
  });
  if (passedBy !== attempt) {
    throw new ConflictError(
      'This run has already been carried out and cannot be retried. Use "Start over" instead.',
    );
  }
}

/**
 * With task recovery on, Backstage restores the output of finished steps when a task is retried, so
 * the first check would count as passed without running and a rollback could remove a live service.
 */
export function requireNoTaskRecovery(config: Config) {
  if (
    config.getOptionalBoolean('scaffolder.taskRecovery.enabled') ??
    config.getOptionalBoolean('scaffolder.EXPERIMENTAL_recoverTasks')
  ) {
    throw new InputError(
      'scaffolder.taskRecovery must stay off: the rollback of a failed run is not safe with it (ADR 0026)',
    );
  }
}
