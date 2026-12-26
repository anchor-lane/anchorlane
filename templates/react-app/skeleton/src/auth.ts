import type { AuthProviderNoUserManagerProps } from 'react-oidc-context';
import type { AppConfig } from './config';

/** Keycloak redirects here after login; registered on the client by the Anchorlane scaffolder. */
export const CALLBACK_PATH = '/auth/callback';

/**
 * OpenID Connect settings for Keycloak: authorization code flow with PKCE (S256, always on in
 * oidc-client-ts), a public client (no secret in the browser), tokens kept in sessionStorage
 * and renewed with the refresh token before they expire.
 */
export function oidcSettings(
  config: AppConfig,
  origin: string = window.location.origin,
): AuthProviderNoUserManagerProps {
  return {
    authority: config.oidc.issuerUrl,
    client_id: config.oidc.clientId,
    redirect_uri: `${origin}${CALLBACK_PATH}`,
    post_logout_redirect_uri: `${origin}/`,
    response_type: 'code',
    scope: 'openid profile email',
    automaticSilentRenew: true,
    // Drop ?code=&state= from the address bar once the login is complete.
    onSigninCallback: () => {
      window.history.replaceState({}, document.title, '/');
    },
  };
}
