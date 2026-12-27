import { createHash } from 'crypto';
import { InputError } from '@backstage/errors';

export type RepoUrlKind = 'https' | 'ssh';

export interface ParsedRepoUrl {
  kind: RepoUrlKind;
  /** Lowercase host name, without port. */
  host: string;
  port?: string;
  /** Argo CD's `NormalizeGitURL` form (lowercase, no `ssh://`, no trailing `.git`). */
  normalised: string;
}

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
 * Mirrored in scaffolder-anchor-actions (lib/repoCredential.ts); both test files pin the same cases.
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
export function parseRepoUrl(url: string): ParsedRepoUrl {
  if (url.length > 2048 || FORBIDDEN_CHARS.test(url)) {
    throw new InputError('Invalid repository URL');
  }
  const bad = () => new InputError('Invalid repository URL');
  const shapes =
    'Repository URL must be https://<host>/<path>, ssh://git@<host>/<path> or git@<host>:<path>';
  let result: Omit<ParsedRepoUrl, 'normalised'>;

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

/**
 * Compiles a gobwas/glob pattern the way Argo CD uses it for sourceRepos (separator `/`):
 * `*` any characters except `/`, `**` any characters, `?` one character except `/`.
 * Alternation `{a,b}`, classes `[...]` and escapes are not supported: they return undefined,
 * which callers treat as "fail closed" (an allow pattern matches nothing, a deny pattern
 * denies everything).
 */
export function compileSourceGlob(pattern: string): RegExp | undefined {
  let body = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '{' || c === '[' || c === '\\') return undefined;
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        while (pattern[i + 1] === '*') i++;
        body += '.*';
      } else {
        body += '[^/]*';
      }
    } else if (c === '?') {
      body += '[^/]';
    } else {
      body += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${body}$`, 's');
}

/**
 * Port of AppProject.IsSourcePermitted (Argo CD 3.6): every entry is normalised with
 * normaliseRepoUrl (a `!` prefix marks a deny entry); a deny entry that matches the URL
 * rejects it, and otherwise any matching allow entry permits it. As in Argo CD, a project with
 * only deny entries permits every URL they do not match.
 */
export function matchesSourceRepos(
  normalisedUrl: string,
  sourceRepos: string[],
): boolean {
  let anyMatched = false;
  for (const raw of sourceRepos) {
    const deny = raw.startsWith('!');
    const pattern = normaliseRepoUrl(deny ? raw.slice(1) : raw);
    const glob = pattern === '*' && !deny ? /^/ : compileSourceGlob(pattern);
    if (deny) {
      if (!glob || glob.test(normalisedUrl)) return false;
      anyMatched = true;
    } else if (glob?.test(normalisedUrl)) {
      anyMatched = true;
    }
  }
  return anyMatched;
}

/**
 * True if `ssh_known_hosts` (known_hosts format) has an entry for the host. Hashed entries
 * (`|1|...`) cannot be matched and count as unknown.
 */
export function hostInKnownHosts(
  knownHosts: string,
  host: string,
  port?: string,
): boolean {
  const wanted = host.toLowerCase();
  for (const line of knownHosts.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const first = t.split(/\s+/)[0].replace(/^@\S+$/, '');
    for (const entry of first.split(',')) {
      const bracket = /^\[(.+)\]:(\d+)$/.exec(entry);
      const h = (bracket ? bracket[1] : entry).toLowerCase();
      const p = bracket ? bracket[2] : undefined;
      if (h === wanted && (p ?? '22') === (port ?? '22')) return true;
    }
  }
  return false;
}
