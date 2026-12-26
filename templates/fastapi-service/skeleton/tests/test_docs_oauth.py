"""The /docs page, and what Swagger UI needs for "Sign in with Keycloak" on it: the authorization
code flow with PKCE (the login itself needs Keycloak and a browser)."""

import re

from fastapi.testclient import TestClient

from tests.conftest import AUDIENCE, ISSUER_URL


def test_declares_the_oauth2_flow_next_to_the_bearer_scheme(sign_in_client: TestClient) -> None:
    spec = sign_in_client.get("/openapi.json").json()
    schemes = spec["components"]["securitySchemes"]
    assert schemes["bearer"]["scheme"] == "bearer"
    assert schemes["oauth2"] == {
        "type": "oauth2",
        "flows": {
            "authorizationCode": {
                "authorizationUrl": f"{ISSUER_URL}/protocol/openid-connect/auth",
                "tokenUrl": f"{ISSUER_URL}/protocol/openid-connect/token",
                "scopes": {},
            }
        },
    }
    assert spec["paths"]["/items"]["post"]["security"] == [{"bearer": []}, {"oauth2": []}]


def test_configures_swagger_ui_with_the_client_id_and_pkce(sign_in_client: TestClient) -> None:
    page = sign_in_client.get("/docs").text
    assert "ui.initOAuth(" in page
    assert f'"clientId": "{AUDIENCE}"' in page
    assert '"usePkceWithAuthorizationCodeGrant": true' in page
    assert "clientSecret" not in page


def test_serves_the_oauth2_redirect_page_under_docs(sign_in_client: TestClient) -> None:
    page = sign_in_client.get("/docs").text
    assert "oauth2RedirectUrl: window.location.origin + '/docs/oauth2-redirect'" in page
    redirect = sign_in_client.get("/docs/oauth2-redirect")
    assert redirect.status_code == 200
    assert "swaggerUIRedirectOauth2" in redirect.text


def test_still_needs_a_token_to_create_an_item(sign_in_client: TestClient) -> None:
    assert sign_in_client.post("/items", json={"name": "x"}).status_code == 401


def test_offers_no_sign_in_unless_it_is_turned_on(client: TestClient) -> None:
    assert "oauth2" not in client.get("/openapi.json").text
    page = client.get("/docs").text
    assert "initOAuth" not in page
    assert AUDIENCE not in page
    assert client.get("/docs/oauth2-redirect").status_code == 404


def test_docs_load_nothing_from_another_site(sign_in_client: TestClient) -> None:
    page = sign_in_client.get("/docs").text
    assets = re.findall(r'(?:src|href)="([^"]+)"', page)
    assert len(assets) == 3
    for asset in assets:
        assert asset.startswith("/docs/assets/")
        assert sign_in_client.get(asset).status_code == 200
    assert "https://" not in page


def test_other_sites_cannot_frame_the_docs(sign_in_client: TestClient) -> None:
    for path in ("/docs", "/docs/oauth2-redirect"):
        headers = sign_in_client.get(path).headers
        assert headers["content-security-policy"] == "frame-ancestors 'none'"
        assert headers["x-frame-options"] == "DENY"
        assert headers["referrer-policy"] == "no-referrer"
