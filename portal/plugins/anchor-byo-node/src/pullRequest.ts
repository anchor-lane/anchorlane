import { ScmIntegrationRegistry } from '@backstage/integration';
import { GitLogin } from './credentials';

export type GitHostKind = 'github' | 'gitlab' | 'bitbucket' | 'other';

/** `other` hosts get a pushed branch and no pull request. */
export function gitHostKind(
  url: string,
  integrations: ScmIntegrationRegistry,
): GitHostKind {
  const type = integrations.byUrl(url)?.type;
  if (type === 'github' || type === 'gitlab') return type;
  return type === 'bitbucketCloud' ? 'bitbucket' : 'other';
}

const HOST_NAMES = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
} as const;

/** Usernames that Bitbucket accepts with any access or API token. Its API takes these as a bearer. */
const BITBUCKET_TOKEN_USERS = ['x-token-auth', 'x-bitbucket-api-token-auth'];

/** Path of the repository on its host, without the leading slash and `.git`. */
export const repoPath = (url: string) =>
  new URL(url).pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');

/**
 * Opens a pull request (a merge request on GitLab) and returns its address. Undefined on hosts
 * without a known API: there the team merges the branch itself.
 */
export async function openPullRequest(options: {
  url: string;
  login: GitLogin;
  integrations: ScmIntegrationRegistry;
  branch: string;
  base: string;
  title: string;
  body: string;
}): Promise<string | undefined> {
  const { url, login, integrations, branch, base, title, body } = options;
  const kind = gitHostKind(url, integrations);
  if (kind === 'other') return undefined;
  const { host } = new URL(url);
  const repo = repoPath(url);
  let authorization = `Bearer ${login.password}`;
  let endpoint: string;
  let json: unknown;
  let address: (answer: any) => unknown;
  if (kind === 'github') {
    const api =
      integrations.github.byHost(host)?.config.apiBaseUrl ??
      'https://api.github.com';
    endpoint = `${api}/repos/${repo}/pulls`;
    json = { title, body, head: branch, base };
    address = a => a.html_url;
  } else if (kind === 'gitlab') {
    const api =
      integrations.gitlab.byHost(host)?.config.apiBaseUrl ??
      `https://${host}/api/v4`;
    endpoint = `${api}/projects/${encodeURIComponent(repo)}/merge_requests`;
    json = {
      title,
      description: body,
      source_branch: branch,
      target_branch: base,
      remove_source_branch: true,
    };
    address = a => a.web_url;
  } else {
    const api =
      integrations.bitbucketCloud.byHost(host)?.config.apiBaseUrl ??
      'https://api.bitbucket.org/2.0';
    if (!BITBUCKET_TOKEN_USERS.includes(login.username)) {
      const basic = Buffer.from(`${login.username}:${login.password}`);
      authorization = `Basic ${basic.toString('base64')}`;
    }
    endpoint = `${api}/repositories/${repo}/pullrequests`;
    json = {
      title,
      description: body,
      source: { branch: { name: branch } },
      destination: { branch: { name: base } },
      close_source_branch: true,
    };
    address = a => a.links?.html?.href;
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization,
    },
    body: JSON.stringify(json),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(
      `${HOST_NAMES[kind]} did not open the pull request (HTTP ${
        response.status
      })${
        response.status === 401 || response.status === 403
          ? '. The token may lack the right to open one.'
          : ''
      }`,
    );
  }
  const found = address(await response.json());
  if (typeof found !== 'string' || !found.startsWith('https://')) {
    throw new Error(`${HOST_NAMES[kind]} gave no pull request address`);
  }
  return found;
}
