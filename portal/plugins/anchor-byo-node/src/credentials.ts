import { createHash } from 'crypto';
import { ServiceUnavailableError } from '@backstage/errors';
import {
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
} from '@backstage/integration';
import { GitopsRepo } from './gitopsRepo';
import { normaliseRepoUrl } from './repoUrl';
import { ByoCluster, ByoTeam } from './teams';

/** The team's token for its GitOps repository. In byo-<team>-build, where none of its apps run. */
export const GITOPS_SECRET = 'gitops-write';
export const buildNamespace = (team: string) => `byo-${team}-build`;

/**
 * Logins for builds, one Secret each in byo-<team>-build, with a key per address (loginKey). Fixed
 * names, so that the portal's rights can name them.
 */
export const SOURCE_LOGINS = 'source-logins';
export const REGISTRY_LOGINS = 'registry-logins';
export const loginKey = (address: string) =>
  createHash('sha256').update(address).digest('hex').slice(0, 16);

export interface GitLogin {
  username: string;
  password: string;
}

/**
 * The GitHub App's login for this repository, if it may push there. Backstage may answer with the
 * token of another installation (publicAccess), which can only read public repositories.
 */
export async function githubAppLogin(
  url: string,
  integrations: ScmIntegrationRegistry,
  provider: GithubCredentialsProvider,
  /** Replaced in tests. */
  canPush: (url: string, login: GitLogin) => Promise<void> = (u, l) =>
    GitopsRepo.requirePush(u, l),
): Promise<GitLogin | undefined> {
  if (integrations.byUrl(url)?.type !== 'github') return undefined;
  try {
    const { token } = await provider.getCredentials({ url });
    if (!token) return undefined;
    const login = { username: 'x-access-token', password: token };
    await canPush(url, login);
    return login;
  } catch (e) {
    if (e instanceof ServiceUnavailableError) throw e;
    // The App is not installed there, or may only read.
    return undefined;
  }
}

/** Login that can write to the team's GitOps repository; undefined when the team must enter one. */
export async function gitopsLogin(options: {
  team: ByoTeam;
  cluster: ByoCluster;
  integrations: ScmIntegrationRegistry;
  githubCredentialsProvider: GithubCredentialsProvider;
}): Promise<GitLogin | undefined> {
  const { team, cluster, integrations, githubCredentialsProvider } = options;
  const app = await githubAppLogin(
    team.gitopsRepoUrl,
    integrations,
    githubCredentialsProvider,
  );
  if (app) return app;
  const secret = await cluster.readSecret(
    buildNamespace(team.name),
    GITOPS_SECRET,
  );
  // For this address only: the team may have moved to another host since.
  return secret?.username &&
    secret.token &&
    secret.url &&
    normaliseRepoUrl(secret.url) === normaliseRepoUrl(team.gitopsRepoUrl)
    ? { username: secret.username, password: secret.token }
    : undefined;
}

/**
 * The team's login for a source repository. Undefined for a public one.
 * The team's logins are stored for one exact address, so they cannot be sent anywhere else.
 */
export async function sourceLogin(options: {
  team: string;
  url: string;
  cluster: ByoCluster;
}): Promise<GitLogin | undefined> {
  const { team, url, cluster } = options;
  const stored = await cluster.readSecret(buildNamespace(team), SOURCE_LOGINS);
  const key = loginKey(normaliseRepoUrl(url));
  const username = stored?.[`${key}.username`];
  const password = stored?.[`${key}.password`];
  return username && password ? { username, password } : undefined;
}
