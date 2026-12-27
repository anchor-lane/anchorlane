import { Config } from '@backstage/config';
import { InputError, NotAllowedError, NotFoundError } from '@backstage/errors';
import {
  DefaultGithubCredentialsProvider,
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
  ScmIntegrations,
} from '@backstage/integration';
import {
  envSecretName,
  matchRegistry,
} from '@internal/plugin-anchor-byo-common';
import {
  buildNamespace,
  ByoCluster,
  ByoTeam,
  checkBuildConfig,
  checkImage,
  checkPush,
  gitopsLogin,
  GitopsRepo,
  KubernetesByoCluster,
  loginFromDockerConfig,
  loginKey,
  openPullRequest,
  pullSecretName,
  REGISTRY_LOGINS,
  sourceBranches,
  sourceLogin,
} from '@internal/plugin-anchor-byo-node';
import { commitTaskTrailer } from '../../lib/ownership';
import { mayWriteTeam } from '../../lib/repoCredential';
import { AppEnv, buildConfig, ByoApp } from './app';

export interface ByoActionOptions {
  config: Config;
  integrations?: ScmIntegrationRegistry;
  githubCredentialsProvider?: GithubCredentialsProvider;
  cluster?: ByoCluster;
}

export const readDomain = (config: Config) =>
  config.getOptionalString('anchor.domain') ?? 'anchor.localtest.me';

/** What the actions for a team's own apps share: who may act, the team, and its Git login. */
export function byoContext(options: ByoActionOptions) {
  const { config } = options;
  const integrations =
    options.integrations ?? ScmIntegrations.fromConfig(config);
  const githubCredentialsProvider =
    options.githubCredentialsProvider ??
    DefaultGithubCredentialsProvider.fromIntegrations(integrations);
  const cluster = options.cluster ?? new KubernetesByoCluster();
  const tokenHosts = config.getOptional<Record<string, string>>(
    'anchor.byo.registryTokenHosts',
  );

  return {
    integrations,
    cluster,
    domain: readDomain(config),

    /** The user who started the task must be in the team, or in the platform group. */
    requireMember(
      ctx: {
        isDryRun?: boolean;
        user?: { ref?: string; entity?: Parameters<typeof mayWriteTeam>[0] };
      },
      team: string,
    ) {
      const platformGroup =
        config.getOptionalString('anchor.secrets.platformGroup') ?? 'platform';
      if (ctx.isDryRun && !ctx.user?.ref) return;
      if (
        !ctx.user?.entity ||
        !mayWriteTeam(ctx.user.entity, team, platformGroup)
      ) {
        throw new NotAllowedError(`You are not a member of team ${team}`);
      }
    },

    async team(name: string): Promise<ByoTeam> {
      const team = await cluster.getTeam(name);
      if (!team) {
        throw new NotFoundError(
          `Team ${name} is not set up to bring its own apps. Ask the platform team to add teams/${name}.yaml.`,
        );
      }
      if (!team.gitopsRepoUrl.startsWith('https://')) {
        throw new InputError(
          `The portal can write to a GitOps repository only over https. Ask the platform team to change the address in teams/${name}.yaml.`,
        );
      }
      return team;
    },

    async login(team: ByoTeam) {
      const login = await gitopsLogin({
        team,
        cluster,
        integrations,
        githubCredentialsProvider,
      });
      if (!login) {
        throw new InputError(
          `The portal has no login for the GitOps repository of team ${team.name}. Enter a token in the form.`,
        );
      }
      return login;
    },

    /** Login of one of the team's registries, if one is stored. */
    async registryLogin(team: ByoTeam, registry: string) {
      const secret = await cluster.readSecret(
        `byo-${team.name}-dev`,
        pullSecretName(registry),
      );
      return loginFromDockerConfig(registry, secret?.['.dockerconfigjson']);
    },

    async checkReadyImage(team: ByoTeam, image: NonNullable<ByoApp['image']>) {
      const { registry, repository, tag } = image;
      if (registry && !team.registries.includes(registry)) {
        throw new InputError(`${registry} is not a registry of ${team.name}`);
      }
      if (registry && !repository.startsWith(`${registry}/`)) {
        throw new InputError(`${repository} is not in ${registry}`);
      }
      const pull = registry && (await this.registryLogin(team, registry));
      if (registry && !pull) {
        throw new InputError(
          `No login is stored for ${registry}. Enter it in the form.`,
        );
      }
      await this.checkImage({
        repository,
        tag,
        registries: team.registries,
        login: pull || undefined,
      });
    },

    /** The source can be read, and the image can be pushed. */
    async checkBuild(team: ByoTeam, app: ByoApp) {
      const build = app.build!;
      const { source } = checkBuildConfig(buildConfig(app, 'dev'), team);
      if (app.prod) checkBuildConfig(buildConfig(app, 'prod'), team);
      if (matchRegistry(build.image, [build.registry]) !== build.registry) {
        throw new InputError(`${build.image} is not in ${build.registry}`);
      }
      const { branches } = await sourceBranches(
        source.repo,
        await sourceLogin({ team: team.name, url: source.repo, cluster }),
      );
      if (!branches.has(source.branch)) {
        throw new InputError(`${source.repo} has no branch ${source.branch}`);
      }
      const stored = await cluster.readSecret(
        buildNamespace(team.name),
        REGISTRY_LOGINS,
      );
      const login = loginFromDockerConfig(
        build.registry,
        stored?.[loginKey(build.registry)],
      );
      if (!login) {
        throw new InputError(
          `No login that can push is stored for ${build.registry}. Enter it in the form.`,
        );
      }
      await checkPush({
        repository: build.image,
        registries: team.registries,
        login,
        tokenHosts,
      });
    },

    checkImage: (image: Parameters<typeof checkImage>[0]) =>
      checkImage({
        ...image,
        tokenHosts,
      }),

    /**
     * Names of the settings in the app's Secret, after checking that `wanted` are there. Undefined
     * where the portal cannot see them (cloud mode).
     */
    async secretKeys(
      team: ByoTeam,
      name: string,
      env: AppEnv,
      wanted: string[],
    ) {
      const store = config.getOptionalString('anchor.secrets.store');
      if ((store ?? 'kubernetes') !== 'kubernetes') return undefined;
      const stored = await cluster.readSecret(
        `byo-${team.name}-${env}`,
        envSecretName(name),
      );
      const keys = Object.keys(stored ?? {});
      const missing = wanted.filter(key => !keys.includes(key));
      if (missing.length > 0) {
        throw new InputError(
          `These secret settings are not stored in ${env}: ${missing.join(
            ', ',
          )}. Store them in the form.`,
        );
      }
      return keys;
    },

    /**
     * Pushes a branch and opens a pull request where the host has them. Returns its address. If it
     * cannot be opened, the branch is deleted again, so that the form can be sent once more.
     */
    async propose(
      ctx: {
        logger: { info(m: string): unknown; error(m: string): unknown };
        task?: { id?: string };
      },
      repo: GitopsRepo,
      change: {
        branch: string;
        files: Record<string, string>;
        commit: string;
        title: string;
        body: string;
      },
    ): Promise<string | undefined> {
      const { branch, files, commit, title, body } = change;
      const trailer = ctx.task?.id ? ['', commitTaskTrailer(ctx.task.id)] : [];
      await repo.pushBranch({
        branch,
        files,
        message: [commit, ...trailer].join('\n'),
      });
      ctx.logger.info(`Pushed the branch ${branch}`);
      try {
        const address = await openPullRequest({
          url: repo.url,
          login: repo.login!,
          integrations,
          branch,
          base: repo.defaultBranch,
          title,
          body,
        });
        if (address) ctx.logger.info(`Opened ${address}`);
        return address;
      } catch (error) {
        await repo.deleteBranch(branch).then(
          () => ctx.logger.info(`Deleted the branch ${branch} again`),
          () =>
            ctx.logger.error(
              `Could not delete the branch ${branch}. Delete it before you try again.`,
            ),
        );
        throw error;
      }
    },
  };
}
