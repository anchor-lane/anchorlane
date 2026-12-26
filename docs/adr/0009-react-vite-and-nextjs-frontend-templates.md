# 0009. React (Vite) and Next.js frontend templates instead of a micro-frontend

- **Status:** Accepted
- **Date:** 2026-12-20

## Context
The design has one frontend template, `react-mfe`: a Module Federation remote with exposed
components, shared dependency config and registration with a host shell
([overview, golden-path templates](../architecture/overview.md#golden-path-templates)). That
needs a host shell to exist, be deployed and own the registration of every remote, and it ties
all teams to one set of shared dependency versions. Most teams build a standalone web app, not
a fragment of someone else's page, and teams that want server rendering have no path at all.
Nothing for `react-mfe` was built before week 5, so changing it costs nothing yet.

## Decision
Replace `react-mfe` with two standalone frontend templates. `react-app` is built in week 5;
`nextjs-app` is designed here but paused (2026-12-20) and sits in the roadmap's stretch list:
- **`react-app`:** React 19, Vite and TypeScript, built to static files and served by a small
  non-root web server on port 8080 with `/healthz` and `/readyz`. Users log in through Keycloak
  in the browser (authorization code flow with PKCE) and call Anchorlane services with their token.
- **`nextjs-app`:** Next.js (App Router) and TypeScript on Node.js 22, run as a server
  (`output: 'standalone'`). Because it is a server process, it honours the runtime parts of the
  service contract: probes, the shared metrics, JSON logs and Keycloak login.

Both generate the same repo shape as the service templates (Dockerfile, CI caller, chart,
catalog-info, docs, GitOps entry) and use catalog `spec.type: website`.

## Alternatives considered
- **Keep `react-mfe`:** it means building and running a host shell and managing shared
  dependency versions across teams. That is a second product, for a pattern few teams need.
- **React (Vite) only:** the smallest scope, but teams that need server rendering or server-side
  API calls would hand-roll Next.js apps that miss the contract.
- **Next.js only:** it covers both cases, but every app then needs a Node server, even a simple
  dashboard that could be static files.

## Consequences
- Week 5 keeps three templates (FastAPI, React, library) plus the supply-chain work. Pausing
  `nextjs-app` keeps the week from growing. When it resumes, it reuses `react-app`'s login,
  chart and catalog pieces.
- The host-shell registration item is dropped. The stretch goal "per-MFE preview environments"
  becomes per-frontend preview environments.
- `anchor:keycloak:create-client` registers the redirect URI `<origin>/docs/*` only. The frontend
  templates need their own callback path, so the action needs a redirect-path input (week 5, for `react-app`).
- `react-app` has no server-side metrics, so the RED dashboard does not apply as is. Decide
  while building it: skip the dashboard step, or build a dashboard from Traefik's per-service
  metrics.
- The service contract now says which parts each frontend template follows.
- The architecture diagrams (PNG) may still show a micro-frontend; update them with the week 6
  docs pass.

## Outcome (week 5, react-app built)
- `anchor:keycloak:create-client` takes `redirectPaths` (default `["/docs/*"]`); `react-app`
  registers `/auth/callback` and `/`. New clients also get post-logout redirect URIs `+`, which
  Keycloak 26 needs for the browser logout.
- `react-app` has no Grafana step: the RED dashboard reads app metrics a static site does not
  emit. The canary runs without analysis for the same reason (`rollout.analysis.enabled: false`).
- Runtime settings (issuer, client ID, API base URL) come from a ConfigMap served as
  `/config.json`, so one image runs in every environment.
- Open: Anchorlane services send no CORS headers yet, so a browser app on another origin cannot call
  them; prod promotion copies the dev API URL and the Keycloak client has only dev redirect URIs.

