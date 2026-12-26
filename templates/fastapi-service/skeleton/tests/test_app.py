import time

from fastapi.testclient import TestClient

from app.service import Roles
from tests.conftest import AUDIENCE, LocalIssuer, MemoryDatabase, bearer, random_id


class TestProbes:
    def test_healthz(self, client: TestClient) -> None:
        res = client.get("/healthz")
        assert res.status_code == 200
        assert res.json() == {"status": "ok"}

    def test_readyz_follows_the_database(self, client: TestClient, db: MemoryDatabase) -> None:
        assert client.get("/readyz").json() == {"status": "ok"}
        db.healthy = False
        res = client.get("/readyz")
        assert res.status_code == 503
        assert res.json() == {"status": "unavailable"}


class TestMetricsAndDocs:
    def test_red_metrics_use_the_route_template(
        self, client: TestClient, issuer: LocalIssuer
    ) -> None:
        token = issuer.sign([Roles.read])
        client.get(f"/items/{random_id()}", headers=bearer(token))
        assert client.get("/no/such/path").status_code == 404
        client.get("/openapi.json")

        res = client.get("/metrics")
        assert res.status_code == 200
        assert res.headers["content-type"].startswith("text/plain")
        text = res.text
        assert 'http_requests_total{method="GET",route="/items/:id",status="404"}' in text
        assert 'http_requests_total{method="GET",route="unmatched",status="404"}' in text
        assert 'http_requests_total{method="GET",route="/openapi.json",status="200"}' in text
        bucket = "http_request_duration_seconds_bucket"
        assert f'{bucket}{{le="0.005",method="GET",route="/items/:id",status="404"}}' in text
        assert f'{bucket}{{le="10.0",method="GET",route="/items/:id",status="404"}}' in text
        assert "_created" not in text

    def test_openapi_and_docs_need_no_token(self, client: TestClient) -> None:
        spec = client.get("/openapi.json")
        assert spec.status_code == 200
        assert "/items" in spec.json()["paths"]
        docs = client.get("/docs")
        assert docs.status_code == 200
        assert "text/html" in docs.headers["content-type"]


class TestAuth:
    def test_401_without_a_token(self, client: TestClient) -> None:
        res = client.get("/items")
        assert res.status_code == 401
        assert res.headers["www-authenticate"] == "Bearer"

    def test_401_with_a_malformed_token(self, client: TestClient) -> None:
        assert client.get("/items", headers=bearer("not-a-jwt")).status_code == 401

    def test_401_for_another_issuer(self, client: TestClient, issuer: LocalIssuer) -> None:
        token = issuer.sign([Roles.read], iss="https://evil.test/realms/anchor")
        assert client.get("/items", headers=bearer(token)).status_code == 401

    def test_401_for_another_client(self, client: TestClient, issuer: LocalIssuer) -> None:
        token = issuer.sign([Roles.read], azp="other-client")
        assert client.get("/items", headers=bearer(token)).status_code == 401

    def test_401_when_expired(self, client: TestClient, issuer: LocalIssuer) -> None:
        token = issuer.sign([Roles.read], exp=int(time.time()) - 60)
        assert client.get("/items", headers=bearer(token)).status_code == 401

    def test_403_without_the_role(self, client: TestClient, issuer: LocalIssuer) -> None:
        token = issuer.sign([Roles.read])
        res = client.post("/items", headers=bearer(token), json={"name": "x"})
        assert res.status_code == 403

    def test_accepts_aud_from_a_frontend(self, client: TestClient, issuer: LocalIssuer) -> None:
        token = issuer.sign([Roles.read], aud=AUDIENCE, azp="some-frontend")
        assert client.get("/items", headers=bearer(token)).status_code == 200

    def test_realm_roles_count(self, client: TestClient, issuer: LocalIssuer) -> None:
        token = issuer.sign([], realm_access={"roles": [Roles.read]})
        assert client.get("/items", headers=bearer(token)).status_code == 200


class TestItems:
    def test_crud(self, client: TestClient, issuer: LocalIssuer) -> None:
        headers = bearer(issuer.sign([Roles.read, Roles.write]))

        created = client.post("/items", headers=headers, json={"name": "  first  "})
        assert created.status_code == 201
        item = created.json()
        assert item["name"] == "first"
        assert set(item) == {"id", "name", "createdAt", "updatedAt"}

        assert client.get(f"/items/{item['id']}", headers=headers).status_code == 200
        assert len(client.get("/items", headers=headers).json()) == 1

        updated = client.put(f"/items/{item['id']}", headers=headers, json={"name": "renamed"})
        assert updated.status_code == 200
        assert updated.json()["name"] == "renamed"

        assert client.delete(f"/items/{item['id']}", headers=headers).status_code == 204
        assert client.delete(f"/items/{item['id']}", headers=headers).status_code == 404

    def test_validates_the_body(self, client: TestClient, issuer: LocalIssuer) -> None:
        headers = bearer(issuer.sign([Roles.write]))
        assert client.post("/items", headers=headers, json={"name": ""}).status_code == 422
        assert client.post("/items", headers=headers, json={"name": "a", "x": 1}).status_code == 422
