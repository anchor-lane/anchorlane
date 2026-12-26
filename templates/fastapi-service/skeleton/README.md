# ${{ values.name }}

${{ values.description }}

A FastAPI service on Python 3.12 and PostgreSQL, created from the Anchorlane `fastapi-service` golden
path. Owner: `${{ values.team }}`. Docs: TechDocs in the portal (`docs/`).

## Run locally

Needs [uv](https://docs.astral.sh/uv/) (it installs Python 3.12 if missing) and a PostgreSQL you
can reach (e.g. `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=dev postgres:18-alpine`).

```sh
uv sync                      # creates .venv from uv.lock
export DATABASE_URL=postgresql://postgres:dev@localhost:5432/postgres
export OIDC_ISSUER_URL=https://keycloak.${{ values.domain }}/realms/anchor
export OIDC_AUDIENCE=${{ values.name }}
uv run alembic upgrade head
uv run uvicorn app.main:create_app --factory --reload --port 8080
```

Then open <http://localhost:8080/docs>. `/items` needs a Keycloak access token whose client
roles include `${{ values.name }}:read` (GET) or `${{ values.name }}:write` (POST, PUT, DELETE).
Locally, paste it under **Authorize** → `bearer`. Signing in with Keycloak (`oauth2`) works on the
deployed dev `/docs` page, the only address the Keycloak client allows.
`uv run python -m app` starts it the way the container does (JSON logs, no reload).

## Test and lint

```sh
uv run ruff check .          # lint (CI runs this)
uv run ruff format .         # format
uv run pytest                # no database or network needed (SQLite in memory, local JWKS)
```

After changing routes or schemas refresh the committed `openapi.json` (the catalog's API page
reads it; a test fails while it is stale):
`UPDATE_OPENAPI=1 uv run pytest tests/test_openapi.py`.

Dependencies: `uv add <package>` (or `uv add --dev`), then commit `pyproject.toml` and `uv.lock`.

## Change the database schema

Edit the models (`app/items/models.py`), then against your local PostgreSQL:
`uv run alembic revision --autogenerate -m "<change>"`, review the file it writes under
`migrations/versions/`, and commit it. A test fails while the models and migrations disagree.
In Kubernetes the `migrate` init container runs `alembic upgrade head` before the new version
starts.

## Deploy

Push to `main`. The CI workflow (`.github/workflows/ci.yml`, the platform's reusable pipeline)
lints, tests, builds and scans the image, pushes it to `ghcr.io/${{ values.repoOwner }}/${{ values.name }}`,
signs it and bumps `image.tag` in `anchor-lane/gitops` (`dev/${{ values.name }}/values.yaml`).
Argo CD then rolls the Helm chart in `charts/${{ values.name }}/` out to namespace
`${{ values.team }}-dev` as a canary: <https://${{ values.name }}.dev.${{ values.domain }}>.

To release to prod run the `promote` workflow (Actions tab, optionally with an image tag) and
merge the pull request it opens in the GitOps repo.

## Layout

| Path | What |
|---|---|
| `app/main.py` | App factory: probes, `/metrics`, OpenAPI, request logs, routers |
| `app/__main__.py` | `python -m app`: uvicorn with JSON logs (the container command) |
| `app/auth.py` | Keycloak JWT verification and the `require_role()` dependency |
| `app/openapi.py` | The `/docs` page, with "Sign in with Keycloak" in dev (OAuth2 code flow with PKCE) |
| `app/swagger_ui/` | Swagger UI files, pinned (see its README to update them) |
| `app/items/` | Example resource (router, pydantic schemas, SQLAlchemy model). Replace it with your own |
| `app/config.py`, `app/log.py`, `app/metrics.py` | Env config (pydantic-settings), JSON logs, RED metrics |
| `app/db.py`, `app/tls.py` | SQLAlchemy engine and sessions; CA trust for outbound HTTPS |
| `migrations/` | Alembic environment and migrations |
| `charts/${{ values.name }}/` | Helm chart: Argo Rollouts canary, Service, Ingress, HPA, ServiceMonitor, CloudNativePG cluster |
| `tests/` | pytest with FastAPI's TestClient |

The service follows the Anchorlane service contract (ports, probes, metrics, auth, labels); keep
those parts as they are so the platform's dashboards, probes, canary checks and SSO keep working.
