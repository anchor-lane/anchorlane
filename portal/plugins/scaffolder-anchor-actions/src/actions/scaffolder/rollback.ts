import { Config } from '@backstage/config';
import { ConflictError, InputError } from '@backstage/errors';
import {
  DefaultGithubCredentialsProvider,
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
  ScmIntegrations,
} from '@backstage/integration';
import {
  createTemplateAction,
  parseRepoUrl,
} from '@backstage/plugin-scaffolder-node';
import {
  readGitopsSettings,
  readGrafanaSettings,
  readKeycloakSettings,
} from '../../config';
import { githubClient, orNotFound } from '../../lib/github';
import { createHttpClient } from '../../lib/http';
import { parseInput, serviceName, ZodImpl } from '../../lib/input';
import { findClient, keycloakAdmin } from '../../lib/keycloak';
import {
  commitTasks,
  dashboardTaskTag,
  KEYCLOAK_TASK_ATTRIBUTE,
  repoTaskTopic,
  requireNoTaskRecovery,
} from '../../lib/ownership';

export const ROLLBACK_ID = 'anchor:scaffolder:rollback';

const inputShape = {
  name: serviceName,
  passed: (z: ZodImpl) =>
    z
      .boolean()
      .nullish()
      .describe(
        "The preflight step's `passed` output. Without it this attempt created nothing, and nothing is removed.",
      ),
  repoUrl: (z: ZodImpl) =>
    z
      .string()
      .min(1)
      .optional()
      .describe(
        'Repository the template set out to create. Leave out when it creates none.',
      ),
  keycloak: (z: ZodImpl) => z.boolean().default(false),
  dashboard: (z: ZodImpl) => z.boolean().default(false),
  dashboardUid: (z: ZodImpl) =>
    z
      .string()
      .nullish()
      .describe('Uid of the dashboard to remove. Default: <name>'),
  env: (z: ZodImpl) =>
    z
      .enum(['dev', 'prod'])
      .optional()
      .describe('When set, undo the GitOps pull request for this environment'),
};

/** Removes what a failed run created. Use it as the last step, with `if: ${{ failure() }}`. */
export function createRollbackAction(options: {
  config: Config;
  integrations?: ScmIntegrationRegistry;
  githubCredentialsProvider?: GithubCredentialsProvider;
}) {
  const { config } = options;
  const integrations =
    options.integrations ?? ScmIntegrations.fromConfig(config);
  const credentialsProvider =
    options.githubCredentialsProvider ??
    DefaultGithubCredentialsProvider.fromIntegrations(integrations);
  const grafana = createHttpClient('Grafana');
  const keycloak = createHttpClient('Keycloak');

  return createTemplateAction({
    id: ROLLBACK_ID,
    description:
      'Undoes a failed run: closes its GitOps pull request, deletes its Grafana dashboard and ' +
      'Keycloak client, and deletes the repository it created. Each is removed only if it ' +
      "carries this task's mark (the repository: the topic task-<task id>). " +
      'Supports dry-run (no calls).',
    supportsDryRun: true,
    schema: { input: inputShape },
    async handler(ctx) {
      const input = parseInput(inputShape, ctx.input);
      if (ctx.isDryRun) {
        ctx.logger.info(`Dry run: would undo a failed run for ${input.name}`);
        return;
      }
      // Not only a shortcut: a retry of a successful task fails in preflight, and its marks match.
      if (input.passed !== true) {
        ctx.logger.info(
          'The first check did not pass, so this attempt created nothing to remove',
        );
        return;
      }
      const taskId = ctx.task?.id;
      if (!taskId) {
        throw new InputError('No task ID, so nothing can be proven to be ours');
      }
      requireNoTaskRecovery(config);
      const { signal } = ctx;
      const failures: string[] = [];
      const attempt = async (what: string, undo: () => Promise<void>) => {
        try {
          await undo();
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          ctx.logger.error(`Could not remove the ${what}: ${reason}`);
          failures.push(what);
        }
      };

      const gitops = () => {
        const settings = readGitopsSettings(config, { allowDefaults: false });
        const target = parseRepoUrl(settings.repoUrl, integrations);
        return { ...settings, ...target, owner: target.owner! };
      };
      const client = (host: string, owner: string, repo: string) =>
        githubClient({
          integrations,
          credentialsProvider,
          host,
          owner,
          repo,
          signal,
        });

      const leftAlone = (what: string) =>
        ctx.logger.warn(`The ${what} is not from this run; left alone`);

      if (input.env) {
        // Once merged, Argo CD deploys the service: removing the rest would break it.
        const { host, owner, repo, defaultBranch } = gitops();
        const octokit = await client(host, owner, repo);
        const merged = await orNotFound(
          octokit.repos.getContent({
            owner,
            repo,
            path: `${input.env}/${input.name}/config.yaml`,
            ref: defaultBranch,
          }),
        );
        if (merged) {
          throw new ConflictError(
            `${input.name} is already in ${input.env} of ${owner}/${repo}, so nothing was removed. Finish or remove the service by hand.`,
          );
        }
      }

      if (input.env) {
        await attempt('GitOps pull request', async () => {
          const { host, owner, repo, defaultBranch } = gitops();
          const octokit = await client(host, owner, repo);
          const branch = `add-${input.name}-${input.env}`;
          const compared = await orNotFound(
            octokit.repos.compareCommits({
              owner,
              repo,
              base: defaultBranch,
              head: branch,
            }),
          );
          // CI may have added an image tag bump, which names no task.
          const tasks = commitTasks(compared?.data.commits ?? []);
          if (tasks.length === 0 || tasks.some(id => id !== taskId)) {
            if (compared) leftAlone(`branch ${branch}`);
            return;
          }
          const { data: pulls } = await octokit.pulls.list({
            owner,
            repo,
            state: 'open',
            head: `${owner}:${branch}`,
          });
          for (const pull of pulls) {
            await octokit.pulls.update({
              owner,
              repo,
              pull_number: pull.number,
              state: 'closed',
            });
          }
          await octokit.git.deleteRef({ owner, repo, ref: `heads/${branch}` });
          ctx.logger.info(
            `Closed the GitOps pull request and deleted ${branch}`,
          );
        });
      }

      if (input.dashboard) {
        await attempt('Grafana dashboard', async () => {
          const { baseUrl, token } = readGrafanaSettings(config);
          const uid = input.dashboardUid ?? input.name;
          const url = `${baseUrl}/api/dashboards/uid/${encodeURIComponent(
            uid,
          )}`;
          const { body } = await grafana<{ dashboard?: { tags?: string[] } }>(
            url,
            { token, signal, allow: [404] },
          );
          if (!body) return;
          if (!body.dashboard?.tags?.includes(dashboardTaskTag(taskId))) {
            leftAlone(`dashboard ${uid}`);
            return;
          }
          await grafana(url, { method: 'DELETE', token, signal });
          ctx.logger.info(`Deleted dashboard ${uid}`);
        });
      }

      if (input.keycloak) {
        await attempt('Keycloak client', async () => {
          const { admin, token } = await keycloakAdmin(
            readKeycloakSettings(config),
            signal,
          );
          const found = await findClient({
            admin,
            token,
            name: input.name,
            signal,
          });
          if (!found) return;
          if (found.attributes?.[KEYCLOAK_TASK_ATTRIBUTE] !== taskId) {
            leftAlone(`Keycloak client ${input.name}`);
            return;
          }
          await keycloak(`${admin}/clients/${found.id}`, {
            method: 'DELETE',
            token,
            signal,
          });
          ctx.logger.info(`Deleted Keycloak client ${input.name}`);
        });
      }

      // Also covers a publish step that failed after GitHub had created the repository.
      const { repoUrl } = input;
      const undoRepository = async (url: string) => {
        const target = parseRepoUrl(url, integrations);
        const { host, owner, repo } = target;
        if (!owner) {
          throw new InputError(`repoUrl ${url} has no owner`);
        }
        const platform = gitops();
        if (
          `${owner}/${repo}`.toLowerCase() ===
          `${platform.owner}/${platform.repo}`.toLowerCase()
        ) {
          throw new InputError('Refusing to delete the GitOps repository');
        }
        const octokit = await client(host, owner, repo);
        const found = await orNotFound(octokit.repos.get({ owner, repo }));
        if (!found) return;
        if (!found.data.topics?.includes(repoTaskTopic(taskId))) {
          // The name was free when the run started, so say that something is there now.
          throw new InputError(
            `${owner}/${repo} exists but has no ${repoTaskTopic(
              taskId,
            )} topic, so it may not be from this run`,
          );
        }
        await octokit.repos.delete({ owner, repo });
        ctx.logger.info(`Deleted repository ${owner}/${repo}`);
      };
      if (repoUrl) await attempt('repository', () => undoRepository(repoUrl));

      if (failures.length > 0) {
        throw new Error(
          `Rollback is incomplete. Check by hand, see the log above: ${failures.join(
            ', ',
          )}`,
        );
      }
      ctx.logger.info('Rollback finished');
    },
  });
}
