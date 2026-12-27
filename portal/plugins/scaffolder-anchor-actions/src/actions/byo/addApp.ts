import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { envSecretName } from '@internal/plugin-anchor-byo-common';
import { GitopsRepo } from '@internal/plugin-anchor-byo-node';
import { parseInput } from '../../lib/input';
import {
  appBranch,
  appHost,
  appShape,
  buildByoFiles,
  ByoApp,
  requireNewApp,
} from './app';
import { byoContext, ByoActionOptions } from './context';

export const BYO_ADD_APP_ID = 'anchor:byo:add-app';
const inputShape = { app: appShape };

function pullRequestBody(app: ByoApp, host: string) {
  const secret = (env: 'dev' | 'prod') => {
    const keys = app[env]?.secretKeys ?? [];
    return keys.length > 0
      ? [
          `- Secret \`${envSecretName(
            app.name,
          )}\` in \`${env}\`, already stored: ${keys
            .map(k => `\`${k}\``)
            .join(', ')}`,
        ]
      : [];
  };
  return [
    app.build
      ? `Adds **${app.name}** of team ${app.team}. Anchorlane builds it from the branch \`${app.build.source.branch}\` of ${app.build.source.repo}.`
      : `Adds **${app.name}** of team ${
          app.team
        }, from the ready-made image \`${app.image!.repository}:${
          app.image!.tag
        }\`.`,
    '',
    app.build
      ? `**Merging this starts the first build.** Anchorlane then commits the version to this repository, which deploys it to dev: https://${host}. Every new commit in the source does the same.`
      : `**Merging this deploys it to dev:** https://${host}`,
    '',
    app.build
      ? '- `build.yaml` says how it is built'
      : '- `config.yaml` makes Argo CD deploy the folder',
    '- `values.yaml` holds the settings that are not secret',
    '- `catalog-info.yaml` is its page in the portal',
    ...(app.prod
      ? ['- `prod/` holds the settings for prod, which is **not** deployed yet']
      : []),
    ...secret('dev'),
    ...secret('prod'),
    '',
    'Opened by the Anchorlane portal.',
  ].join('\n');
}

/** Proposes a team's own app in the team's GitOps repository. */
export function createByoAddAppAction(options: ByoActionOptions) {
  const byo = byoContext(options);

  return createTemplateAction({
    id: BYO_ADD_APP_ID,
    description:
      "Proposes a team's own app in the team's GitOps repository: pushes the branch add-<name> " +
      'with dev/<name>/{config,values,catalog-info}.yaml, and prod/<name>/values.yaml when prod ' +
      'settings are given. Opens a pull request on GitHub, GitLab and Bitbucket; on other hosts ' +
      'the team merges the branch. Refuses a name that exists. If the pull request cannot be ' +
      'opened, the branch is deleted again. Supports dry-run (shows the files).',
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        branch: z => z.string().describe('The pushed branch'),
        pullRequestUrl: z =>
          z
            .string()
            .describe('Address of the pull request; empty on other hosts'),
        appUrl: z => z.string().describe('Where dev answers once it is merged'),
        nextStep: z => z.string().describe('What the team does now'),
      },
    },
    async handler(ctx) {
      const { app } = parseInput(inputShape, ctx.input);
      byo.requireMember(ctx, app.team);
      const files = buildByoFiles(app, byo.domain);
      const branch = appBranch(app);
      const host = appHost(app, 'dev', byo.domain);
      ctx.output('branch', branch);
      ctx.output('appUrl', `https://${host}`);
      if (ctx.isDryRun) {
        for (const [path, content] of Object.entries(files)) {
          ctx.logger.info(`${path}:\n${content}`);
        }
        ctx.output('pullRequestUrl', '');
        ctx.output('nextStep', `Dry run: would push the branch ${branch}.`);
        return;
      }
      const team = await byo.team(app.team);
      const login = await byo.login(team);
      const url = team.gitopsRepoUrl;
      const { branches } = await GitopsRepo.branches(url, login);

      const pullRequestUrl = await GitopsRepo.open(url, login, async repo => {
        await requireNewApp(app, repo, branches.keys());
        return byo.propose(ctx, repo, {
          branch,
          files,
          commit: `feat(dev): add ${app.name}`,
          title: `Add ${app.name} to dev`,
          body: pullRequestBody(app, host),
        });
      });
      ctx.output('pullRequestUrl', pullRequestUrl ?? '');
      const what = pullRequestUrl
        ? 'the pull request'
        : `the branch ${branch} in ${url}`;
      ctx.output(
        'nextStep',
        app.build
          ? `Merge ${what} to start the first build.`
          : `Merge ${what} to deploy the app to dev.`,
      );
    },
  });
}
