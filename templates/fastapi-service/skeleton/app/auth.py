"""Keycloak JWT validation (service contract, "Auth")."""

from dataclasses import dataclass
from typing import Annotated, Any, Protocol

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.tls import ssl_context

# Asymmetric algorithms only: a token signed with a shared secret (HS*) is never accepted.
_ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"]


class InvalidTokenError(Exception):
    """The caller's token is unusable (401). JWKS fetch failures are not (500)."""


class SigningKeys(Protocol):
    def get_signing_key_from_jwt(self, token: str) -> jwt.PyJWK: ...


@dataclass(frozen=True)
class AccessToken:
    subject: str | None
    roles: frozenset[str]
    claims: dict[str, Any]


class TokenVerifier:
    """Checks the signature against the realm JWKS, `iss`, `exp`, and `aud`/`azp` = the
    service's client ID."""

    def __init__(self, issuer_url: str, audience: str, keys: SigningKeys | None = None) -> None:
        self.issuer_url = issuer_url
        self.audience = audience
        # Caches the key set and refetches it when a token names an unknown key ID.
        self.keys = keys or jwt.PyJWKClient(
            f"{issuer_url}/protocol/openid-connect/certs",
            ssl_context=ssl_context(),
            timeout=5,
        )

    def verify(self, token: str) -> AccessToken:
        try:
            key = self.keys.get_signing_key_from_jwt(token)
            claims: dict[str, Any] = jwt.decode(
                token,
                key=key,
                algorithms=_ALGORITHMS,
                issuer=self.issuer_url,
                options={"require": ["exp", "iss"], "verify_aud": False},
            )
        except jwt.PyJWKClientConnectionError:
            raise  # our problem, not the caller's
        except jwt.PyJWTError as error:
            raise InvalidTokenError(str(error)) from error

        aud = claims.get("aud", [])
        audiences = [aud] if isinstance(aud, str) else list(aud)
        if self.audience not in audiences and claims.get("azp") != self.audience:
            raise InvalidTokenError("token was not issued for this service")
        return AccessToken(claims.get("sub"), _roles_of(claims, self.audience), claims)


def _roles_of(claims: dict[str, Any], client_id: str) -> frozenset[str]:
    """Keycloak puts client roles in `resource_access.<client id>.roles` and realm roles in
    `realm_access.roles`; both count."""
    found: set[str] = set()
    for holder in (
        claims.get("realm_access"),
        (claims.get("resource_access") or {}).get(client_id),
    ):
        roles = holder.get("roles") if isinstance(holder, dict) else None
        if isinstance(roles, list):
            found.update(role for role in roles if isinstance(role, str))
    return frozenset(found)


_bearer = HTTPBearer(
    auto_error=False, scheme_name="bearer", description="Keycloak access token (realm anchor)"
)


def require_role(role: str):
    """Dependency: 401 without a valid token, 403 without `role`. Returns the verified token.

    It is a plain function, so FastAPI runs it in the threadpool and the (cached, blocking)
    JWKS fetch never blocks the event loop.
    """

    def dependency(
        request: Request,
        credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    ) -> AccessToken:
        if credentials is None or credentials.scheme.lower() != "bearer":
            raise _unauthorized("Bearer token required")
        verifier: TokenVerifier = request.app.state.token_verifier
        try:
            user = verifier.verify(credentials.credentials)
        except InvalidTokenError as error:
            raise _unauthorized(str(error)) from error
        if role not in user.roles:
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Role {role} required")
        return user

    return dependency


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status.HTTP_401_UNAUTHORIZED, detail, headers={"WWW-Authenticate": "Bearer"}
    )
