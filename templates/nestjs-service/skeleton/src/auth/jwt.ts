import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

export interface AccessToken {
  subject: string | undefined;
  roles: ReadonlySet<string>;
  claims: JWTPayload;
}

export type TokenVerifier = (token: string) => Promise<AccessToken>;

export class InvalidTokenError extends Error {}

export interface TokenVerifierOptions {
  /** Keycloak realm URL, e.g. https://keycloak.anchor.localtest.me/realms/anchor */
  issuerUrl: string;
  /** Keycloak client ID of this service; must be in `aud` or be the `azp`. */
  audience: string;
  /** Signing keys; defaults to the realm JWKS. Tests pass a local key set. */
  keys?: JWTVerifyGetKey;
}

/**
 * Validates Keycloak access tokens: signature against the realm JWKS, `iss`, `exp`, and
 * `aud`/`azp` = the service's client ID.
 */
export function createTokenVerifier(options: TokenVerifierOptions): TokenVerifier {
  const { issuerUrl, audience } = options;
  const keys =
    options.keys ?? createRemoteJWKSet(new URL(`${issuerUrl}/protocol/openid-connect/certs`));

  return async (token) => {
    let claims: JWTPayload;
    try {
      ({ payload: claims } = await jwtVerify(token, keys, {
        issuer: issuerUrl,
        requiredClaims: ['exp'],
      }));
    } catch (error) {
      // Token problems are the caller's fault (401); a JWKS that cannot be fetched is ours (500).
      if (error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout)) {
        throw new InvalidTokenError(error.code, { cause: error });
      }
      throw error;
    }

    const aud = claims.aud === undefined ? [] : [claims.aud].flat();
    if (!aud.includes(audience) && claims.azp !== audience) {
      throw new InvalidTokenError('token was not issued for this service');
    }
    return { subject: claims.sub, roles: rolesOf(claims, audience), claims };
  };
}

/**
 * Keycloak puts client roles in `resource_access.<client id>.roles` and realm roles in
 * `realm_access.roles`; both count.
 */
function rolesOf(claims: JWTPayload, clientId: string): Set<string> {
  const found = new Set<string>();
  const add = (value: unknown) => {
    const list = (value as { roles?: unknown } | undefined)?.roles;
    if (Array.isArray(list)) for (const role of list) if (typeof role === 'string') found.add(role);
  };
  add(claims.realm_access);
  add((claims.resource_access as Record<string, unknown> | undefined)?.[clientId]);
  return found;
}

/** Pulls the token out of an `Authorization: Bearer <token>` header. */
export function bearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match?.[1];
}
