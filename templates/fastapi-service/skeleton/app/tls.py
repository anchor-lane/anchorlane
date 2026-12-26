"""Trust for outbound HTTPS (service contract, "Trust")."""

import os
import ssl
from pathlib import Path

import certifi


def ssl_context() -> ssl.SSLContext:
    """Public CAs (certifi) plus the platform CA when present.

    In the cluster SSL_CERT_FILE points at the anchor-ca ConfigMap (the local CA that signs
    Keycloak's certificate). The ConfigMap is optional, so a missing file is skipped. Use this
    context for any HTTPS client the service adds.
    """
    context = ssl.create_default_context(cafile=certifi.where())
    extra = os.environ.get("SSL_CERT_FILE")
    if extra and Path(extra).is_file():
        context.load_verify_locations(cafile=extra)
    return context
