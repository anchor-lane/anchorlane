# ${{ values.name }}

${{ values.description }}

A React 19 + Vite single-page app in TypeScript, created from the Anchorlane `react-app` golden path.
Owner: `${{ values.team }}`. Docs: TechDocs in the portal (`docs/`).

## Run locally

Needs Node.js 22.22+ and corepack.

```sh
corepack enable
pnpm install
pnpm dev                     # Vite on http://localhost:5173
```

The dev server reads `public/config.json` (Keycloak issuer, client ID, backend URL). Keycloak
only accepts this app's deployed URLs as redirect targets, so signing in works on the deployed
app; locally you can work on everything else, and the tests cover the login wiring.

## Test and lint

```sh
pnpm lint    # eslint + tsc --noEmit
pnpm test    # vitest + Testing Library (jsdom); no network needed
pnpm build   # static files in dist/
```

Run the production image the way Kubernetes does (non-root, read-only root filesystem):

```sh
docker build -t ${{ values.name }} .
docker run --rm -p 8080:8080 --read-only --tmpfs /tmp --cap-drop ALL ${{ values.name }}
curl 127.0.0.1:8080/healthz   # nginx listens on IPv4
```

## Deploy

Push to `main`. The CI workflow (`.github/workflows/ci.yml`, the platform's reusable pipeline)
lints, tests, builds and scans the image, pushes and signs it in
`ghcr.io/${{ values.repoOwner }}/${{ values.name }}` and bumps `image.tag` in
`anchor-lane/gitops` (`dev/${{ values.name }}/values.yaml`). Argo CD then syncs the
Helm chart in `charts/${{ values.name }}/` to namespace `${{ values.team }}-dev`:
<https://${{ values.name }}.dev.${{ values.domain }}>.

To release to prod, run the `promote` workflow (Actions tab). It opens a pull request in the
GitOps repo; merging it is the release. Check `api.baseUrl` in that pull request: it must point
at the prod backend.

## Layout

| Path | What |
|---|---|
| `src/main.tsx` | Loads `/config.json`, then renders the app inside the OIDC `AuthProvider` |
| `src/auth.ts` | Keycloak settings: authorization code + PKCE, callback `/auth/callback` |
| `src/config.ts` | Runtime config type and validation |
| `src/api.ts`, `src/App.tsx` | Example page: sign in, call the backend with the access token |
| `public/` | Copied as is; `config.json` holds local defaults |
| `nginx/` | nginx config: probes, SPA fallback, cache and security headers, JSON logs |
| `charts/${{ values.name }}/` | Helm chart: Rollout (canary), Service, Ingress, HPA, ConfigMap (`/config.json`) |
| `test/` | Vitest + Testing Library |

The app follows the Anchorlane service contract's port, probes, Kubernetes and catalog parts; keep
those as they are so probes, ingress and the catalog keep working.
