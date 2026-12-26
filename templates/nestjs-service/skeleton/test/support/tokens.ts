import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload } from 'jose';

export const issuerUrl = 'https://keycloak.test/realms/anchor';
export const audience = 'test-client';

/** A local signing key and JWKS standing in for Keycloak. */
export async function createTestIssuer() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const keys = createLocalJWKSet({ keys: [jwk] });

  /** Signs a Keycloak-shaped access token holding the given client roles. */
  function sign(roles: string[], overrides: JWTPayload = {}): Promise<string> {
    return new SignJWT({
      azp: audience,
      resource_access: { [audience]: { roles } },
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(overrides.iss ?? issuerUrl)
      .setAudience(overrides.aud ?? 'account')
      .setSubject('test-user')
      .setIssuedAt()
      .setExpirationTime(overrides.exp ?? '5m')
      .sign(privateKey);
  }

  return { keys, sign };
}
