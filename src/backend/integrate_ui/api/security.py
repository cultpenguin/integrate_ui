"""Request guards for the local server (host allow-list, JSON-only mutations). This module never imports `integrate`.

The server is a local tool; `api/auth.py` adds the per-launch bearer token. A web page open in the user's browser can make the
browser send requests to `127.0.0.1`; a rebinding attacker can even make those requests carry the
attacker's own `Host`. Accepting only loopback `Host` values (plus names the user lists with
`--allowed-host`) stops that. There is deliberately no CORS middleware: the UI is served same-origin
(and the Vite dev server proxies `/api`), so no cross-origin caller is ever legitimate.

A web page can also make the browser send a "simple" cross-site request (a form post, or a fetch with
`text/plain` or no Content-Type) without any CORS preflight. `JsonOnlyMutations` refuses every mutating
`/api` request that is not `application/json`, which a page on another origin cannot send without a
preflight (and a preflight gets no CORS answer).
"""

import ipaddress
import re
from collections.abc import Sequence

from starlette.datastructures import Headers
from starlette.responses import JSONResponse, PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# Exactly what `Host:` carries for these names, without the port. Starlette keeps the brackets of an
# IPv6 literal (`[::1]:8000` parses to host `[::1]`).
LOOPBACK_HOSTS: tuple[str, ...] = ("127.0.0.1", "localhost", "[::1]")

_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
# ASCII only: under Unicode case folding `[a-z]` would also match the Kelvin sign and the long s.
_HOSTNAME = re.compile(rf"{_LABEL}(?:\.{_LABEL})*", re.IGNORECASE | re.ASCII)

# The grammar of a `Host` header (RFC 3986 `reg-name` or a bracketed IP literal, optional decimal port),
# the same one Starlette applies; copied here so no private Starlette API is imported.
_HOST_HEADER = re.compile(
    r"(?P<host>[a-z0-9._~%!$&'()*+,;=-]+"
    r"|\[(?:(?P<ipv6>[a-f0-9]*:[a-f0-9.:]+)|(?-i:v)[a-f0-9]+\.[a-z0-9._~!$&'()*+,;=:-]+)\])"
    r"(?::(?P<port>[0-9]+))?",
    re.IGNORECASE | re.ASCII,
)


def _host_of(header: str) -> str | None:
    """The host part of a `Host` header value (brackets of an IP literal kept), or `None` if invalid."""
    match = _HOST_HEADER.fullmatch(header)
    if match is None:
        return None
    if match["ipv6"] is not None:
        try:
            ipaddress.IPv6Address(match["ipv6"])
        except ValueError:
            return None
    return match["host"]


def _unbracket(host: str) -> str:
    return host[1:-1] if host.startswith("[") and host.endswith("]") else host


def is_loopback(host: str) -> bool:
    """True for `localhost` (any case) and loopback IP literals (`127.0.0.0/8`, `::1`, bracketed or not)."""
    name = _unbracket(host)
    if name.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def normalize_allowed_host(value: str) -> str:
    """The `Host` form of a bare host name or IP; `ValueError` for anything else.

    No scheme, port, path, whitespace, wildcard or trailing dot is accepted: this goes straight into
    the allow-list, so it must be exactly one host.
    """
    if "%" not in value and ":" in value:
        try:  # IPv6, with or without brackets
            return f"[{ipaddress.IPv6Address(_unbracket(value))}]"
        except ValueError:
            pass
    elif _HOSTNAME.fullmatch(value) and len(value) <= 253:
        try:
            return str(ipaddress.IPv4Address(value))
        except ValueError:
            pass
        # Browsers read an all-numeric host as an IPv4 address (`1.2.3` is 1.2.0.3): refuse the ambiguous ones.
        if not all(label.isdigit() for label in value.split(".")):
            return value.lower()
    raise ValueError(
        f"invalid host {value!r}: expected a bare host name or IP address "
        "(no scheme, port, path, wildcard or spaces)"
    )


def allowed_hosts(extra: Sequence[str] = ()) -> list[str]:
    """The loopback names plus `extra` (validated, lower-cased, without duplicates)."""
    result = list(LOOPBACK_HOSTS)
    for value in extra:
        host = normalize_allowed_host(value)
        if host not in result:
            result.append(host)
    return result


class AllowedHostMiddleware:
    """Pure-ASGI host check: exact, case-insensitive match against a fixed list, fail closed.

    No wildcards and no `www.` redirect. A missing, empty, unparsable or repeated `Host` header is
    rejected with `400 Invalid host header` (a constant body that never echoes the host), and the port is
    ignored (it is not a security boundary on a loopback server). `X-Forwarded-Host` and `Forwarded` are
    never consulted. Other scope types (`lifespan`) pass through.
    """

    def __init__(self, app: ASGIApp, allowed_hosts: Sequence[str]) -> None:
        if not allowed_hosts or any("*" in pattern for pattern in allowed_hosts):
            raise ValueError("the host allow-list must be non-empty and contain no wildcards")
        self.app = app
        self.allowed_hosts = frozenset(h.lower() for h in allowed_hosts)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        values = Headers(scope=scope).getlist("host")
        host = _host_of(values[0]) if len(values) == 1 else None
        if host is not None and host.lower() in self.allowed_hosts:
            await self.app(scope, receive, send)
            return
        await PlainTextResponse("Invalid host header", status_code=400)(scope, receive, send)


_MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
JSON_ONLY_DETAIL = "mutating requests must use Content-Type: application/json"


def _is_api_path(path: str) -> bool:
    return path == "/api" or path.startswith("/api/")


def _is_json_content_type(values: list[str]) -> bool:
    """Exactly one `Content-Type` header whose media type (parameters ignored) is `application/json`."""
    if len(values) != 1:  # missing, or repeated (a proxy and the app could pick different ones)
        return False
    return values[0].split(";", 1)[0].strip().lower() == "application/json"


class JsonOnlyMutations:
    """Pure-ASGI guard: `POST`, `PUT`, `PATCH` and `DELETE` under `/api` must declare `application/json`.

    Answers `415` before the route (and before any body is read or buffered) otherwise. It applies even
    to requests without a body: a cross-site `POST` with no Content-Type is a CORS "simple request".
    `GET`, `HEAD`, `OPTIONS` and every non-`/api` path (the single-page app) are untouched.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] == "http"
            and scope["method"] in _MUTATING_METHODS
            and _is_api_path(scope["path"])
            and not _is_json_content_type(Headers(scope=scope).getlist("content-type"))
        ):
            await JSONResponse({"detail": JSON_ONLY_DETAIL}, status_code=415)(scope, receive, send)
            return
        await self.app(scope, receive, send)
