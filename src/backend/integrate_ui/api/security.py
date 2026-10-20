"""Host allow-list for the local server (DNS-rebinding defence). This module never imports `integrate`.

The server is a local tool without authentication. A web page open in the user's browser can make the
browser send requests to `127.0.0.1`; a rebinding attacker can even make those requests carry the
attacker's own `Host`. Accepting only loopback `Host` values (plus names the user lists with
`--allowed-host`) stops that. There is deliberately no CORS middleware: the UI is served same-origin
(and the Vite dev server proxies `/api`), so no cross-origin caller is ever legitimate.
"""

import ipaddress
import re
from collections.abc import Sequence

from starlette._utils import parse_host_header
from starlette.datastructures import Headers
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# Exactly what `Host:` carries for these names, without the port. Starlette keeps the brackets of an
# IPv6 literal (`[::1]:8000` parses to host `[::1]`).
LOOPBACK_HOSTS: tuple[str, ...] = ("127.0.0.1", "localhost", "[::1]")

_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_HOSTNAME = re.compile(rf"{_LABEL}(?:\.{_LABEL})*", re.IGNORECASE)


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


class AllowedHostMiddleware(TrustedHostMiddleware):
    """`TrustedHostMiddleware` made strict: exact, case-insensitive host match, fail closed.

    Starlette's own check compares the host case-sensitively (`LOCALHOST` would be refused) and
    redirects `x` to `www.x` when `www.x` is allowed; neither is wanted here. A missing, empty,
    unparsable or repeated `Host` header is rejected, and the port is ignored (it is not a security
    boundary on a loopback server). `X-Forwarded-Host` and `Forwarded` are never consulted.
    """

    def __init__(self, app: ASGIApp, allowed_hosts: Sequence[str]) -> None:
        if not allowed_hosts or any("*" in pattern for pattern in allowed_hosts):
            raise ValueError("the host allow-list must be non-empty and contain no wildcards")
        super().__init__(app, allowed_hosts=[h.lower() for h in allowed_hosts], www_redirect=False)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        values = Headers(scope=scope).getlist("host")
        parsed = parse_host_header(values[0]) if len(values) == 1 else None
        if parsed is not None and parsed.host.lower() in self.allowed_hosts:
            await self.app(scope, receive, send)
            return
        await PlainTextResponse("Invalid host header", status_code=400)(scope, receive, send)
