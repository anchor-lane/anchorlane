import { ConflictError } from '@backstage/errors';
import { Config } from '@backstage/config';
import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import {
  issuerUrl,
  keycloakPublicSettings,
  readKeycloakSettings,
} from '../../config';
import { createHttpClient } from '../../lib/http';
import {
  ClientRepresentation,
  findClient,
  keycloakAdmin,
  requireGroup,
} from '../../lib/keycloak';
import { parseInput, serviceName, teamName, ZodImpl } from '../../lib/input';
import { KEYCLOAK_TASK_ATTRIBUTE } from '../../lib/ownership';

export const KEYCLOAK_CREATE_CLIENT_ID = 'anchor:keycloak:create-client';

const PKCE_ATTRIBUTE = 'pkce.code.challenge.method';
/** "+" lets the client end a session with any of its valid redirect URIs as the target. */
const POST_LOGOUT_ATTRIBUTE = 'post.logout.redirect.uris';

/** Default redirect path: the Swagger UI (`/docs`) of a service. */
export const DEFAULT_REDIRECT_PATHS = ['/docs/*'] as const;
/** A path only: starts with one "/", URL-safe characters, an optional trailing "*" wildcard. */
const REDIRECT_PATH_PATTERN = /^\/(?!\/)[A-Za-z0-9._~%!$&'()+,;=:@/-]*\*?$/;

const inputShape = {
  name: serviceName,
  team: teamName,
  redirectBaseUrl: (z: ZodImpl) =>
    z
      .string()
      .url()
      .regex(/^https?:\/\/[^/?#]+\/?$/, 'must be an origin without a path')
      .describe(
        'Origin of the service, e.g. https://orders-api.dev.anchor.localtest.me. ' +
          'Redirect URIs <origin><path> (see redirectPaths) and web origin <origin> are registered.',
      ),
  redirectPaths: (z: ZodImpl) =>
    z
      .array(
        z
          .string()
          .max(200)
          .regex(
            REDIRECT_PATH_PATTERN,
            'must be a path starting with "/" (no scheme, host, query or fragment), ' +
              'with "*" only as the last character',
          )
          .refine(path => !path.split('/').includes('..'), {
            message: 'must not contain ".." segments',
          }),
      )
      .min(1)
      .max(10)
      .default([...DEFAULT_REDIRECT_PATHS])
      .describe(
        'Paths on redirectBaseUrl registered as redirect URIs, e.g. ["/auth/callback", "/"] ' +
          'for a single-page app. A trailing "*" is a Keycloak wildcard. Default: ["/docs/*"] ' +
          '(the Swagger UI of a service).',
      ),
  fullScope: (z: ZodImpl) =>
    z
      .boolean()
      .default(false)
      .describe(
        "Whether tokens carry the user's roles in every other client. Leave it off for a " +
          'service: its tokens are then refused by all other services. Turn it on for a web app ' +
          'that calls other services with the token of its user.',
      ),
};

interface RoleRepresentation {
  id?: string;
  name?: string;
  description?: string;
}

export const roleNames = (name: string) => [`${name}:read`, `${name}:write`];

export function createKeycloakCreateClientAction(options: { config: Config }) {
  const { config } = options;
  const http = createHttpClient('Keycloak');

  return createTemplateAction({
    id: KEYCLOAK_CREATE_CLIENT_ID,
    description:
      'Creates (or completes) the Keycloak client for a service in realm anchor: a public ' +
      'client with the authorization code flow and PKCE S256, a redirect URI ' +
      '<redirectBaseUrl><path> for each of redirectPaths (default ["/docs/*"]), web origin ' +
      '<redirectBaseUrl> and post-logout redirects to those URIs; tokens limited to the roles of ' +
      'the client itself unless fullScope is set; client roles <name>:read and ' +
      '<name>:write, both mapped to the owning team group. Idempotent: an existing client only ' +
      'gets what is missing (nothing is removed). ' +
      'Outputs: clientId (the service name, also the JWT audience), issuerUrl ' +
      '(<keycloak>/realms/anchor) and roles. Supports dry-run (no Keycloak calls).',
    examples: [
      {
        description:
          'Create the client for orders-api owned by team-orders. Outputs ' +
          'clientId "orders-api", issuerUrl "https://keycloak.anchor.localtest.me/realms/anchor", ' +
          'roles ["orders-api:read", "orders-api:write"].',
        example: [
          'steps:',
          '  - id: keycloak',
          '    name: Create the Keycloak client',
          '    action: anchor:keycloak:create-client',
          '    input:',
          '      name: orders-api',
          '      team: team-orders',
          '      redirectBaseUrl: https://orders-api.dev.anchor.localtest.me',
        ].join('\n'),
      },
      {
        description:
          'Create the client for a single-page app whose login callback is /auth/callback and ' +
          'which returns to / after logout.',
        example: [
          'steps:',
          '  - id: keycloak',
          '    name: Create the Keycloak client',
          '    action: anchor:keycloak:create-client',
          '    input:',
          '      name: orders-web',
          '      team: team-orders',
          '      redirectBaseUrl: https://orders-web.dev.anchor.localtest.me',
          '      redirectPaths: [/auth/callback, /]',
          '      fullScope: true',
        ].join('\n'),
      },
    ],
    supportsDryRun: true,
    schema: {
      input: inputShape,
      output: {
        clientId: z =>
          z
            .string()
            .describe('Keycloak client ID; use it as the OIDC audience'),
        issuerUrl: z =>
          z.string().describe('OIDC issuer URL of the realm (OIDC_ISSUER_URL)'),
        roles: z =>
          z
            .array(z.string())
            .describe('Client roles: <name>:read, <name>:write'),
      },
    },
    async handler(ctx) {
      const input = parseInput(inputShape, ctx.input);
      const origin = input.redirectBaseUrl.replace(/\/+$/, '');
      const roles = roleNames(input.name);
      const redirectUris = [
        ...new Set(input.redirectPaths.map(path => `${origin}${path}`)),
      ];

      if (ctx.isDryRun) {
        const settings = keycloakPublicSettings(config);
        ctx.logger.info(
          `Dry run: would ensure public client ${input.name} in realm ${settings.realm} ` +
            `with redirect URIs ${redirectUris.join(', ')}, ` +
            `${input.fullScope ? 'full scope' : 'its own roles only'}, ` +
            `roles ${roles.join(', ')} mapped to group ${input.team}`,
        );
        ctx.output('clientId', input.name);
        ctx.output('issuerUrl', issuerUrl(settings));
        ctx.output('roles', roles);
        return;
      }

      const settings = readKeycloakSettings(config);
      const { signal } = ctx;
      const { admin, token } = await keycloakAdmin(settings, signal);
      // Checked first: a missing group must not leave a half-made client behind.
      const group = await requireGroup({
        settings,
        admin,
        token,
        team: input.team,
        signal,
      });

      // 1. Client: look up by clientId, create if missing, otherwise add only what is missing.
      const lookup = () =>
        findClient({ admin, token, name: input.name, signal });

      let client = await lookup();
      if (!client) {
        await http(`${admin}/clients`, {
          method: 'POST',
          token,
          signal,
          json: {
            clientId: input.name,
            name: input.name,
            description: `Created by the Anchorlane scaffolder for ${input.name} (owner: ${input.team})`,
            enabled: true,
            protocol: 'openid-connect',
            publicClient: true,
            standardFlowEnabled: true,
            implicitFlowEnabled: false,
            directAccessGrantsEnabled: false,
            serviceAccountsEnabled: false,
            fullScopeAllowed: input.fullScope,
            redirectUris,
            webOrigins: [origin],
            attributes: {
              [PKCE_ATTRIBUTE]: 'S256',
              [POST_LOGOUT_ATTRIBUTE]: '+',
              ...(ctx.task?.id && { [KEYCLOAK_TASK_ATTRIBUTE]: ctx.task.id }),
            },
          },
        });
        client = await lookup();
        if (!client?.id) {
          throw new Error(
            `Keycloak client ${input.name} was created but cannot be read back`,
          );
        }
        ctx.logger.info(`Created Keycloak client ${input.name}`);
      } else {
        if (!client.id) {
          throw new Error(`Keycloak client ${input.name} has no id`);
        }
        const { body: full } = await http<ClientRepresentation>(
          `${admin}/clients/${client.id}`,
          { token, signal },
        );
        const current = full ?? client;
        const madeBy = current.attributes?.[KEYCLOAK_TASK_ATTRIBUTE];
        if (madeBy && madeBy !== ctx.task?.id) {
          throw new ConflictError(
            `Keycloak client ${input.name} belongs to another service creation`,
          );
        }
        // Keycloak's default is full scope. Narrowing it here could break a client that relies on it.
        if (!input.fullScope && current.fullScopeAllowed !== false) {
          ctx.logger.warn(
            `Keycloak client ${input.name} has "Full scope allowed" on, so other services accept its tokens too; turn it off in Keycloak unless the client calls them (ADR 0022)`,
          );
        }
        const added: string[] = [];
        const currentRedirectUris = [...(current.redirectUris ?? [])];
        for (const redirectUri of redirectUris) {
          if (!currentRedirectUris.includes(redirectUri)) {
            currentRedirectUris.push(redirectUri);
            added.push(`redirect URI ${redirectUri}`);
          }
        }
        const webOrigins = [...(current.webOrigins ?? [])];
        if (!webOrigins.includes(origin) && !webOrigins.includes('+')) {
          webOrigins.push(origin);
          added.push(`web origin ${origin}`);
        }
        const attributes = { ...(current.attributes ?? {}) };
        if (!attributes[PKCE_ATTRIBUTE]) {
          attributes[PKCE_ATTRIBUTE] = 'S256';
          added.push('PKCE S256');
        }
        if (!attributes[POST_LOGOUT_ATTRIBUTE]) {
          attributes[POST_LOGOUT_ATTRIBUTE] = '+';
          added.push('post-logout redirects to the redirect URIs');
        }
        if (added.length > 0) {
          await http(`${admin}/clients/${client.id}`, {
            method: 'PUT',
            token,
            signal,
            json: {
              ...current,
              redirectUris: currentRedirectUris,
              webOrigins,
              attributes,
            },
          });
          ctx.logger.info(
            `Keycloak client ${input.name} exists; added ${added.join(', ')}`,
          );
        } else {
          ctx.logger.info(
            `Keycloak client ${input.name} already exists and is complete`,
          );
        }
      }
      const clientUuid = client.id;

      // 2. Client roles <name>:read and <name>:write.
      const roleReps: RoleRepresentation[] = [];
      for (const role of roles) {
        const rolePath = `${admin}/clients/${clientUuid}/roles/${encodeURIComponent(
          role,
        )}`;
        let existing = (
          await http<RoleRepresentation>(rolePath, {
            token,
            signal,
            allow: [404],
          })
        ).body;
        if (!existing) {
          await http(`${admin}/clients/${clientUuid}/roles`, {
            method: 'POST',
            token,
            signal,
            json: {
              name: role,
              description: `${
                role.endsWith(':read') ? 'Read' : 'Write'
              } access to ${input.name}`,
            },
          });
          existing = (
            await http<RoleRepresentation>(rolePath, { token, signal })
          ).body;
          ctx.logger.info(`Created client role ${role}`);
        }
        if (!existing?.id) {
          throw new Error(`Keycloak client role ${role} cannot be read back`);
        }
        roleReps.push({ id: existing.id, name: existing.name ?? role });
      }

      // 3. Map both roles to the owning team's group.
      const mappingPath = `${admin}/groups/${group.id}/role-mappings/clients/${clientUuid}`;
      const { body: mapped } = await http<RoleRepresentation[]>(mappingPath, {
        token,
        signal,
      });
      const mappedNames = new Set((mapped ?? []).map(r => r.name));
      const toMap = roleReps.filter(r => !mappedNames.has(r.name));
      if (toMap.length > 0) {
        await http(mappingPath, { method: 'POST', token, signal, json: toMap });
        ctx.logger.info(
          `Mapped ${toMap.map(r => r.name).join(', ')} to group ${input.team}`,
        );
      } else {
        ctx.logger.info(`Group ${input.team} already has both client roles`);
      }

      ctx.output('clientId', input.name);
      ctx.output('issuerUrl', issuerUrl(settings));
      ctx.output('roles', roles);
    },
  });
}
