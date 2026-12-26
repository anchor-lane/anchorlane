import { InputError } from '@backstage/errors';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { JsonObject } from '@backstage/types';
import { envSecretName } from '@internal/plugin-anchor-byo-common';
import {
  checkImage,
  GitopsRepo,
  loginFromDockerConfig,
  pullSecretName,
} from '@internal/plugin-anchor-byo-node';
import { parseInput } from '../../lib/input';
import { passOnce, requireNoTaskRecovery } from '../../lib/ownership';
import { appShape, requireNewApp } from './app';
import { byoContext, ByoActionOptions } from './context';

export const BYO_CHECK_APP_ID = 'anchor:byo:check-app';
const inputShape = { app: appShape };

/** Checks everything that a later step depends on, before anything is created. */
export function createByoCheckAppAction(options: ByoActionOptions) {
  const byo = byoContext(options);
  const secretsInCluster =
    (options.config.getOptionalString('anchor.secrets.store') ??
      'kubernetes') === 'kubernetes';

  return createTemplateAction({
    id: BYO_CHECK_APP_ID,
    description:
      "Checks that a team's own app can be registered: the user is in the team, the team is set " +
      'up, the name is free in its GitOps repository, the image is in one of its registries, ' +
      'exists and can be pulled, and the secret settings are stored. Read-only. Outputs `app` ' +
      'for anchor:byo:add-app. Supports dry-run (checks the input only).',
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        app: z => z.record(z.unknown()).describe('The checked app'),
        namespace: z => z.string().describe('Namespace in dev'),
        passed: z =>
          z
            .boolean()
            .describe(
              'True when this attempt may create things. anchor:scaffolder:rollback needs it.',
            ),
      },
    },
    async handler(ctx) {
      const { app } = parseInput(inputShape, ctx.input);
      byo.requireMember(ctx, app.team);
      const done = () => {
        ctx.output('app', app as unknown as JsonObject);
        ctx.output('namespace', `byo-${app.team}-dev`);
        ctx.output('passed', true);
      };
      if (ctx.isDryRun) {
        ctx.logger.info(`Dry run: would check that ${app.name} can be added`);
        done();
        return;
      }
      requireNoTaskRecovery(options.config);
      const team = await byo.team(app.team);
      const login = await byo.login(team);
      const { branches } = await GitopsRepo.branches(team.gitopsRepoUrl, login);
      await GitopsRepo.open(team.gitopsRepoUrl, login, repo =>
        requireNewApp(app, repo, branches.keys()),
      );

      const { registry, repository, tag } = app.image;
      if (registry && !team.registries.includes(registry)) {
        throw new InputError(`${registry} is not a registry of ${team.name}`);
      }
      if (registry && !repository.startsWith(`${registry}/`)) {
        throw new InputError(`${repository} is not in ${registry}`);
      }
      const pull = registry
        ? loginFromDockerConfig(
            registry,
            (
              await byo.cluster.readSecret(
                `byo-${team.name}-dev`,
                pullSecretName(registry),
              )
            )?.['.dockerconfigjson'],
          )
        : undefined;
      if (registry && !pull) {
        throw new InputError(
          `No login is stored for ${registry}. Enter it in the form.`,
        );
      }
      await checkImage({
        repository,
        tag,
        registries: team.registries,
        login: pull,
        tokenHosts: options.config.getOptional<Record<string, string>>(
          'anchor.byo.registryTokenHosts',
        ),
      });
      ctx.logger.info(`The image ${repository}:${tag} exists`);

      if (secretsInCluster) {
        for (const env of ['dev', 'prod'] as const) {
          const wanted = app[env]?.secretKeys ?? [];
          if (wanted.length === 0) continue;
          const name = envSecretName(app.name);
          const stored = await byo.cluster.readSecret(
            `byo-${team.name}-${env}`,
            name,
          );
          const missing = wanted.filter(key => !(key in (stored ?? {})));
          if (missing.length > 0) {
            throw new InputError(
              `These secret settings are not stored in ${env}: ${missing.join(
                ', ',
              )}. Store them in the form.`,
            );
          }
        }
      }

      await passOnce(ctx);
      done();
      ctx.logger.info(`${app.name} can be added`);
    },
  });
}
