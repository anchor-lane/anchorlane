# 0022. Sign in with Keycloak on the `/docs` page of services

- **Status:** Accepted
- **Date:** 2026-12-26

## Context
Every route of a service's example resource needs a Keycloak access token. Swagger UI at `/docs`
only offered a field to paste one into, and getting a token by hand is awkward: the service's client
has direct access grants off, so there is no password request to `curl`. In practice nobody could try
`POST /items` from the page. `anchor:keycloak:create-client` already creates a public client named
after the service with PKCE S256, redirect URI `<origin>/docs/*` and web origin `<origin>`.

A page that people sign in on holds their token, so it must be harder to attack than a page that
only shows documentation.

## Decision
1. **Authorization code flow with PKCE in Swagger UI, in dev only.** The three API templates declare
   an `oauth2` security scheme next to `bearer` and give Swagger UI the client ID (`OIDC_AUDIENCE`).
   No client secret. The chart sets `DOCS_SIGN_IN` from the namespace (`*-dev`); the app's default is
   off, and then neither the scheme nor the client ID is served.
2. **Token validation does not change.** The service checks signature, `iss`, `exp`, `aud`/`azp` and
   roles as before, whoever obtained the token.
3. **The redirect URL is the browser's.** Swagger UI builds it from the page address, so it is
   `https` behind Traefik although the app sees plain HTTP. In the Node templates it is relative to
   the page path, so `/docs` redirects (301) to `/docs/`, which makes it
   `/docs/oauth2-redirect.html`. FastAPI names `/docs/oauth2-redirect` explicitly.
4. **No third-party script on the page.** FastAPI's own page loads Swagger UI from a CDN, without a
   fixed version. The template ships pinned files (`app/swagger_ui`) instead. The Node templates
   already serve it from the image.
5. **A token is good for one service.** The clients of services are created with Keycloak's
   `fullScopeAllowed` off, so their tokens carry only that client's roles and no other service in
   `aud`. The React template turns it on (`fullScope: true`): it calls services with its user's token.
6. **The sign-in code stays out of the logs.** Request logs leave out query strings. Other sites cannot
   frame `/docs`.
7. **An example user for the team role.** The realm gets `orders-dev` (member of `team-orders`), so
   that `demo`, a platform admin, does not also need write access to a team's services.

## Alternatives considered
- **Direct access grants and a `curl` recipe.** Rejected: the user's password would pass through
  scripts, and OAuth 2.1 drops the grant.
- **A service account or a shared test token.** Rejected: it needs a secret, and requests would not
  carry the caller's own roles.
- **A configured public URL for the redirect.** Rejected: one more variable to keep in step with the
  ingress host, when the browser already knows its address.
- **The CDN with a fixed version and an integrity hash.** Rejected: the page would still depend on
  another site, and FastAPI has no option for the hash.
- **A Helm value for sign-in in prod.** Rejected: promotion copies the dev values, so a value could
  turn it on in prod by accident.

## Consequences
- A member of the owning team can sign in on the dev `/docs` page and call every operation.
- **Accepted risk:** dev and prod share one Keycloak client, so prod accepts a token obtained in dev
  if someone sends it there with the right role. Separate clients per environment would close this.
- **Accepted risk:** a token of a React app carries all roles of its user, for every service.
- The FastAPI skeleton grows by about 2 MB, and Swagger UI there is updated by hand.
- Repositories generated earlier do not change, and their Keycloak clients keep full scope until
  somebody turns it off in Keycloak.
- The realm is imported once, so `orders-dev` exists only on clusters created after this change.
