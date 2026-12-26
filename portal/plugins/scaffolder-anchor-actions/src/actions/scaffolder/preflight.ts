import { randomUUID } from 'node:crypto';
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
  readAllowedOwners,
  readGitopsSettings,
  readKeycloakSettings,
} from '../../config';
import { githubClient, orNotFound } from '../../lib/github';
import { parseInput, serviceName, teamName, ZodImpl } from '../../lib/input';
import { findClient, keycloakAdmin, requireGroup } from '../../lib/keycloak';
import { requireNoTaskRecovery } from '../../lib/ownership';

export const PREFLIGHT_ID = 'anchor:scaffolder:preflight';

const inputShape = {
  name: serviceName,
  repoUrl: (z: ZodImpl) =>
    z
      .string()
      .min(1)
      .describe('Repository that the template is going to create'),
  team: (z: ZodImpl) =>
    teamName(z)
      .optional()
      .describe('Owning team; when set, its Keycloak group must exist'),
  env: (z: ZodImpl) =>
    z
      .enum(['dev', 'prod'])
      .optional()
      .describe(
        'When set, <name> must not already be in this environment of the GitOps repo',
      ),
};

/** Names GitHub keeps as they are; it rewrites others, and then nothing finds the repository. */
const REPO_NAME_PATTERN = /^(?!\.{1,2}$)(?!.*\.git$)[A-Za-z0-9._-]{1,100}$/;

/** Fails before anything is created when a later step is bound to fail. */
export function createPreflightAction(options: {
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

  return createTemplateAction({
    id: PREFLIGHT_ID,
    description:
      'Checks, before anything is created, that the repository is in an allowed organization ' +
      '(anchor.repositories.allowedOwners) and its name is free, that the owning ' +
      'team has a Keycloak group (when team is set) and that the service is not already ' +
      'deployed (when env is set). Read-only. Supports dry-run (no calls).',
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        passed: z =>
          z
            .boolean()
            .describe(
              'True when this attempt may create things. anchor:scaffolder:rollback needs it.',
            ),
      },
    },
    async handler(ctx) {
      const input = parseInput(inputShape, ctx.input);
      if (ctx.isDryRun) {
        ctx.logger.info(
          `Dry run: would check that ${input.name} can be created`,
        );
        ctx.output('passed', true);
        return;
      }
      requireNoTaskRecovery(config);
      const { signal } = ctx;
      const target = parseRepoUrl(input.repoUrl, integrations);
      if (!target.owner) {
        throw new InputError(`repoUrl ${input.repoUrl} has no owner`);
      }
      const gitops = readGitopsSettings(config, { allowDefaults: false });
      const g = parseRepoUrl(gitops.repoUrl, integrations);
      const allowedOwners = readAllowedOwners(config, g.owner);
      if (
        !allowedOwners.some(
          allowed => allowed.toLowerCase() === target.owner!.toLowerCase(),
        )
      ) {
        throw new InputError(
          `Repositories can only be created in ${allowedOwners.join(
            ', ',
          )}, not in ${target.owner}`,
        );
      }
      if (!REPO_NAME_PATTERN.test(target.repo)) {
        throw new InputError(
          `${target.repo} is not a valid repository name: use letters, digits, ".", "_" and "-"`,
        );
      }

      if (input.team) {
        const settings = readKeycloakSettings(config);
        const { admin, token } = await keycloakAdmin(settings, signal);
        await requireGroup({
          settings,
          admin,
          token,
          team: input.team,
          signal,
        });
        // Also keeps the platform's own clients (portal, argocd, grafana) out of reach.
        if (await findClient({ admin, token, name: input.name, signal })) {
          throw new ConflictError(
            `Keycloak already has a client named ${input.name}. Choose another service name, or delete the client if it is a leftover.`,
          );
        }
      }

      const client = async (owner: string, repo: string, host: string) =>
        githubClient({
          integrations,
          credentialsProvider,
          host,
          owner,
          repo,
          signal,
        });

      const { host, owner, repo } = target;
      const octokit = await client(owner, repo, host);
      if (await orNotFound(octokit.repos.get({ owner, repo }))) {
        throw new ConflictError(
          `Repository ${owner}/${repo} already exists. Choose another repository name, or delete it first.`,
        );
      }

      if (input.env) {
        const gitopsClient = await client(g.owner!, g.repo, g.host);
        const path = `${input.env}/${input.name}/config.yaml`;
        const entry = await orNotFound(
          gitopsClient.repos.getContent({
            owner: g.owner!,
            repo: g.repo,
            path,
            ref: gitops.defaultBranch,
          }),
        );
        if (entry) {
          throw new ConflictError(
            `A service named ${input.name} is already deployed to ${input.env} (${g.owner}/${g.repo}). Choose another name.`,
          );
        }
        const branch = `add-${input.name}-${input.env}`;
        const pending = await orNotFound(
          gitopsClient.git.getRef({
            owner: g.owner!,
            repo: g.repo,
            ref: `heads/${branch}`,
          }),
        );
        if (pending) {
          throw new ConflictError(
            `${g.owner}/${g.repo} already has a branch ${branch}: ${input.name} is waiting for its pull request. Merge or close it and delete the branch, or choose another service name.`,
          );
        }
      }

      // "Retry" on a finished task keeps its ID and what its steps remember. Passing twice would let
      // a retry skip creating the repository, or let a rollback remove what an earlier, successful
      // attempt created. So a task passes once.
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
      ctx.output('passed', true);
      ctx.logger.info(`${input.name} can be created`);
    },
  });
}
