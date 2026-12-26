import { InputError, NotFoundError } from '@backstage/errors';
import {
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
} from '@backstage/integration';
import {
  buildNamespace,
  ByoCluster,
  ByoTeam,
  dockerConfig,
  gitHostKind,
  githubAppLogin,
  GitHostKind,
  GITOPS_SECRET,
  GitLogin,
  GitopsRepo,
  pullSecretName,
} from '@internal/plugin-anchor-byo-node';
import { z } from 'zod';
import { RepoCredentialService } from './repoCredentials';
import { KubernetesSecretStore } from './stores/kubernetes';

const printable = (field: string, max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    // eslint-disable-next-line no-control-regex
    .refine(s => !/[\u0000-\u001f\u007f]/.test(s), {
      message: `${field} must not contain control characters`,
    });

const loginShape = {
  // A colon would end the name in HTTP basic authentication.
  username: printable('username', 256).refine(s => !s.includes(':'), {
    message: 'username must not contain ":"',
  }),
  token: printable('token', 4096),
};
export const gitopsLoginSchema = z.object(loginShape).strict();
export const registryLoginSchema = z
  .object({ registry: z.string().min(1).max(256), ...loginShape })
  .strict();
export type GitopsLoginBody = z.infer<typeof gitopsLoginSchema>;
export type RegistryLoginBody = z.infer<typeof registryLoginSchema>;

const ENVS = ['dev', 'prod'] as const;

export interface ByoAccess {
  gitops: {
    url: string;
    host: GitHostKind;
    /** `app`: the GitHub App writes. `token`: the team's stored token. `missing`: one is needed. */
    access: 'app' | 'token' | 'missing';
  };
  registries: { registry: string; login: boolean }[];
}

/** What a team may use, and the logins it entered for its GitOps repository and registries. */
export class ByoAccessService {
  constructor(
    private readonly o: {
      cluster: ByoCluster;
      secrets: Pick<KubernetesSecretStore, 'write' | 'status'>;
      repoCredentials: Pick<RepoCredentialService, 'put'>;
      integrations: ScmIntegrationRegistry;
      githubCredentialsProvider: GithubCredentialsProvider;
      /** Replaced in tests. */
      checkGitLogin?: (
        url: string,
        login: { username: string; password: string },
      ) => Promise<unknown>;
    },
  ) {}

  private readonly checkPush = async (url: string, login: GitLogin) => {
    await (this.o.checkGitLogin ?? GitopsRepo.requirePush)(url, login);
  };

  private async team(name: string): Promise<ByoTeam> {
    const team = await this.o.cluster.getTeam(name);
    if (!team) {
      throw new NotFoundError(
        `Team ${name} is not set up to bring its own apps. Ask the platform team to add teams/${name}.yaml.`,
      );
    }
    return team;
  }

  async status(name: string): Promise<ByoAccess> {
    const { cluster, secrets, integrations, githubCredentialsProvider } =
      this.o;
    const team = await this.team(name);
    const app = await githubAppLogin(
      team.gitopsRepoUrl,
      integrations,
      githubCredentialsProvider,
      this.checkPush,
    );
    let access: ByoAccess['gitops']['access'] = 'app';
    if (!app) {
      const stored = await cluster.readSecret(
        buildNamespace(name),
        GITOPS_SECRET,
      );
      access = stored ? 'token' : 'missing';
    }
    return {
      gitops: {
        url: team.gitopsRepoUrl,
        host: gitHostKind(team.gitopsRepoUrl, integrations),
        access,
      },
      registries: await Promise.all(
        team.registries.map(async registry => ({
          registry,
          login: (
            await secrets.status({
              namespace: `byo-${name}-dev`,
              name: pullSecretName(registry),
            })
          ).exists,
        })),
      ),
    };
  }

  /** Stores the login for the team's GitOps repository: for the portal to write, for Argo CD to read. */
  async putGitopsLogin(name: string, body: GitopsLoginBody, user: string) {
    const team = await this.team(name);
    if (!team.gitopsRepoUrl.startsWith('https://')) {
      throw new InputError(
        'The portal can write to a GitOps repository only over https. Ask the platform team to change the address.',
      );
    }
    await this.checkPush(team.gitopsRepoUrl, {
      username: body.username,
      password: body.token,
    });
    await this.o.repoCredentials.put(
      name,
      { url: team.gitopsRepoUrl, ...body },
      user,
    );
    await this.o.secrets.write({
      namespace: buildNamespace(name),
      name: GITOPS_SECRET,
      team: name,
      type: 'Opaque',
      values: { username: body.username, token: body.token },
    });
  }

  /** Stores a registry login as a pull secret in dev and prod. */
  async putRegistryLogin(name: string, body: RegistryLoginBody) {
    const team = await this.team(name);
    if (!team.registries.includes(body.registry)) {
      throw new InputError(
        `This registry is not on the list of team ${name}. Allowed: ${
          team.registries.join(', ') || 'none'
        }`,
      );
    }
    const content = dockerConfig(body.registry, {
      username: body.username,
      password: body.token,
    });
    for (const env of ENVS) {
      await this.o.secrets.write({
        namespace: `byo-${name}-${env}`,
        name: pullSecretName(body.registry),
        team: name,
        type: 'kubernetes.io/dockerconfigjson',
        values: { '.dockerconfigjson': content },
      });
    }
  }
}
