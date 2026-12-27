import { InputError, NotFoundError } from '@backstage/errors';
import {
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
} from '@backstage/integration';
import {
  buildNamespace,
  ByoCluster,
  ByoTeam,
  checkSourceUrl,
  dockerConfig,
  gitHostKind,
  githubAppLogin,
  GitHostKind,
  GITOPS_SECRET,
  GitLogin,
  GitopsRepo,
  loginKey,
  normaliseRepoUrl,
  pullSecretName,
  REGISTRY_LOGINS,
  SOURCE_LOGINS,
  sourceBranches,
  sourceLogin,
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
  .object({
    registry: z.string().min(1).max(256),
    ...loginShape,
    /** Also for builds, which push images. */
    push: z.boolean().optional(),
  })
  .strict();
export const sourceBodySchema = z
  .object({ url: z.string().min(1).max(500) })
  .strict();
export const sourceLoginSchema = z
  .object({ url: z.string().min(1).max(500), ...loginShape })
  .strict();
export type SourceLoginBody = z.infer<typeof sourceLoginSchema>;
export type GitopsLoginBody = z.infer<typeof gitopsLoginSchema>;
export type RegistryLoginBody = z.infer<typeof registryLoginSchema>;

const ENVS = ['dev', 'prod'] as const;

export interface ByoAccess {
  /** The team file, for the form that changes it. */
  team: { description?: string; members: string[]; sources: string[] };
  gitops: {
    url: string;
    host: GitHostKind;
    /** `app`: the GitHub App writes. `token`: the team's stored token. `missing`: one is needed. */
    access: 'app' | 'token' | 'missing';
  };
  /** `push`: a login that builds use to push images. */
  registries: { registry: string; login: boolean; push: boolean }[];
}

export interface SourceAccess {
  url: string;
  /** `none`: public. `stored`: the team's login works. `missing`: a login is needed. */
  login: 'none' | 'stored' | 'missing';
  /** What to correct, when a stored login does not work. */
  problem?: string;
  branches: string[];
  defaultBranch?: string;
}

const MAX_BRANCHES = 500;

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
      /** Replaced in tests. */
      sourceBranches?: typeof sourceBranches;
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
    const push = await cluster.readSecret(
      buildNamespace(name),
      REGISTRY_LOGINS,
    );
    return {
      team: {
        description: team.description,
        members: team.members ?? [],
        // The project also lists the repository of the charts and the team's GitOps repository.
        sources: team.sourceRepos.filter(
          (url, i) => i > 1 || url.includes('*'),
        ),
      },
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
          push: push?.[loginKey(registry)] !== undefined,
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

  /** Whether the portal can read a source repository, and its branches. */
  async source(name: string, input: string): Promise<SourceAccess> {
    const team = await this.team(name);
    const url = checkSourceUrl(input, team);
    const read = this.o.sourceBranches ?? sourceBranches;
    const found = async (login?: GitLogin) => {
      const { branches, defaultBranch } = await read(url, login);
      return {
        url,
        branches: [...branches.keys()].slice(0, MAX_BRANCHES),
        defaultBranch,
      };
    };
    try {
      return { ...(await found()), login: 'none' };
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
    }
    const login = await sourceLogin({
      team: name,
      url,
      cluster: this.o.cluster,
    });
    if (!login) return { url, login: 'missing', branches: [] };
    try {
      return { ...(await found(login)), login: 'stored' };
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      return { url, login: 'missing', problem: e.message, branches: [] };
    }
  }

  /** Stores a login that can read one source repository, for builds and for finding new commits. */
  async putSourceLogin(name: string, body: SourceLoginBody) {
    const team = await this.team(name);
    const url = checkSourceUrl(body.url, team);
    await (this.o.sourceBranches ?? sourceBranches)(url, {
      username: body.username,
      password: body.token,
    });
    const key = loginKey(normaliseRepoUrl(url));
    await this.o.secrets.write({
      namespace: buildNamespace(name),
      name: SOURCE_LOGINS,
      team: name,
      type: 'Opaque',
      values: {
        [`${key}.url`]: url,
        [`${key}.username`]: body.username,
        [`${key}.password`]: body.token,
      },
      keepOthers: true,
    });
  }

  /** Stores a registry login as a pull secret in dev and prod, and for builds if they push there. */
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
    const builds = body.push
      ? await this.o.cluster.readSecret(buildNamespace(name), REGISTRY_LOGINS)
      : undefined;
    for (const env of ENVS) {
      const namespace = `byo-${name}-${env}`;
      const secret = pullSecretName(body.registry);
      if (body.push) {
        // A login that can only read stays: running apps need no more. The old push login goes.
        const old = await this.o.cluster.readSecret(namespace, secret);
        const pull = old?.['.dockerconfigjson'];
        if (pull && pull !== builds?.[loginKey(body.registry)]) continue;
      }
      await this.o.secrets.write({
        namespace,
        name: secret,
        team: name,
        type: 'kubernetes.io/dockerconfigjson',
        values: { '.dockerconfigjson': content },
      });
    }
    if (body.push) {
      await this.o.secrets.write({
        namespace: buildNamespace(name),
        name: REGISTRY_LOGINS,
        team: name,
        type: 'Opaque',
        values: { [loginKey(body.registry)]: content },
        keepOthers: true,
      });
    }
  }
}
