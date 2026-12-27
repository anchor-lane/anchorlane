import { InputError } from '@backstage/errors';
import {
  matchRegistry,
  mustBeSecret,
} from '@internal/plugin-anchor-byo-common';
import YAML from 'yaml';
import { matchesSourceRepos, parseRepoUrl } from './repoUrl';
import { ByoTeam } from './teams';

/** `dev/<app>/build.yaml` in the team's GitOps repository: how Anchorlane builds the app. */
export interface BuildConfig {
  source: {
    /** https address of the repository, without a login. */
    repo: string;
    branch: string;
    /** Folder of the app in the repository. */
    folder: string;
  };
  kind: 'service' | 'frontend';
  /** Repository of the image in one of the team's registries, without a tag. */
  image: string;
  /**
   * Values for the build in this environment, such as VITE_API_URL. They are public in a frontend, so
   * names that look like secrets are refused.
   */
  env: Record<string, string>;
}

const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/+-]{1,200}$/;
const FOLDER =
  /^(\.|(?!.*(^|\/)\.{1,2}(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*)$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_]{0,100}$/;
export const MAX_BUILD_FILE = 16 * 1024;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Checks a build configuration against what the team may use. Says what to change. */
export function checkBuildConfig(value: unknown, team: ByoTeam): BuildConfig {
  const file = record(value);
  const source = record(file.source);
  const fail = (message: string): never => {
    throw new InputError(message);
  };
  const repo = typeof source.repo === 'string' ? source.repo : '';
  let parsed;
  try {
    parsed = parseRepoUrl(repo);
  } catch {
    return fail('source.repo must be the https address of a repository');
  }
  if (parsed.kind !== 'https') {
    return fail('source.repo must be the https address of a repository');
  }
  if (!matchesSourceRepos(parsed.normalised, team.sourceRepos)) {
    return fail(
      `${repo} is not on the list of team ${team.name}. Ask the platform team to add it to sourcePatterns in teams/${team.name}.yaml.`,
    );
  }
  const { branch = 'main', folder = '.' } = source;
  if (typeof branch !== 'string' || !BRANCH.test(branch)) {
    return fail('source.branch is not a branch name');
  }
  if (typeof folder !== 'string' || !FOLDER.test(folder)) {
    return fail('source.folder must be a folder in the repository');
  }
  const { kind, image } = file;
  if (kind !== 'service' && kind !== 'frontend') {
    return fail('kind must be service or frontend');
  }
  if (typeof image !== 'string' || !matchRegistry(image, team.registries)) {
    return fail(
      `image is not in a registry of this team. Allowed: ${
        team.registries.join(', ') || 'none'
      }`,
    );
  }
  const env: Record<string, string> = {};
  const entries = Object.entries(record(file.env));
  if (entries.length > 100) return fail('env has more than 100 values');
  for (const [key, raw] of entries) {
    const text = ['string', 'number', 'boolean'].includes(typeof raw)
      ? String(raw)
      : undefined;
    if (!KEY.test(key) || text === undefined || /[\r\n\0]/.test(text)) {
      return fail(
        `env.${key.slice(0, 100)} must be a name with one line of text`,
      );
    }
    // Argo Workflows would replace this with something else.
    if (text.includes('{{')) return fail(`env.${key} must not contain {{`);
    if (mustBeSecret(key, text)) {
      return fail(
        `env.${key} looks like a secret. Values of a build are public.`,
      );
    }
    env[key] = text;
  }
  return { source: { repo, branch, folder }, kind, image, env };
}

export function readBuildFile(text: string, team: ByoTeam): BuildConfig {
  let value: unknown;
  try {
    // No aliases and no check for equal keys: both can take very long.
    value = YAML.parse(text, { maxAliasCount: 0, uniqueKeys: false });
  } catch {
    throw new InputError('it is not one valid YAML document');
  }
  return checkBuildConfig(value, team);
}

export const writeBuildFile = (config: BuildConfig) =>
  '# How Anchorlane builds this app. A new commit on the branch starts a build.\n' +
  YAML.stringify(
    {
      ...config,
      env: Object.keys(config.env).length > 0 ? config.env : undefined,
    },
    { lineWidth: 0 },
  );
