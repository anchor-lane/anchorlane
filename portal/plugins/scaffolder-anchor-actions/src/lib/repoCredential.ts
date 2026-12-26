import { InputError } from '@backstage/errors';
import { createHash } from 'crypto';

/**
 * Duplicate of normaliseRepoUrl, repoSecretName and parseRepoUrl in anchor-secrets-backend
 * (src/repoUrl.ts); the two plugins share no package. Keep them identical: both test files pin
 * the same fixtures.
 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\s\u0000-\u001f\u007f\\]/;
/** Host names in input URLs. No wildcards: only sourceRepos patterns may contain those. */
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
/** Path segment: unreserved characters and valid percent escapes. */
const SEGMENT = /^(?:[A-Za-z0-9._~+-]|%[0-9A-Fa-f]{2})+$/;
const ENCODED_DOT_SLASH = /%(?:2e|2f|5c)/i;
const SCP_URL = /^git@([^:/@]+):(.+)$/;
const SSH_URL = /^ssh:\/\/([^/@]*)@([^/@]+)(\/.*)$/i;
const HTTPS_URL = /^https:\/\/([^/]+)(\/.*)$/i;
const SSH_REGEX = /^(ssh:\/\/)?([^/:]*?)@[^@]+$/;

/**
 * Port of Argo CD 3.6 `git.NormalizeGitURL` (util/git/git.go): lowercase, SSH URLs (anything
 * `<user>@...`) lose a leading `ssh://` after the scp colon became a slash, one trailing
 * `.git` is removed. A trailing `/` is NOT removed (Argo CD keeps it), so parseRepoUrl rejects
 * URLs that end in one. Go's `url.Parse(..).String()` round trip is the identity for the
 * characters parseRepoUrl allows, and is not reproduced.
 * Duplicate of anchor-secrets-backend/src/repoUrl.ts (the plugins share no package); both test
 * files pin the same URL -> name and accept/reject fixtures.
 */
export function normaliseRepoUrl(input: string): string {
  let t = input.trim().toLowerCase();
  if (SSH_REGEX.test(t) && !t.startsWith('ssh://')) {
    t = `ssh://${t.replace(':', '/')}`;
  }
  if (t.endsWith('.git')) t = t.slice(0, -4);
  return t.startsWith('ssh://') ? t.slice('ssh://'.length) : t;
}

/** `anchor-repo-<team>-<first 10 hex of sha256(Argo CD normalised URL)>` */
export function repoSecretName(team: string, url: string): string {
  const digest = createHash('sha256')
    .update(normaliseRepoUrl(url))
    .digest('hex')
    .slice(0, 10);
  return `anchor-repo-${team}-${digest}`;
}

function checkPath(path: string) {
  // `path` has no leading slash; empty segments (leading, trailing or double slash) are refused.
  if (ENCODED_DOT_SLASH.test(path)) {
    throw new InputError('Invalid repository URL');
  }
  for (const seg of path.split('/')) {
    if (
      seg === '.' ||
      seg === '..' ||
      seg.toLowerCase() === '.git' ||
      !SEGMENT.test(seg)
    ) {
      throw new InputError('Invalid repository URL');
    }
  }
}

function splitHostPort(authority: string): { host: string; port?: string } {
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(authority);
  if (!m || !HOST.test(m[1])) throw new InputError('Invalid repository URL');
  return { host: m[1].toLowerCase(), port: m[2] };
}

/**
 * Validates and classifies a repository URL. Error messages never contain the input,
 * because it may carry credentials. Accepted forms: https://<host>[:port]/<path>,
 * ssh://git@<host>[:port]/<path> and git@<host>:<path>. No other userinfo, no query or
 * fragment, no `.`/`..`/empty path segments, no percent-encoded dots or slashes, no
 * whitespace or control characters, no wildcards in the host.
 */
function parseRepoUrl(url: string): {
  kind: 'https' | 'ssh';
  host: string;
  port?: string;
  normalised: string;
} {
  if (url.length > 2048 || FORBIDDEN_CHARS.test(url)) {
    throw new InputError('Invalid repository URL');
  }
  const bad = () => new InputError('Invalid repository URL');
  const shapes =
    'Repository URL must be https://<host>/<path>, ssh://git@<host>/<path> or git@<host>:<path>';
  let result: { kind: 'https' | 'ssh'; host: string; port?: string };

  if (!url.includes('://')) {
    const m = SCP_URL.exec(url);
    if (!m) {
      if (/^[^:/@]*@/.test(url)) {
        throw new InputError('SSH repository URLs must use the user "git"');
      }
      throw new InputError(shapes);
    }
    if (!HOST.test(m[1])) throw bad();
    checkPath(m[2]);
    result = { kind: 'ssh', host: m[1].toLowerCase() };
  } else if (/^ssh:\/\//i.test(url)) {
    const m = SSH_URL.exec(url);
    if (!m) throw new InputError(shapes);
    if (m[1] !== 'git') {
      throw new InputError('SSH repository URLs must use the user "git"');
    }
    checkPath(m[3].slice(1));
    result = { kind: 'ssh', ...splitHostPort(m[2]) };
  } else if (/^https:\/\//i.test(url)) {
    const m = HTTPS_URL.exec(url);
    if (!m) throw bad();
    if (m[1].includes('@')) {
      throw new InputError('Repository URL must not contain credentials');
    }
    checkPath(m[2].slice(1));
    result = { kind: 'https', ...splitHostPort(m[1]) };
  } else {
    throw new InputError(shapes);
  }
  return { ...result, normalised: normaliseRepoUrl(url) };
}

/** Throws InputError (never quoting the URL) unless the URL is one the portal endpoint accepts. */
export function assertValidRepoUrl(url: string): void {
  parseRepoUrl(url);
}

interface UserLike {
  spec?: { memberOf?: unknown };
  relations?: { type: string; targetRef: string }[];
}

const lc = (s: string) => s.trim().toLowerCase();
export const groupRef = (name: string) =>
  lc(name.includes(':') ? name : `group:default/${name}`);

/**
 * Direct group refs of a catalog User entity: `memberOf` relations plus `spec.memberOf`
 * (bare names are groups in the default namespace). Same rule as anchor-secrets mayWrite.
 */
export function directGroups(user: UserLike | undefined): Set<string> {
  const refs = new Set<string>();
  for (const r of user?.relations ?? []) {
    if (r.type === 'memberOf') refs.add(lc(r.targetRef));
  }
  const spec = user?.spec?.memberOf;
  if (Array.isArray(spec)) {
    for (const g of spec) {
      if (typeof g !== 'string') continue;
      refs.add(
        groupRef(!g.includes(':') && g.includes('/') ? `group:${g}` : g),
      );
    }
  }
  return refs;
}

export function mayWriteTeam(
  user: UserLike | undefined,
  team: string,
  platformGroup: string,
): boolean {
  const refs = directGroups(user);
  return refs.has(groupRef(team)) || refs.has(groupRef(platformGroup));
}
