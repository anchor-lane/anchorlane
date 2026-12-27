import { InputError } from '@backstage/errors';
import {
  matchRegistry,
  parseImageName,
} from '@internal/plugin-anchor-byo-common';
import { createHash } from 'crypto';

export interface RegistryLogin {
  username: string;
  password: string;
}

const DOCKER_HUB = 'docker.io';
/** The key Docker and Kubernetes use for a registry's login. */
const dockerConfigKey = (host: string) =>
  host === DOCKER_HUB ? 'https://index.docker.io/v1/' : host;
/** Registries whose login service has another host. The platform can add more in the config. */
const TOKEN_HOSTS: Record<string, string> = {
  [DOCKER_HUB]: 'auth.docker.io',
  'registry.gitlab.com': 'gitlab.com',
};
const MAX_TOKEN_ANSWER = 64 * 1024;
const hostOf = (registry: string) => registry.split('/')[0];

/** Pull secret of one entry in the team's registry list. */
export const pullSecretName = (registry: string) =>
  `registry-${createHash('sha256')
    .update(registry)
    .digest('hex')
    .slice(0, 10)}`;

/** Content of a kubernetes.io/dockerconfigjson Secret. */
export function dockerConfig(registry: string, login: RegistryLogin): string {
  const auth = Buffer.from(`${login.username}:${login.password}`);
  return JSON.stringify({
    auths: {
      [dockerConfigKey(hostOf(registry))]: {
        ...login,
        auth: auth.toString('base64'),
      },
    },
  });
}

export function loginFromDockerConfig(
  registry: string,
  content: string | undefined,
): RegistryLogin | undefined {
  if (!content) return undefined;
  try {
    const entry = JSON.parse(content).auths[dockerConfigKey(hostOf(registry))];
    return typeof entry.username === 'string' &&
      typeof entry.password === 'string'
      ? { username: entry.username, password: entry.password }
      : undefined;
  } catch {
    return undefined;
  }
}

const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

const call = (url: string, init: RequestInit = {}) =>
  fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });

/** Text of an answer; undefined when it is longer than `maxBytes`. */
async function readUpTo(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => {}); // not awaited: the other side may never finish
      return undefined;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Answers a registry's `WWW-Authenticate` header with an `Authorization` header. */
async function authorize(
  challenge: string,
  path: string,
  tokenHost: string,
  login?: RegistryLogin,
  actions = 'pull',
): Promise<string | undefined> {
  const basic =
    login &&
    `Basic ${Buffer.from(`${login.username}:${login.password}`).toString(
      'base64',
    )}`;
  if (/^basic/i.test(challenge)) return basic;
  if (!/^bearer/i.test(challenge)) return undefined;
  const fields = Object.fromEntries(
    [...challenge.matchAll(/([a-z]+)="([^"]*)"/gi)].map(m => [
      m[1].toLowerCase(),
      m[2],
    ]),
  );
  if (!fields.realm?.startsWith('https://')) return undefined;
  const url = new URL(fields.realm);
  // The registry names this address, so it must not decide alone who gets the login.
  if (url.host !== tokenHost) {
    throw new InputError(
      `The registry sends logins to ${url.host}, which the portal does not know. The platform team can allow it with anchor.byo.registryTokenHosts.`,
    );
  }
  if (fields.service) url.searchParams.set('service', fields.service);
  url.searchParams.set('scope', `repository:${path}:${actions}`);
  const response = await call(url.href, {
    headers: basic ? { authorization: basic } : {},
  });
  if (!response.ok) return undefined;
  const text = await readUpTo(response, MAX_TOKEN_ANSWER);
  if (text === undefined) return undefined;
  const answer = JSON.parse(text) as { token?: string; access_token?: string };
  const token = answer.token ?? answer.access_token;
  return token ? `Bearer ${token}` : undefined;
}

/**
 * Checks that an image exists and can be pulled with this login. The registry must be on the
 * team's list, so the portal never calls an address that a user typed.
 */
export async function checkImage(options: {
  repository: string;
  tag: string;
  registries: string[];
  login?: RegistryLogin;
  /** Host of the login service, by registry host, where it is not the registry itself. */
  tokenHosts?: Record<string, string>;
}): Promise<void> {
  const { repository, tag, registries, login, tokenHosts } = options;
  const image = parseImageName(repository);
  if (!image || !matchRegistry(repository, registries)) {
    throw new InputError(
      `${repository} is not in a registry of this team. Allowed: ${
        registries.join(', ') || 'none'
      }`,
    );
  }
  const api = image.host === DOCKER_HUB ? 'registry-1.docker.io' : image.host;
  const url = `https://${api}/v2/${image.path}/manifests/${encodeURIComponent(
    tag,
  )}`;
  const headers: Record<string, string> = { accept: MANIFEST_TYPES };
  let response: Response;
  try {
    response = await call(url, { method: 'HEAD', headers });
    if (response.status === 401) {
      const authorization = await authorize(
        response.headers.get('www-authenticate') ?? '',
        image.path,
        tokenHosts?.[image.host] ?? TOKEN_HOSTS[image.host] ?? api,
        login,
      );
      if (authorization) {
        response = await call(url, {
          method: 'HEAD',
          headers: { ...headers, authorization },
        });
      }
    }
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new Error(`The registry ${image.host} cannot be reached`);
  }
  if (response.ok) return;
  if ([401, 403].includes(response.status)) {
    throw new InputError(
      login
        ? `The registry login was refused for ${repository}, or the image does not exist`
        : `${repository} is private or does not exist. If it is private, enter the registry login.`,
    );
  }
  if (response.status === 404) {
    throw new InputError(`${repository}:${tag} does not exist`);
  }
  throw new Error(`${image.host} answered with HTTP ${response.status}`);
}

/** Checks that this login may push an image. Starts an upload and cancels it: nothing is stored. */
export async function checkPush(options: {
  repository: string;
  registries: string[];
  login: RegistryLogin;
  tokenHosts?: Record<string, string>;
}): Promise<void> {
  const { repository, registries, login, tokenHosts } = options;
  const image = parseImageName(repository);
  if (!image || !matchRegistry(repository, registries)) {
    throw new InputError(
      `${repository} is not in a registry of this team. Allowed: ${
        registries.join(', ') || 'none'
      }`,
    );
  }
  const api = image.host === DOCKER_HUB ? 'registry-1.docker.io' : image.host;
  const url = `https://${api}/v2/${image.path}/blobs/uploads/`;
  const headers: Record<string, string> = { 'content-length': '0' };
  let response: Response;
  try {
    response = await call(url, { method: 'POST', headers });
    if (response.status === 401) {
      const authorization = await authorize(
        response.headers.get('www-authenticate') ?? '',
        image.path,
        tokenHosts?.[image.host] ?? TOKEN_HOSTS[image.host] ?? api,
        login,
        'pull,push',
      );
      if (authorization) {
        headers.authorization = authorization;
        response = await call(url, { method: 'POST', headers });
      }
    }
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new Error(`The registry ${image.host} cannot be reached`);
  }
  if (response.status !== 202) {
    if ([401, 403, 404].includes(response.status)) {
      throw new InputError(
        `The registry login may not push ${repository}. Enter one that can read and write.`,
      );
    }
    throw new Error(`${image.host} answered with HTTP ${response.status}`);
  }
  const upload = response.headers.get('location');
  const address = upload && new URL(upload, url);
  if (address && address.origin === new URL(url).origin) {
    await call(address.href, { method: 'DELETE', headers }).catch(() => {});
  }
}
