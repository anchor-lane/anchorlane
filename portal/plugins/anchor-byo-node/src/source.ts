import { InputError } from '@backstage/errors';
import { GitLogin } from './credentials';
import { GitopsRepo } from './gitopsRepo';
import { matchesSourceRepos, normaliseRepoUrl, parseRepoUrl } from './repoUrl';
import { ByoTeam } from './teams';

/**
 * Address of a source repository that this team may use. GitHub, GitLab and Bitbucket redirect the
 * address without `.git`, and a build follows no redirects.
 */
export function checkSourceUrl(url: string, team: ByoTeam): string {
  const parsed = parseRepoUrl(url);
  if (parsed.kind !== 'https') {
    throw new InputError('Enter the https address of the repository');
  }
  if (!matchesSourceRepos(parsed.normalised, team.sourceRepos)) {
    throw new InputError(
      `This repository is not on the list of team ${team.name}. Ask the platform team to add it to sourcePatterns in teams/${team.name}.yaml.`,
    );
  }
  if (parsed.normalised === normaliseRepoUrl(team.gitopsRepoUrl)) {
    // Every deployment is a commit there, which would be built and deployed again.
    throw new InputError(
      'This is the GitOps repository. Keep the code of the app in another one.',
    );
  }
  return /^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\//i.test(url) &&
    !url.endsWith('.git')
    ? `${url}.git`
    : url;
}

/** Branches of a source repository. Says which login is missing or wrong. */
export async function sourceBranches(url: string, login?: GitLogin) {
  try {
    return await GitopsRepo.branches(url, login);
  } catch (e) {
    if (['NotAllowedError', 'InputError'].includes((e as Error)?.name)) {
      throw new InputError(
        login
          ? `The Git host refused the stored login for ${url}`
          : `${url} is private or does not exist. If it is private, enter a login that can read it.`,
      );
    }
    throw e;
  }
}
