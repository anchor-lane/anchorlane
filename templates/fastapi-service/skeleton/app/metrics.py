"""RED metrics with the names and labels all Anchorlane services share (service contract, "Metrics")."""

import re
import time

from prometheus_client import Counter, Histogram, disable_created_metrics
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Same series as the Node templates: no extra *_created samples.
disable_created_metrics()

_LABELS = ("method", "route", "status")

requests_total = Counter(
    "http_requests_total",
    "HTTP requests handled, by route template and status code.",
    _LABELS,
)
request_duration = Histogram(
    "http_request_duration_seconds",
    "HTTP request duration in seconds, by route template and status code.",
    _LABELS,
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10),
)

_PARAM = re.compile(r"\{(\w+)(?::\w+)?\}")


def route_of(scope: Scope) -> str:
    """The matched route template, written like the Node services (`/items/:id`), never the raw
    path, to keep label cardinality low."""
    route = scope.get("route")  # set by FastAPI's own routes
    if route is None and (endpoint := scope.get("endpoint")) is not None:
        # Plain Starlette routes (/openapi.json, /docs) only record the endpoint.
        routes = getattr(scope.get("app"), "routes", ())
        route = next((r for r in routes if getattr(r, "endpoint", None) is endpoint), None)
    path = getattr(route, "path_format", None)
    if not isinstance(path, str):
        return "unmatched"
    return _PARAM.sub(r":\1", path)


class MetricsMiddleware:
    """Counts and times every HTTP request once the router has matched it."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        status = 500
        start = time.perf_counter()

        async def send_wrapper(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            labels = (scope["method"], route_of(scope), str(status))
            requests_total.labels(*labels).inc()
            request_duration.labels(*labels).observe(time.perf_counter() - start)
