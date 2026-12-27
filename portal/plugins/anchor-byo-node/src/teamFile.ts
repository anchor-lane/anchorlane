import { InputError } from '@backstage/errors';
import { Document, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { compileSourceGlob, normaliseRepoUrl, parseRepoUrl } from './repoUrl';

/**
 * Names that a team cannot have. Its apps answer on <team>.<domain> and below, so a team `keycloak` would
 * own the address where everyone signs in. The same list is in infra/platform/byo-team/values.schema.json,
 * and `make lint` compares them.
 */
export const RESERVED_TEAMS = [
  'alertmanager',
  'anchor',
  'anchorlane',
  'api',
  'argocd',
  'auth',
  'build',
  'dev',
  'docs',
  'grafana',
  'keycloak',
  'kyverno',
  'login',
  'loki',
  'platform',
  'portal',
  'prod',
  'prometheus',
  'registry',
  'sso',
  'staging',
  'team-orders',
  'traefik',
  'www',
];
const TEAM = /^(?!byo-)(?!.*--)[a-z]([a-z0-9-]{0,28}[a-z0-9])?$/;
const MEMBER = /^[a-zA-Z0-9]([a-zA-Z0-9._-]{0,61}[a-zA-Z0-9])?$/;
// The same as in infra/platform/byo-team/values.schema.json.
const PATTERN =
  /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._*/-]*)?$/;
const REPO =
  /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?\/[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+$/;
const REGISTRY =
  /^(?=[^/]*[.:])[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?(\/[a-z0-9]+([._-]+[a-z0-9]+)*)*$/;

export function checkTeamName(name: string, reserved: string[] = []): string {
  if (!TEAM.test(name)) {
    throw new InputError(
      'The name must be lowercase letters, digits and single dashes, at most 30 characters, and start with a letter',
    );
  }
  if ([...RESERVED_TEAMS, ...reserved].includes(name)) {
    throw new InputError(`The name ${name} belongs to the platform`);
  }
  return name;
}

/** `ann` for `user:default/ann`. */
export function memberName(ref: string): string {
  const name = ref.replace(/^user:(default\/)?/i, '').replace(/^default\//, '');
  if (!MEMBER.test(name)) throw new InputError(`${ref} is not a user`);
  return name;
}

/** Without a login, and with a lowercase host. */
function clean(address: string): string {
  const m = /^https:\/\/(?:[^/\s]*@)?([^/\s]+)(\/\S*)?$/i.exec(address.trim());
  if (!m) {
    throw new InputError(
      `${address.slice(
        0,
        200,
      )} is not an https address, such as https://gitlab.com/acme`,
    );
  }
  const host = m[1].toLowerCase();
  const name = host.split(':')[0];
  // Nothing inside the cluster or its network: those have no public name.
  if (
    !name.includes('.') ||
    /^[0-9.]+$/.test(name) ||
    /\.(svc|local|localhost|internal|cluster)$|\.svc\./.test(name)
  ) {
    throw new InputError(`${host} is not a public address`);
  }
  return `https://${host}${m[2] ?? ''}`;
}

/**
 * What a user enters as a source: an account or group (all its repositories), or one repository.
 * `https://gitlab.com/acme` becomes `https://gitlab.com/acme/*`.
 */
export function sourcePattern(address: string): string {
  let url = clean(address).replace(/\/+$/, '');
  if (new URL(url).pathname.split('/').filter(Boolean).length === 1)
    url += '/*';
  if (!PATTERN.test(url) || !compileSourceGlob(url)) {
    throw new InputError(
      `${address.slice(
        0,
        200,
      )} is not an account or a repository, such as https://gitlab.com/acme`,
    );
  }
  return url;
}

export function gitopsAddress(address: string): string {
  const url = clean(address).replace(/\/+$/, '');
  if (!REPO.test(url)) {
    throw new InputError(
      `${address.slice(
        0,
        200,
      )} is not a repository, such as https://gitlab.com/acme/gitops`,
    );
  }
  parseRepoUrl(url);
  return url.endsWith('.git') ? url : `${url}.git`;
}

export function registryAddress(address: string): string {
  const registry = address
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/^([^/]+):443(?=\/|$)/, '$1')
    .toLowerCase();
  if (!REGISTRY.test(registry)) {
    throw new InputError(
      `${address.slice(
        0,
        200,
      )} is not a registry, such as ghcr.io/acme or registry.gitlab.com/acme/images`,
    );
  }
  return registry;
}

const unique = (items: string[]) => [...new Set(items)];

export interface TeamSettings {
  name: string;
  description?: string;
  members: string[];
  gitopsRepoURL: string;
  sourcePatterns: string[];
  registries: string[];
}

export function writeTeamFile(team: TeamSettings): string {
  // Argo CD reads YAML 1.1, where a bare `no` is false.
  const file = new Document(
    {
      name: team.name,
      ...(team.description && { description: team.description }),
      members: unique(team.members),
      gitopsRepoURL: team.gitopsRepoURL,
      sourcePatterns: unique(team.sourcePatterns),
      registries: unique(team.registries),
      quota: 'small',
    },
    { compat: 'yaml-1.1' },
  );
  file.commentBefore = ' teams/README.md explains the fields.';
  return file.toString({ lineWidth: 0 });
}

export interface TeamChange {
  description?: string | null;
  gitopsRepoURL?: string | null;
  add?: Partial<Record<TeamList, string[]>>;
  remove?: Partial<Record<TeamList, string[]>>;
}
type TeamList = 'members' | 'sourcePatterns' | 'registries';
const LISTS: Record<TeamList, string> = {
  members: 'Members',
  sourcePatterns: 'Sources',
  registries: 'Registries',
};

/** Changes only what is given, and says what it did. Comments stay. */
export function changeTeamFile(
  text: string,
  change: TeamChange,
): { text: string; done: string[] } {
  const file = parseDocument(text);
  if (file.errors.length > 0 || !isMap(file.contents)) {
    throw new InputError('The file of this team is not valid YAML');
  }
  const done: string[] = [];
  const now = file.toJS();
  if (change.description && change.description !== now.description) {
    const value = file.createNode(change.description);
    value.type = 'QUOTE_DOUBLE';
    file.set('description', value);
    done.push(`Description: \`${change.description.replace(/`/g, "'")}\``);
  }
  if (change.gitopsRepoURL && change.gitopsRepoURL !== now.gitopsRepoURL) {
    file.set('gitopsRepoURL', change.gitopsRepoURL);
    done.push(
      `GitOps repository: \`${now.gitopsRepoURL}\` → \`${change.gitopsRepoURL}\``,
    );
  }
  for (const [list, label] of Object.entries(LISTS) as [TeamList, string][]) {
    const old: string[] = Array.isArray(now[list]) ? now[list].map(String) : [];
    const gone = unique(change.remove?.[list] ?? []);
    const missing = gone.filter(item => !old.includes(item));
    if (missing.length > 0) {
      throw new InputError(
        `${label}: ${missing.join(', ')} is not in the list`,
      );
    }
    const added = unique(change.add?.[list] ?? []).filter(
      item => !old.includes(item),
    );
    if (gone.length === 0 && added.length === 0) continue;
    const next = [...old.filter(item => !gone.includes(item)), ...added];
    if (list === 'sourcePatterns' && next.length === 0) {
      throw new InputError('A team needs at least one source');
    }
    const items = file.createNode(next);
    if (isSeq(items)) {
      for (const item of items.items) {
        if (isScalar(item)) item.type = 'QUOTE_DOUBLE';
      }
    }
    file.set(list, items);
    if (added.length > 0) {
      done.push(`${label} added: ${added.map(a => `\`${a}\``).join(', ')}`);
    }
    if (gone.length > 0) {
      done.push(`${label} removed: ${gone.map(a => `\`${a}\``).join(', ')}`);
    }
  }
  return { text: file.toString({ lineWidth: 0 }), done };
}

export const sameRepo = (a: string, b: string) =>
  normaliseRepoUrl(a) === normaliseRepoUrl(b);
