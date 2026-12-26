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
import { JsonObject } from '@backstage/types';
import { Octokit } from '@octokit/rest';
import {
  keycloakPublicSettings,
  issuerUrl,
  readGitopsSettings,
} from '../../config';
import { UpstreamHttpError } from '../../lib/http';
import { commitTasks, commitTaskTrailer } from '../../lib/ownership';
import { parseInput, serviceName, teamName, ZodImpl } from '../../lib/input';
import {
  GitopsEntry,
  readImageTag,
  renderConfigYaml,
  renderValuesYaml,
} from './gitopsFiles';

export const GITOPS_ADD_APP_ID = 'anchor:gitops:add-app';

const inputShape = {
  name: serviceName,
  team: teamName,
  env: (z: ZodImpl) =>
    z
      .enum(['dev', 'prod'])
      .default('dev')
      .describe('Environment folder in the GitOps repo. Default: dev'),
  repoUrl: (z: ZodImpl) =>
    z
      .string()
      .min(1)
      .describe(
        'Service repository in repoUrl form: github.com?owner=<org>&repo=<repo>',
      ),
  chartPath: (z: ZodImpl) =>
    z
      .string()
      .regex(/^[A-Za-z0-9._/-]+$/, 'must be a relative path')
      .refine(p => !p.startsWith('/') && !p.split('/').includes('..'), {
        message: 'must be a relative path inside the repository',
      })
      .optional()
      .describe(
        'Helm chart path in the service repository. Default: charts/<name>',
      ),
  values: (z: ZodImpl) =>
    z
      .record(z.unknown())
      .transform(v => v as JsonObject)
      .optional()
      .describe(
        'Helm values merged over the service-contract defaults (image.repository ' +
          'ghcr.io/<owner>/<name>, image.tag "pending", ingress.host <name>.<env>.<domain>, ' +
          'oidc.issuerUrl, oidc.audience <name>, database.enabled true)',
      ),
  domain: (z: ZodImpl) =>
    z
      .string()
      .regex(/^[a-z0-9.-]+$/, 'must be a DNS domain')
      .default('anchor.localtest.me')
      .describe(
        'Base domain for the default ingress host. Default: anchor.localtest.me',
      ),
};

interface RepoFile {
  content: string;
  sha: string;
}

export function wrapOctokitErrors(octokit: Octokit) {
  octokit.hook.wrap('request', async (request, options) => {
    try {
      return await request(options);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      const url =
        (error as { request?: { url?: string } }).request?.url ??
        String(options.url);
      if (typeof status === 'number') {
        throw new UpstreamHttpError(
          'GitHub',
          String(options.method),
          url,
          status,
        );
      }
      throw error;
    }
  });
  return octokit;
}

export function createGitopsAddAppAction(options: {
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
    id: GITOPS_ADD_APP_ID,
    description:
      'Adds a service to an environment of the GitOps repo (anchor.gitops.repoUrl, ADR 0007): ' +
      'writes <env>/<name>/config.yaml (name, team, repoURL, chartPath, targetRevision) and ' +
      '<env>/<name>/values.yaml (service-contract Helm values merged with `values`) on branch ' +
      'add-<name>-<env> and opens the pull request "Add <name> to <env>", using the GitHub App ' +
      'credentials. Idempotent: if <env>/<name>/config.yaml is already on the default branch ' +
      'nothing is written; an open PR from add-<name>-<env> is updated and reused (an image.tag ' +
      'that CI already bumped on that branch is kept). Outputs: pullRequestUrl (empty when ' +
      'already deployed), branch, alreadyDeployed. Supports dry-run (no GitHub calls).',
    examples: [
      {
        description:
          'Add orders-api to dev. Outputs pullRequestUrl ' +
          '"https://github.com/anchor-lane/gitops/pull/12", branch ' +
          '"add-orders-api-dev", alreadyDeployed false.',
        example: [
          'steps:',
          '  - id: gitops',
          '    name: Add the service to dev',
          '    action: anchor:gitops:add-app',
          '    input:',
          '      name: orders-api',
          '      team: team-orders',
          '      env: dev',
          '      repoUrl: github.com?owner=anchor-lane&repo=orders-api',
          '      values:',
          '        oidc:',
          '          issuerUrl: ${{ steps.keycloak.output.issuerUrl }}',
          '          audience: ${{ steps.keycloak.output.clientId }}',
        ].join('\n'),
      },
    ],
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        pullRequestUrl: z =>
          z
            .string()
            .describe(
              'URL of the GitOps pull request; empty when already deployed',
            ),
        branch: z =>
          z
            .string()
            .describe(
              'Branch holding the entry: add-<name>-<env>, or the default branch',
            ),
        alreadyDeployed: z =>
          z
            .boolean()
            .describe(
              'True when <env>/<name>/config.yaml is already on the default branch',
            ),
      },
    },
    async handler(ctx) {
      const input = parseInput(inputShape, ctx.input);
      const { name, env } = input;

      const service = parseRepoUrl(input.repoUrl, integrations);
      if (!service.owner) {
        throw new InputError(`repoUrl ${input.repoUrl} has no owner`);
      }
      const gitops = readGitopsSettings(config, {
        allowDefaults: !!ctx.isDryRun,
      });
      const target = parseRepoUrl(gitops.repoUrl, integrations);
      if (!target.owner) {
        throw new InputError(
          `anchor.gitops.repoUrl ${gitops.repoUrl} has no owner`,
        );
      }
      const { owner, repo } = { owner: target.owner, repo: target.repo };
      const branch = `add-${name}-${env}`;
      const dir = `${env}/${name}`;
      const configPath = `${dir}/config.yaml`;
      const valuesPath = `${dir}/values.yaml`;

      const entry: GitopsEntry = {
        name,
        team: input.team,
        env,
        owner: service.owner,
        repo: service.repo,
        repoHost: service.host,
        chartPath: input.chartPath ?? `charts/${name}`,
        domain: input.domain,
        issuerUrl: issuerUrl(keycloakPublicSettings(config)),
        values: input.values,
      };

      if (ctx.isDryRun) {
        ctx.logger.info(
          `Dry run: would write ${configPath} and ${valuesPath} to ${owner}/${repo} on ` +
            `branch ${branch} and open "Add ${name} to ${env}"`,
        );
        ctx.logger.info(`${configPath}:\n${renderConfigYaml(entry)}`);
        ctx.logger.info(`${valuesPath}:\n${renderValuesYaml(entry)}`);
        ctx.output(
          'pullRequestUrl',
          `https://${target.host}/${owner}/${repo}/compare/${gitops.defaultBranch}...${branch}`,
        );
        ctx.output('branch', branch);
        ctx.output('alreadyDeployed', false);
        return;
      }

      const integration = integrations.github.byHost(target.host);
      if (!integration) {
        throw new InputError(
          `No GitHub integration for ${target.host} (integrations.github in the portal config)`,
        );
      }
      const { token } = await credentialsProvider.getCredentials({
        url: `https://${target.host}/${owner}/${repo}`,
      });
      if (!token) {
        throw new InputError(
          `No GitHub credentials for ${target.host}/${owner}/${repo}; ` +
            'install the Anchorlane GitHub App on that org (integrations.github[].apps)',
        );
      }
      const octokit = wrapOctokitErrors(
        new Octokit({
          auth: token,
          baseUrl: integration.config.apiBaseUrl,
          request: { signal: ctx.signal },
        }),
      );

      const getFile = async (
        path: string,
        ref: string,
      ): Promise<RepoFile | undefined> => {
        try {
          const { data } = await octokit.repos.getContent({
            owner,
            repo,
            path,
            ref,
          });
          if (
            Array.isArray(data) ||
            data.type !== 'file' ||
            !('content' in data)
          ) {
            throw new InputError(`${path} in ${owner}/${repo} is not a file`);
          }
          return {
            content: Buffer.from(data.content, 'base64').toString('utf8'),
            sha: data.sha,
          };
        } catch (error) {
          if (error instanceof UpstreamHttpError && error.status === 404)
            return undefined;
          throw error;
        }
      };
      const getBranchSha = async (ref: string) => {
        try {
          const { data } = await octokit.git.getRef({
            owner,
            repo,
            ref: `heads/${ref}`,
          });
          return data.object.sha;
        } catch (error) {
          if (error instanceof UpstreamHttpError && error.status === 404)
            return undefined;
          throw error;
        }
      };

      // 1. Already on the default branch: deployed (or being deployed) by Argo CD.
      if (await getFile(configPath, gitops.defaultBranch)) {
        ctx.logger.info(
          `${configPath} is already on ${gitops.defaultBranch} of ${owner}/${repo}; nothing to do`,
        );
        ctx.output('pullRequestUrl', '');
        ctx.output('branch', gitops.defaultBranch);
        ctx.output('alreadyDeployed', true);
        return;
      }

      // 2. Reuse an open PR from add-<name>-<env>, else prepare the branch.
      const { data: openPulls } = await octokit.pulls.list({
        owner,
        repo,
        state: 'open',
        head: `${owner}:${branch}`,
        per_page: 1,
      });
      const openPull = openPulls[0];

      let branchSha = await getBranchSha(branch);
      if (branchSha) {
        const { data: ahead } = await octokit.repos.compareCommits({
          owner,
          repo,
          base: gitops.defaultBranch,
          head: branch,
        });
        if (commitTasks(ahead.commits).some(id => id !== ctx.task?.id)) {
          throw new ConflictError(
            `Branch ${branch} in ${owner}/${repo} belongs to another service creation`,
          );
        }
      }
      const isNewBranch = !branchSha;
      if (!branchSha) {
        const baseSha = await getBranchSha(gitops.defaultBranch);
        if (!baseSha) {
          throw new InputError(
            `Default branch ${gitops.defaultBranch} not found in ${owner}/${repo}`,
          );
        }
        branchSha = baseSha;
      }

      // 3. Write both files in one commit, only if they changed.
      const [currentConfig, currentValues] = await Promise.all([
        isNewBranch ? undefined : getFile(configPath, branch),
        isNewBranch ? undefined : getFile(valuesPath, branch),
      ]);
      entry.currentImageTag = readImageTag(currentValues?.content);
      const configYaml = renderConfigYaml(entry);
      const valuesYaml = renderValuesYaml(entry);

      if (
        currentConfig?.content === configYaml &&
        currentValues?.content === valuesYaml
      ) {
        ctx.logger.info(
          `Branch ${branch} already has the current ${dir} files`,
        );
      } else {
        const { data: headCommit } = await octokit.git.getCommit({
          owner,
          repo,
          commit_sha: branchSha,
        });
        const { data: tree } = await octokit.git.createTree({
          owner,
          repo,
          base_tree: headCommit.tree.sha,
          tree: [
            {
              path: configPath,
              mode: '100644',
              type: 'blob',
              content: configYaml,
            },
            {
              path: valuesPath,
              mode: '100644',
              type: 'blob',
              content: valuesYaml,
            },
          ],
        });
        const { data: commit } = await octokit.git.createCommit({
          owner,
          repo,
          message: [
            `feat(${env}): add ${name}`,
            ...(ctx.task?.id ? ['', commitTaskTrailer(ctx.task.id)] : []),
          ].join('\n'),
          tree: tree.sha,
          parents: [branchSha],
        });
        // Created only now, so that a branch never exists without the commit that names its task.
        if (isNewBranch) {
          await octokit.git.createRef({
            owner,
            repo,
            ref: `refs/heads/${branch}`,
            sha: commit.sha,
          });
        } else {
          await octokit.git.updateRef({
            owner,
            repo,
            ref: `heads/${branch}`,
            sha: commit.sha,
          });
        }
        ctx.logger.info(
          `Committed ${configPath} and ${valuesPath} to ${branch}`,
        );
      }

      // 4. The pull request.
      let pullRequestUrl: string;
      if (openPull) {
        pullRequestUrl = openPull.html_url;
        ctx.logger.info(`Reusing open pull request ${pullRequestUrl}`);
      } else {
        const template = ctx.templateInfo?.entityRef?.split('/').pop();
        const origin = template
          ? `, created from the \`${template}\` golden path`
          : '';
        const { data: created } = await octokit.pulls.create({
          owner,
          repo,
          title: `Add ${name} to ${env}`,
          head: branch,
          base: gitops.defaultBranch,
          body: [
            `Deploys \`${name}\` to the \`${env}\` environment (namespace \`${input.team}-${env}\`)${origin}.`,
            '',
            "The image tag stays `pending` until the service's first CI run on `main` bumps it " +
              'on this branch (while this PR is open) or on the default branch.',
            '',
            `Opened by \`${GITOPS_ADD_APP_ID}\`.`,
          ].join('\n'),
        });
        pullRequestUrl = created.html_url;
        ctx.logger.info(`Opened pull request ${pullRequestUrl}`);
      }

      ctx.output('pullRequestUrl', pullRequestUrl);
      ctx.output('branch', branch);
      ctx.output('alreadyDeployed', false);
    },
  });
}
