"""Per-launch bearer token for every `/api` call (ADR-0009). This module never imports `integrate`.

One random token per server launch, held in memory only. `TokenAuthMiddleware` answers `401` to any
`/api` request that does not carry exactly one `Authorization: Bearer <token>` header, except `GET` of the
two documentation paths. The token is never accepted from a query string or a cookie, never read from
the request body, and never appears in a response, a header, or an error message.
"""

import hashlib
import hmac
import re
import secrets

from fastapi import Request
from fastapi.security import HTTPBearer
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

TOKEN_ENV_VAR = "INTEGRATE_UI_TOKEN"
TOKEN_MIN_LENGTH = 16
TOKEN_MAX_LENGTH = 128
UNAUTHORIZED_DETAIL = "missing or invalid token"
# Public by design: the schema holds no token, and the docs page is how a developer finds the API.
# Exactly these two paths, `GET` only; any other spelling or method is protected (ReDoc is gone: `/api/redoc` is
# an unknown `/api` path now).
EXEMPT_PATHS = frozenset({"/api/docs", "/api/openapi.json"})

_TOKEN_CHARSET = re.compile(r"[A-Za-z0-9._~-]+", re.ASCII)
_BEARER_PREFIX = b"bearer "  # scheme compared case-insensitively, then exactly one space


def generate_token() -> str:
    """A fresh random token (43 characters of `[A-Za-z0-9_-]`)."""
    return secrets.token_urlsafe(32)


def validate_token(value: str) -> str:
    """Return `value` if it is a usable token, else raise `ValueError`.

    Usable: 16 to 128 characters, only `[A-Za-z0-9._~-]` (safe in a URL fragment without escaping). The
    error message states the rule and never contains the value or any part of it.
    """
    if not TOKEN_MIN_LENGTH <= len(value) <= TOKEN_MAX_LENGTH:
        raise ValueError(
            f"a token must be {TOKEN_MIN_LENGTH} to {TOKEN_MAX_LENGTH} characters long "
            "(the value is not shown)"
        )
    if _TOKEN_CHARSET.fullmatch(value) is None:
        raise ValueError(
            "a token may only contain the characters A-Z a-z 0-9 . _ ~ - (the value is not shown)"
        )
    return value


def _is_api_path(path: str) -> bool:
    return path == "/api" or path.startswith("/api/")


def _digest(value: bytes) -> bytes:
    return hashlib.sha256(value).digest()


class TokenAuthMiddleware:
    """Pure-ASGI bearer-token check for everything under `/api`.

    - `http` under `/api` (any method, `OPTIONS` included) needs exactly one `Authorization` header
      `Bearer <token>` (scheme case-insensitive, exactly one space), else `401` with a constant JSON body
      and `WWW-Authenticate: Bearer`. The body of the request is never read.
    - `websocket` under `/api` is always refused: closed before it is accepted, with or without a token
      (a browser cannot set `Authorization` on a WebSocket, and the token may not travel in a query string
      or cookie; progress streaming uses `fetch`).
    - Every other path (the single-page app) and `lifespan` pass through untouched.

    The comparison is `hmac.compare_digest` on SHA-256 digests, so it takes the same time for a token of
    any length. Order in the app: host check, then this, then the JSON-only check.
    """

    def __init__(self, app: ASGIApp, token: str) -> None:
        self.app = app
        self._expected = _digest(validate_token(token).encode("ascii"))

    def _authorised(self, scope: Scope) -> bool:
        values = [value for name, value in scope["headers"] if name.lower() == b"authorization"]
        if len(values) != 1:
            return False
        header = values[0]
        if header[: len(_BEARER_PREFIX)].lower() != _BEARER_PREFIX:
            return False
        presented = header[len(_BEARER_PREFIX) :]
        # Compare always, so that a wrong, empty or very long value costs the same.
        matches = hmac.compare_digest(_digest(presented), self._expected)
        return matches and presented != b""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope["type"]
        if kind == "websocket" and _is_api_path(scope["path"]):
            # Before accept, the server answers the handshake with HTTP 403.
            await send({"type": "websocket.close", "code": 1008})
            return
        if kind == "http" and _is_api_path(scope["path"]):
            exempt = scope["method"] == "GET" and scope["path"] in EXEMPT_PATHS
            if not exempt and not self._authorised(scope):
                response = JSONResponse(
                    {"detail": UNAUTHORIZED_DETAIL},
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


class BearerDocumentation(HTTPBearer):
    """Declares the bearer scheme in the OpenAPI document and nothing else.

    The check itself is `TokenAuthMiddleware`; this dependency does not read the header, so the contract
    can describe the scheme without a second, possibly different, implementation of the check.
    """

    def __init__(self) -> None:
        super().__init__(
            scheme_name="BearerAuth",
            auto_error=False,
            description="The per-launch token printed by `integrate-ui serve`.",
        )

    async def __call__(self, request: Request) -> None:  # type: ignore[override]
        return None
