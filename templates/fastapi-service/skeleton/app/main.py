"""Application factory: probes, metrics, OpenAPI, auth and the example resource."""

import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Response, status
from fastapi.concurrency import run_in_threadpool
from prometheus_client import CONTENT_TYPE_LATEST, REGISTRY, generate_latest
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import service
from app.auth import TokenVerifier
from app.config import Settings
from app.db import Database
from app.items.router import router as items_router
from app.log import trace_id, trace_id_of
from app.metrics import MetricsMiddleware
from app.openapi import add_docs, add_oauth2

log = logging.getLogger("app")


def create_app(
    settings: Settings | None = None,
    *,
    db: Database | None = None,
    token_verifier: TokenVerifier | None = None,
) -> FastAPI:
    """Builds the app from the environment; tests pass their own database and verifier."""
    settings = settings or Settings()  # type: ignore[call-arg]  # read from the environment
    db = db or Database(settings.database_url)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        db.close()

    app = FastAPI(
        title=service.NAME,
        description=service.DESCRIPTION,
        version=service.VERSION,
        lifespan=lifespan,
        openapi_url="/openapi.json",
        docs_url=None,  # app/openapi.py serves /docs without a CDN
        redoc_url=None,
    )
    app.state.db = db
    app.state.token_verifier = token_verifier or TokenVerifier(
        settings.oidc_issuer_url, settings.oidc_audience
    )

    # Probes and metrics (service contract, "Runtime"); unauthenticated, not in the OpenAPI.
    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/readyz", include_in_schema=False)
    async def readyz(response: Response) -> dict[str, str]:
        try:
            await run_in_threadpool(db.ping)
        except Exception:
            log.warning("readiness check failed", exc_info=True)
            response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
            return {"status": "unavailable"}
        return {"status": "ok"}

    @app.get("/metrics", include_in_schema=False)
    def metrics() -> Response:
        return Response(generate_latest(REGISTRY), media_type=CONTENT_TYPE_LATEST)

    app.include_router(items_router)
    add_docs(app, settings.oidc_audience if settings.docs_sign_in else None)
    if settings.docs_sign_in:
        add_oauth2(app, settings.oidc_issuer_url)

    # Outermost first: request logs (with trace_id) wrap the metrics.
    app.add_middleware(MetricsMiddleware)
    app.add_middleware(RequestLogMiddleware)
    return app


class RequestLogMiddleware:
    """One JSON line per request (probes and /metrics excluded); trace_id on every line logged
    while the request runs."""

    quiet_paths = frozenset({"/healthz", "/readyz", "/metrics"})

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope["headers"])
        token = trace_id.set(trace_id_of(headers.get(b"traceparent", b"").decode("latin-1")))
        status_code = 500
        start = time.perf_counter()

        async def send_wrapper(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            if scope["path"] not in self.quiet_paths:
                log.info(
                    "request completed",
                    extra={
                        "method": scope["method"],
                        "url": scope["path"],
                        "status": status_code,
                        "duration_ms": round((time.perf_counter() - start) * 1000, 1),
                    },
                )
            trace_id.reset(token)
