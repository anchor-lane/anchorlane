import type { RequestHandler } from 'express';

/**
 * "Sign in with Keycloak" on /docs (service contract, "Auth"): the OAuth2 authorization code flow
 * with PKCE against the public client the scaffolder creates. There is no client secret. Token
 * validation is in jwt.ts and does not care how the caller got the token. On in dev only.
 */
export function authorizationCodeFlow(issuerUrl: string) {
  return {
    authorizationUrl: `${issuerUrl}/protocol/openid-connect/auth`,
    tokenUrl: `${issuerUrl}/protocol/openid-connect/token`,
    scopes: {},
  };
}

/** Swagger UI `initOAuth` settings; the client ID is also the audience the service accepts. */
export function swaggerOAuth(clientId: string) {
  return { clientId, usePkceWithAuthorizationCodeGrant: true };
}

/** A signed-in /docs page holds a token: no other site may frame it, and links do not leak its URL. */
export const docsHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    'Content-Security-Policy': "frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  next();
};
