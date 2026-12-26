import { NotFoundError } from '@backstage/errors';
import { KeycloakSettings } from '../config';
import { createHttpClient } from './http';

const http = createHttpClient('Keycloak');

export interface GroupRepresentation {
  id?: string;
  name?: string;
  subGroups?: GroupRepresentation[];
}

/** Signs in as the scaffolder's service account and returns the admin API base with its token. */
export async function keycloakAdmin(
  settings: KeycloakSettings,
  signal?: AbortSignal,
) {
  const realm = encodeURIComponent(settings.realm);
  const response = await http<{ access_token?: string }>(
    `${settings.baseUrl}/realms/${realm}/protocol/openid-connect/token`,
    {
      method: 'POST',
      form: {
        grant_type: 'client_credentials',
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
      },
      signal,
    },
  );
  const token = response.body?.access_token;
  if (!token) {
    throw new Error('Keycloak token endpoint returned no access_token');
  }
  return { admin: `${settings.baseUrl}/admin/realms/${realm}`, token };
}

function find(
  groups: GroupRepresentation[] | undefined,
  name: string,
): GroupRepresentation | undefined {
  for (const group of groups ?? []) {
    if (group.name === name) return group;
    const nested = find(group.subGroups, name);
    if (nested) return nested;
  }
  return undefined;
}

/** The team's group, or a NotFoundError that says what to do. */
export async function requireGroup(options: {
  settings: KeycloakSettings;
  admin: string;
  token: string;
  team: string;
  signal?: AbortSignal;
}): Promise<GroupRepresentation & { id: string }> {
  const { settings, admin, token, team, signal } = options;
  const { body } = await http<GroupRepresentation[]>(
    `${admin}/groups?search=${encodeURIComponent(team)}&exact=true`,
    { token, signal },
  );
  const group = find(body, team);
  if (!group?.id) {
    throw new NotFoundError(
      `Keycloak group "${team}" not found in realm ${settings.realm}; ` +
        'create it (realm config) or pick an owner that has a Keycloak group',
    );
  }
  return group as GroupRepresentation & { id: string };
}

export interface ClientRepresentation {
  id?: string;
  clientId?: string;
  redirectUris?: string[];
  webOrigins?: string[];
  attributes?: Record<string, string>;
  [key: string]: unknown;
}

/** The client with exactly this clientId. */
export async function findClient(options: {
  admin: string;
  token: string;
  name: string;
  signal?: AbortSignal;
}): Promise<ClientRepresentation | undefined> {
  const { admin, token, name, signal } = options;
  const { body } = await http<ClientRepresentation[]>(
    `${admin}/clients?clientId=${encodeURIComponent(name)}&search=false`,
    { token, signal },
  );
  return (body ?? []).find(c => c.clientId === name);
}
