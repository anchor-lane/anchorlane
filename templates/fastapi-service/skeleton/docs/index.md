# ${{ values.name }}

${{ values.description }}

Created from the Anchorlane `fastapi-service` golden path. Owned by `${{ values.team }}`, part of the
`${{ values.system }}` system.

## Endpoints

| Path | Auth | Purpose |
|---|---|---|
| `GET /healthz` | none | Liveness: the process is up |
| `GET /readyz` | none | Readiness: 503 until PostgreSQL answers |
| `GET /metrics` | none | Prometheus metrics (`http_requests_total`, `http_request_duration_seconds`) |
| `GET /openapi.json`, `GET /docs` | none | OpenAPI document and Swagger UI |
| `GET /items`, `GET /items/{id}` | role `${{ values.name }}:read` | Example resource |
| `POST /items`, `PUT /items/{id}`, `DELETE /items/{id}` | role `${{ values.name }}:write` | Example resource |

Errors use FastAPI's shape, `{"detail": ...}`; an invalid body is a 422.

## Authentication

Send a Keycloak access token from realm `anchor` as `Authorization: Bearer <token>`. The service
checks the signature against the realm JWKS, the issuer, the expiry, and that the token was
issued for client `${{ values.name }}` (`aud` contains it, or `azp` equals it).

Roles are read from the token's `resource_access.${{ values.name }}.roles` (client roles, the
Keycloak default) and `realm_access.roles` (realm roles).

### Try it in Swagger UI

On <https://${{ values.name }}.dev.${{ values.domain }}/docs> choose **Authorize**, then **Authorize**
under `oauth2` (leave the client secret empty), and sign in to Keycloak. Requests from the page then
carry your token: `POST /items` works if your user has the role `${{ values.name }}:write`, which members
of `${{ values.team }}` do. This is the authorization code flow with PKCE; the redirect page is
`/docs/oauth2-redirect`.

Signing in is on in dev only (`DOCS_SIGN_IN`, set by the chart). On `localhost`, paste an access
token under `bearer` instead. Do not paste a dev token on a prod page: dev and prod share one Keycloak
client, so it would act on prod data.

## Environments

| Environment | URL | Namespace |
|---|---|---|
| dev | <https://${{ values.name }}.dev.${{ values.domain }}> | `${{ values.team }}-dev` |
| prod | <https://${{ values.name }}.prod.${{ values.domain }}> (after the first promotion) | `${{ values.team }}-prod` |

Deployments are driven by Argo CD from `anchor-lane/gitops` (`<env>/${{ values.name }}/`).
CI writes the image tag to dev after every build on `main`. The `promote` workflow (run it from
the Actions tab) opens a pull request that puts the image dev runs into prod; merging it releases.

Each release is an Argo Rollouts canary: half the pods run the new version, the platform checks
their error ratio and p95 latency in Prometheus, then the rest follow. If the check fails the
rollout stops and the previous version takes all traffic again; revert the change in Git to clear
the Degraded state in Argo CD.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `8080` | |
| `LOG_LEVEL` | `info` | `fatal` … `trace`, `silent` |
| `OIDC_ISSUER_URL` | | Keycloak realm URL |
| `OIDC_AUDIENCE` | | Keycloak client ID (`${{ values.name }}`) |
| `DOCS_SIGN_IN` | `false` | "Sign in with Keycloak" on `/docs`; the chart sets `true` in dev |
| `DATABASE_URL` | | From Secret `${{ values.name }}-db-app` (CloudNativePG) |
| `SSL_CERT_FILE` | | Platform CA, added to the public CAs for outbound HTTPS (`app/tls.py`) |

## Database

PostgreSQL is a CloudNativePG cluster `${{ values.name }}-db` created by the Helm chart. The
tables are SQLAlchemy models (`app/items/models.py`); Alembic migrations in
`migrations/versions/` are applied by the `migrate` init container before each new version starts.
