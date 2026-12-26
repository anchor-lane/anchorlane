import {
  ApiBlueprint,
  BackstageIdentityApi,
  OAuthApi,
  OpenIdConnectApi,
  ProfileInfoApi,
  SessionApi,
  configApiRef,
  createApiRef,
  createFrontendModule,
  discoveryApiRef,
  oauthRequestApiRef,
  useApi,
} from '@backstage/frontend-plugin-api';
import { OAuth2 } from '@backstage/core-app-api';
import { SignInPage } from '@backstage/core-components';
import {
  SignInPageBlueprint,
  type SignInPageProps,
} from '@backstage/plugin-app-react';

/**
 * Keycloak sign-in for Anchorlane. The backend side is the generic OIDC provider
 * (`auth.providers.oidc`), pointed at the Keycloak realm "anchor".
 */
export const keycloakAuthApiRef = createApiRef<
  OAuthApi &
    OpenIdConnectApi &
    ProfileInfoApi &
    BackstageIdentityApi &
    SessionApi
>().with({ id: 'anchor.auth.keycloak' });

const keycloakAuthApi = ApiBlueprint.make({
  name: 'keycloak',
  params: defineParams =>
    defineParams({
      api: keycloakAuthApiRef,
      deps: {
        discoveryApi: discoveryApiRef,
        oauthRequestApi: oauthRequestApiRef,
        configApi: configApiRef,
      },
      factory: ({ discoveryApi, oauthRequestApi, configApi }) =>
        OAuth2.create({
          configApi,
          discoveryApi,
          oauthRequestApi,
          provider: { id: 'oidc', title: 'Keycloak', icon: () => null },
          environment: configApi.getOptionalString('auth.environment'),
          defaultScopes: ['openid', 'profile', 'email'],
        }),
    }),
});

const keycloakProvider = {
  id: 'keycloak',
  title: 'Keycloak',
  message: 'Sign in with your Anchorlane account',
  apiRef: keycloakAuthApiRef,
};

/**
 * Keycloak always; guest only for local `yarn start`. auth.providers.* is not visible to
 * the frontend, so the switch is app.baseUrl. The in-cluster backend never loads the guest
 * provider config (it starts with app-config.production.yaml only).
 */
function AnchorSignInPage(props: SignInPageProps) {
  const config = useApi(configApiRef);
  const guest = config.getString('app.baseUrl').startsWith('http://localhost');
  return (
    <SignInPage
      {...props}
      providers={guest ? ['guest', keycloakProvider] : [keycloakProvider]}
    />
  );
}

const signInPage = SignInPageBlueprint.make({
  params: { loader: async () => AnchorSignInPage },
});

export const authModule = createFrontendModule({
  pluginId: 'app',
  extensions: [keycloakAuthApi, signInPage],
});
