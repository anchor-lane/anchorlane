# fastapi-service

Golden path for a FastAPI REST API on Python 3.12 with PostgreSQL. Implements the
[service contract](../../docs/architecture/service-contract.md); from the outside it behaves like
`nestjs-service` and `express-service` (same port, probes, metric names and labels, route label
format `/items/:id`, JWT checks, OpenAPI paths, log fields, chart values). The one visible
difference is FastAPI's error shape: `{"detail": ...}`, and 422 for an invalid body.

## What it generates

**Service repository** `anchor-lane/<name>` (public, `main` protected, 0 required reviews):

| Path | What |
|---|---|
| `app/` | App factory (`create_app`): `/healthz`, `/readyz` (`SELECT 1`, 503 when down), `/metrics` (prometheus_client, `http_requests_total`, `http_request_duration_seconds` by route template, no `_created` series), `/openapi.json`, `/docs` with "Sign in with Keycloak" (authorization code + PKCE, dev host only; [ADR 0022](../../docs/adr/0022-swagger-ui-keycloak-sign-in.md)), Keycloak JWT validation (PyJWT `PyJWKClient`, realm JWKS; `iss`, `exp`, `aud`/`azp`; asymmetric algorithms only), JSON logs (stdlib `logging`, `trace_id` from `traceparent`), example `/items` CRUD (SQLAlchemy 2, psycopg 3) needing `<name>:read` / `<name>:write` |
| `migrations/` | Alembic environment (PostgreSQL advisory lock, so concurrent replicas migrate one at a time) and the initial migration |
| `tests/` | pytest + TestClient: probes, metrics, docs, 401/403 cases, CRUD on SQLite in memory with a locally signed token, log format, `openapi.json` freshness, migrations match the models |
| `pyproject.toml`, `uv.lock`, `.python-version` | uv project (no build backend), Python 3.12, ruff config |
| `Dockerfile` | `python:3.12-slim-trixie` + uv, venv compiled to bytecode, pip removed from the runtime image, UID 10001, read-only rootfs friendly; digests pinned |
| `charts/<name>/` | Same chart as the Node templates (Argo Rollouts canary, Service, Ingress, HPA, ServiceMonitor, CloudNativePG `Cluster`, `ghcr-pull`), except the `migrate` init container (`python -m alembic upgrade head`) and `SSL_CERT_FILE` instead of `NODE_EXTRA_CA_CERTS` |
| `.github/workflows/ci.yml`, `promote.yml` | Thin callers of `reusable-service-ci.yml@ci-v2.4` (`language: python`) and `reusable-promote.yml@ci-v2.4` |
| `catalog-info.yaml` | Component + API `<name>-api` (definition from the committed `openapi.json`) |
| `docs/`, `mkdocs.yml` | TechDocs |

Python-specific choices: sync SQLAlchemy sessions and a sync `require_role()` dependency, which
FastAPI runs in its threadpool (the JWKS fetch is blocking but cached); `app/tls.py` builds the
SSL context from certifi plus `SSL_CERT_FILE` when that file exists, because `SSL_CERT_FILE`
alone would replace the public CAs with the local one.

Keycloak client, GitOps pull request, Grafana dashboard and catalog registration: as in
[nestjs-service](../nestjs-service/README.md).

## Parameters

Same as `nestjs-service`: `name`, `description`, `owner`, `system`, `repoUrl`.

## How to test it

With the portal backend running locally (`cd portal && GITHUB_TOKEN=placeholder yarn workspace
backend start`):

```sh
node scripts/render-template.mjs templates/fastapi-service /tmp/out my-svc   # scaffolder dry-run API
cd /tmp/out
uv sync --frozen && uv run ruff check . && uv run ruff format --check . && uv run pytest
docker build -t my-svc .
docker run --rm --read-only --tmpfs /tmp --user 10001:10001 --cap-drop ALL -p 8080:8080 \
  -e OIDC_ISSUER_URL=https://keycloak.anchor.localtest.me/realms/anchor -e OIDC_AUDIENCE=my-svc my-svc
curl http://127.0.0.1:8080/healthz
helm lint charts/my-svc
helm template my-svc charts/my-svc \
  | kubeconform -strict -summary -schema-location default \
    -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'
```

## Maintaining

- The chart must match the Node templates' chart except `templates/rollout.yaml`'s `migrate`
  init container and CA variable: `diff -r templates/nestjs-service/skeleton/charts
  templates/fastapi-service/skeleton/charts` before merging a contract change.
- `uv.lock` and `openapi.json` are generated from a render: render, run `uv lock` (or
  `uv lock --upgrade`) and `UPDATE_OPENAPI=1 uv run pytest tests/test_openapi.py`, copy them back;
  in `openapi.json` put `${{ values.name }}` and `${{ values.description | dump }}` back into
  `info`, and `keycloak.${{ values.domain }}` into the `oauth2` URLs. The project name in `pyproject.toml` is the fixed `app` because the lockfile (copied
  without Nunjucks) records it.
- Starlette's TestClient wants `httpx2` (it warns about `httpx`, and the tests turn warnings
  into errors).
