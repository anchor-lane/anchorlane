# ${{ values.name }}

${{ values.description }}

Created from the Forge `react-app` golden path: a React 19 + Vite single-page app, built to
static files and served by nginx. Owned by `${{ values.team }}`, part of the `${{ values.system }}`
system.

## Environments

| Environment | URL | Namespace |
|---|---|---|
| dev | <https://${{ values.name }}.dev.${{ values.domain }}> | `${{ values.team }}-dev` |

Deployments are driven by Argo CD from `anchor-lane/forge-gitops` (`dev/${{ values.name }}/`).
CI writes the image tag there after every build on `main`. New versions roll out as an Argo
Rollouts canary: half of the pods first, a 30 s pause, then all of them.

## Paths

| Path | Purpose |
|---|---|
| `/` and any client-side route | The app (`index.html`, revalidated on every load) |
| `/assets/*` | Hashed build output, cached for a year |
| `/config.json` | Runtime config for this environment, never cached |
| `/healthz`, `/readyz` | Probes; 200 while nginx serves |

## Sign-in

Users log in with Keycloak (realm `forge`) using the authorization code flow with PKCE (S256).
The Keycloak client `${{ values.name }}` is public (no secret in the browser) and allows the
redirect URIs `https://${{ values.name }}.dev.${{ values.domain }}/auth/callback` (login) and
`https://${{ values.name }}.dev.${{ values.domain }}/` (after logout). Tokens are kept in
`sessionStorage` and renewed with the refresh token.

## Runtime configuration

The browser loads `/config.json` before the app starts. The Helm chart renders it from values,
so one image runs in every environment:

| Helm value | `config.json` field | Meaning |
|---|---|---|
| `oidc.issuerUrl` | `oidc.issuerUrl` | Keycloak realm URL |
| `oidc.clientId` | `oidc.clientId` | Keycloak client ID (`${{ values.name }}`) |
| `api.baseUrl` | `apiBaseUrl` | Origin of the backend service; empty for none |

Change them in `anchor-lane/forge-gitops` (`<env>/${{ values.name }}/values.yaml`); the
change rolls out like a new image.

## Calling a backend service

The example page calls `GET <apiBaseUrl>/items` with `Authorization: Bearer <access token>`.
The service accepts the token when the user's groups grant its client roles (for example
`<service>:read`), because Keycloak then adds the service to the token's audience. The service
must allow this app's origin in CORS, since the two run on different hosts.

## Metrics and dashboards

nginx serves static files and exposes no `/metrics`, so there is no RED dashboard for this
app. Request rates and errors for its ingress are in Traefik's metrics in Prometheus.
