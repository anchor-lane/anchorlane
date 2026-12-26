import {
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
} from '@backstage/integration';
import { ByoCluster, ByoTeam } from './teams';

/** The team's token for its GitOps repository. In byo-<team>-build, where none of its apps run. */
export const GITOPS_SECRET = 'gitops-write';
export const buildNamespace = (team: string) => `byo-${team}-build`;

export interface GitLogin {
  username: string;
  password: string;
}

/** The GitHub App's login for this repository, if the App is installed there. */
export async function githubAppLogin(
  url: string,
  integrations: ScmIntegrationRegistry,
  provider: GithubCredentialsProvider,
): Promise<GitLogin | undefined> {
  if (integrations.byUrl(url)?.type !== 'github') return undefined;
  try {
    const { token } = await provider.getCredentials({ url });
    return token ? { username: 'x-access-token', password: token } : undefined;
  } catch {
    // The App is not installed on that account.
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
  return secret?.username && secret.token
    ? { username: secret.username, password: secret.token }
    : undefined;
}
