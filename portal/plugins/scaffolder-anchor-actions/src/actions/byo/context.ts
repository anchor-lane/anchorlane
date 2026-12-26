import { Config } from '@backstage/config';
import { InputError, NotAllowedError, NotFoundError } from '@backstage/errors';
import {
  DefaultGithubCredentialsProvider,
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
  ScmIntegrations,
} from '@backstage/integration';
import {
  ByoCluster,
  ByoTeam,
  gitopsLogin,
  KubernetesByoCluster,
} from '@internal/plugin-anchor-byo-node';
import { mayWriteTeam } from '../../lib/repoCredential';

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
  };
}
