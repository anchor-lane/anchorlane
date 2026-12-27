import { BackstageUserInfo } from '@backstage/backend-plugin-api';

const normalize = (ref: string) => ref.trim().toLowerCase();

/** `group:default/<name>`; a bare name is accepted for config convenience. */
export function groupRef(name: string) {
  return normalize(name.includes(':') ? name : `group:default/${name}`);
}

/**
 * True if the user belongs to group:<team> or to the platform group. Membership is read from
 * the user's ownership refs, which the sign-in resolver filled from the catalog User entity
 * (Keycloak groups synced to Group entities). Only direct group membership counts: with the default resolver the refs hold the user's
 * own groups, not parent groups.
 */
export function mayWrite(
  info: BackstageUserInfo,
  team: string,
  platformGroup: string,
) {
  const refs = new Set(info.ownershipEntityRefs.map(normalize));
  return refs.has(groupRef(team)) || refs.has(groupRef(platformGroup));
}

/** True if the user belongs to the platform group (team membership does not count). */
export function isPlatform(info: BackstageUserInfo, platformGroup: string) {
  return info.ownershipEntityRefs
    .map(normalize)
    .includes(groupRef(platformGroup));
}
