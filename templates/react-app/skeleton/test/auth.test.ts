import { OidcClient } from 'oidc-client-ts';
import { describe, expect, it } from 'vitest';
import { CALLBACK_PATH, oidcSettings } from '../src/auth';

const config = {
  oidc: { issuerUrl: 'https://keycloak.test/realms/anchor', clientId: 'web' },
  apiBaseUrl: '',
};

describe('oidcSettings', () => {
  it('builds the login request for the Keycloak public client with PKCE S256', async () => {
    const settings = oidcSettings(config, 'https://web.dev.test');
    // Static metadata, so the test needs no discovery request.
    const client = new OidcClient({
      ...settings,
      metadata: {
        issuer: config.oidc.issuerUrl,
        authorization_endpoint: `${config.oidc.issuerUrl}/protocol/openid-connect/auth`,
      },
    });

    const request = await client.createSigninRequest({});
    const url = new URL(request.url);

    expect(url.origin + url.pathname).toBe(
      'https://keycloak.test/realms/anchor/protocol/openid-connect/auth',
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'web',
      redirect_uri: `https://web.dev.test${CALLBACK_PATH}`,
      response_type: 'code',
      scope: 'openid profile email',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.has('client_secret')).toBe(false);
  });

  it('returns to the app root after logout', () => {
    expect(oidcSettings(config, 'https://web.dev.test').post_logout_redirect_uri).toBe(
      'https://web.dev.test/',
    );
  });
});
