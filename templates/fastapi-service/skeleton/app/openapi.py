"""The /docs page: Swagger UI from this image, and "Sign in with Keycloak" on it (service contract,
"Auth"). Signing in uses the authorization code flow with PKCE against the public client the
scaffolder creates; there is no client secret, and it is on in dev only. This only describes how
to get a token; app/auth.py validates it the same way however the caller got it."""

from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.openapi.docs import get_swagger_ui_html, get_swagger_ui_oauth2_redirect_html
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

REDIRECT_PATH = "/docs/oauth2-redirect"
ASSETS_PATH = "/docs/assets"

# A signed-in /docs page holds a token: no other site may frame it, and links do not leak its URL.
_HEADERS = {
    "Content-Security-Policy": "frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
}


def swagger_oauth(client_id: str) -> dict[str, Any]:
    """Swagger UI `initOAuth` settings; the client ID is also the audience the service accepts."""
    return {"clientId": client_id, "usePkceWithAuthorizationCodeGrant": True}


def add_docs(app: FastAPI, sign_in_client_id: str | None = None) -> None:
    """Serves Swagger UI at /docs from app/swagger_ui (FastAPI's own page loads it from a CDN)."""

    @app.get("/docs", include_in_schema=False)
    def docs() -> HTMLResponse:
        page = get_swagger_ui_html(
            openapi_url="/openapi.json",
            title=app.title,
            swagger_js_url=f"{ASSETS_PATH}/swagger-ui-bundle.js",
            swagger_css_url=f"{ASSETS_PATH}/swagger-ui.css",
            swagger_favicon_url=f"{ASSETS_PATH}/favicon-32x32.png",
            oauth2_redirect_url=REDIRECT_PATH if sign_in_client_id else None,
            init_oauth=swagger_oauth(sign_in_client_id) if sign_in_client_id else None,
        )
        page.headers.update(_HEADERS)
        return page

    if sign_in_client_id:

        @app.get(REDIRECT_PATH, include_in_schema=False)
        def oauth2_redirect() -> HTMLResponse:
            page = get_swagger_ui_oauth2_redirect_html()
            page.headers.update(_HEADERS)
            return page

    app.mount(ASSETS_PATH, StaticFiles(directory=Path(__file__).parent / "swagger_ui"))


def add_oauth2(app: FastAPI, issuer_url: str) -> None:
    """Adds the OAuth2 scheme to the OpenAPI document, on every operation that takes a bearer
    token. Call it after the routers are included."""
    generate = app.openapi

    def openapi() -> dict[str, Any]:
        schema = generate()  # FastAPI caches it, so add the scheme only once
        schemes = schema.get("components", {}).get("securitySchemes", {})
        if "bearer" not in schemes or "oauth2" in schemes:
            return schema
        schemes["oauth2"] = {
            "type": "oauth2",
            "flows": {
                "authorizationCode": {
                    "authorizationUrl": f"{issuer_url}/protocol/openid-connect/auth",
                    "tokenUrl": f"{issuer_url}/protocol/openid-connect/token",
                    "scopes": {},
                }
            },
        }
        for path in schema["paths"].values():
            for operation in path.values():
                if {"bearer": []} in operation.get("security", []):
                    operation["security"].append({"oauth2": []})
        return schema

    app.openapi = openapi  # type: ignore[method-assign]
