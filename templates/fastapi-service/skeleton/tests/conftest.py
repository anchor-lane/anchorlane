"""The real application with SQLite in memory and a local token issuer: no PostgreSQL, no
Keycloak, no network."""

import time
import uuid
from collections.abc import Iterator
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool

from app.auth import TokenVerifier
from app.config import Settings
from app.db import Base, Database
from app.main import create_app

ISSUER_URL = "https://keycloak.test/realms/anchor"
AUDIENCE = "test-client"


class LocalIssuer:
    """A local signing key standing in for the Keycloak realm."""

    def __init__(self) -> None:
        self._key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        public = jwt.algorithms.RSAAlgorithm.to_jwk(self._key.public_key(), as_dict=True)
        self._jwk = jwt.PyJWK({**public, "kid": "test-key", "alg": "RS256", "use": "sig"})

    def get_signing_key_from_jwt(self, token: str) -> jwt.PyJWK:  # the PyJWKClient interface
        if jwt.get_unverified_header(token).get("kid") != "test-key":
            raise jwt.PyJWKClientError("Unable to find a signing key that matches")
        return self._jwk

    def sign(self, roles: list[str], **overrides: Any) -> str:
        """A Keycloak-shaped access token holding the given client roles."""
        now = int(time.time())
        claims = {
            "iss": ISSUER_URL,
            "aud": "account",
            "azp": AUDIENCE,
            "sub": "test-user",
            "iat": now,
            "exp": now + 300,
            "resource_access": {AUDIENCE: {"roles": roles}},
            **overrides,
        }
        return jwt.encode(claims, self._key, algorithm="RS256", headers={"kid": "test-key"})


class MemoryDatabase(Database):
    """SQLite in memory, with a switch to make the readiness check fail."""

    def __init__(self) -> None:
        super().__init__(
            "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
        )
        assert self.engine is not None
        Base.metadata.create_all(self.engine)
        self.healthy = True

    def ping(self) -> None:
        if not self.healthy:
            raise ConnectionError("connection refused")
        super().ping()


@pytest.fixture(scope="session")
def issuer() -> LocalIssuer:
    return LocalIssuer()


@pytest.fixture
def db() -> MemoryDatabase:
    return MemoryDatabase()


def _client(issuer: LocalIssuer, db: MemoryDatabase, *, docs_sign_in: bool) -> TestClient:
    settings = Settings(
        oidc_issuer_url=ISSUER_URL, oidc_audience=AUDIENCE, docs_sign_in=docs_sign_in
    )
    verifier = TokenVerifier(ISSUER_URL, AUDIENCE, keys=issuer)
    return TestClient(create_app(settings, db=db, token_verifier=verifier))


@pytest.fixture
def client(issuer: LocalIssuer, db: MemoryDatabase) -> Iterator[TestClient]:
    with _client(issuer, db, docs_sign_in=False) as client:
        yield client


@pytest.fixture
def sign_in_client(issuer: LocalIssuer, db: MemoryDatabase) -> Iterator[TestClient]:
    """The app as the chart runs it in dev, with "Sign in with Keycloak" on /docs."""
    with _client(issuer, db, docs_sign_in=True) as client:
        yield client


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def random_id() -> str:
    return str(uuid.uuid4())
