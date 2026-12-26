import { InputError } from '@backstage/errors';
import {
  GithubCredentialsProvider,
  ScmIntegrationRegistry,
} from '@backstage/integration';
import { Octokit } from '@octokit/rest';
import { wrapOctokitErrors } from '../actions/gitops/addApp';
import { UpstreamHttpError } from './http';

/** An Octokit with the GitHub App's credentials for one repository. */
export async function githubClient(options: {
  integrations: ScmIntegrationRegistry;
  credentialsProvider: GithubCredentialsProvider;
  host: string;
  owner: string;
  repo: string;
  signal?: AbortSignal;
}) {
  const { integrations, credentialsProvider, host, owner, repo, signal } =
    options;
  const integration = integrations.github.byHost(host);
  if (!integration) {
    throw new InputError(
      `No GitHub integration for ${host} (integrations.github in the portal config)`,
    );
  }
  const { token } = await credentialsProvider.getCredentials({
    url: `https://${host}/${owner}/${repo}`,
  });
  if (!token) {
    throw new InputError(
      `No GitHub credentials for ${host}/${owner}/${repo}; install the Anchorlane GitHub App on that org`,
    );
  }
  return wrapOctokitErrors(
    new Octokit({
      auth: token,
      baseUrl: integration.config.apiBaseUrl,
      request: { signal },
    }),
  );
}

export const isNotFound = (error: unknown) =>
  error instanceof UpstreamHttpError && error.status === 404;

/** Resolves to undefined when GitHub answers 404. */
export async function orNotFound<T>(
  request: Promise<T>,
): Promise<T | undefined> {
  try {
    return await request;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}
