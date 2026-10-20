"""Security headers and a strict Content-Security-Policy on every HTTP response. Never imports `integrate`.

`SecurityHeadersMiddleware` is the outermost layer of the app, so the host check (400), the token check (401),
the JSON-only guard (415), routing errors (404) and the 503 "not built" page all carry the same headers.
The headers are SET, not merged: any header of the same name an inner layer produced is removed first, so no
inner response can weaken the policy and no header is ever emitted twice.

The policy is `script-src 'self'` and `style-src 'self'` everywhere: no inline script, no inline style, no
third-party origin. Should a page ever demonstrably need `'unsafe-inline'`, it may only be added to `style-src`
for that page, with a comment and a note in ADR-0009 (never to `script-src`).
"""

from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

CONTENT_SECURITY_POLICY = (
    "default-src 'none'; "
    "script-src 'self'; "
    "style-src 'self'; "
    "img-src 'self' data:; "
    "font-src 'self'; "
    "connect-src 'self'; "
    "base-uri 'none'; "
    "form-action 'none'; "
    "frame-ancestors 'none'; "
    "object-src 'none'"
)

SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"Content-Security-Policy", CONTENT_SECURITY_POLICY.encode("latin-1")),
    (b"X-Content-Type-Options", b"nosniff"),
    (b"Referrer-Policy", b"no-referrer"),
    (b"X-Frame-Options", b"DENY"),
    (b"Cross-Origin-Opener-Policy", b"same-origin"),
    (b"Cross-Origin-Resource-Policy", b"same-origin"),
    (b"Permissions-Policy", b"camera=(), microphone=(), geolocation=(), payment=(), usb=()"),
)

_OWN_NAMES = frozenset(name.lower() for name, _ in SECURITY_HEADERS)


class SecurityHeadersMiddleware:
    """Pure-ASGI: on `http.response.start`, drop every header named like ours, then append ours.

    Only `http` scopes are wrapped; `websocket` and `lifespan` pass through untouched. Body messages
    (streaming, file responses, HEAD) are forwarded as they are.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                kept = [
                    (k, v) for k, v in message.get("headers", ()) if k.lower() not in _OWN_NAMES
                ]
                message = {**message, "headers": [*kept, *SECURITY_HEADERS]}
            await send(message)

        await self.app(scope, receive, send_with_headers)


def server_error_handler(request: Request, exc: Exception) -> PlainTextResponse:
    """The 500 answer, with the same headers.

    Starlette's `ServerErrorMiddleware` sits outside every user middleware, so an unhandled error is answered
    outside `SecurityHeadersMiddleware`; the handler registered for `Exception` runs there and sets them itself.
    The body is constant (no exception text); the error is still re-raised for the server log.
    """
    return PlainTextResponse("Internal Server Error", status_code=500, headers=_header_dict())


def _header_dict() -> dict[str, str]:
    return {name.decode("latin-1"): value.decode("latin-1") for name, value in SECURITY_HEADERS}
