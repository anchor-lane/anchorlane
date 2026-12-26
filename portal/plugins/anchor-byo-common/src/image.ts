export interface ImageName {
  /** Registry host, with a port if there is one. */
  host: string;
  /** Path of the image in the registry. */
  path: string;
}

const HOST = /^(?=.*[.:])[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const PATH = /^[a-z0-9]+([._-]+[a-z0-9]+)*(\/[a-z0-9]+([._-]+[a-z0-9]+)*)*$/;
export const TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Splits `host/path` (no tag). Undefined unless the registry host is written out. */
export function parseImageName(repository: string): ImageName | undefined {
  const slash = repository.indexOf('/');
  if (slash < 0) return undefined;
  const host = repository.slice(0, slash);
  const path = repository.slice(slash + 1);
  return HOST.test(host) && PATH.test(path) ? { host, path } : undefined;
}

/** The entry of the team's registry list that covers this image, compared by whole path parts. */
export function matchRegistry(
  repository: string,
  registries: string[],
): string | undefined {
  if (!parseImageName(repository)) return undefined;
  return registries.find(r =>
    repository.startsWith(`${r.replace(/\/+$/, '')}/`),
  );
}

/** Moving tags: a new image under the same tag is not deployed, so the form refuses them. */
export const isMovingTag = (tag: string) =>
  ['latest', 'main', 'master', 'develop', 'dev', 'stable', 'edge'].includes(
    tag.toLowerCase(),
  );
