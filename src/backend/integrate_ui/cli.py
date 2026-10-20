"""Command line entry point: `integrate-ui serve [--host 127.0.0.1] [--port 8000]`."""

import argparse
import ipaddress
import os
import socket
import sys

import uvicorn

from integrate_ui.api.app import create_app
from integrate_ui.api.auth import TOKEN_ENV_VAR, generate_token, validate_token
from integrate_ui.api.security import allowed_hosts, is_loopback, normalize_allowed_host

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8000


def _port(text: str) -> int:
    try:
        value = int(text)
    except ValueError:
        raise argparse.ArgumentTypeError(
            f"invalid port {text!r}: expected an integer 0-65535"
        ) from None
    if not 0 <= value <= 65535:
        raise argparse.ArgumentTypeError(f"invalid port {value}: must be in 0-65535")
    return value


def _allowed_host(text: str) -> str:
    try:
        return normalize_allowed_host(text)
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from None


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="integrate-ui")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="start the local web server")
    serve.add_argument(
        "--host", default=DEFAULT_HOST, help="interface to bind (default: %(default)s)"
    )
    serve.add_argument(
        "--port",
        type=_port,
        default=DEFAULT_PORT,
        help="port (default: %(default)s); 0 picks a free port and prints it",
    )
    serve.add_argument(
        "--allowed-host",
        type=_allowed_host,
        action="append",
        default=[],
        metavar="NAME",
        help="extra Host name the server answers to (repeatable; bare name or IP, no port); "
        "loopback names are always allowed",
    )
    return parser


def _bind(host: str, port: int) -> socket.socket:
    """Bind the listening socket ourselves, so `--port 0` has no pick-then-bind race."""
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        if sys.platform != "win32":  # on Windows SO_REUSEADDR lets a second process steal the port
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, port))
        sock.listen(socket.SOMAXCONN)  # connections queue until uvicorn accepts: no start-up race
    except OSError:
        sock.close()
        raise
    return sock


def _wildcard_local_url(host: str, port: int) -> str | None:
    """Where this machine itself reaches a wildcard bind (`0.0.0.0`, `::`, empty), else `None`."""
    if host == "":
        return f"http://127.0.0.1:{port}"
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return None
    if not address.is_unspecified:
        return None
    return f"http://[::1]:{port}" if address.version == 6 else f"http://127.0.0.1:{port}"


def _bound_ip_host(host: str) -> str | None:
    """The `Host` form of a specific, non-loopback IP literal `--host`; `None` for a name or a wildcard.

    A browser sends an IP-literal `Host` only when the page's own address is that IP, so allowing it
    cannot be used for DNS rebinding. A host *name* can be pointed anywhere, so it is never added.
    """
    try:
        if ipaddress.ip_address(host).is_unspecified:
            return None
        return normalize_allowed_host(host)
    except ValueError:  # not an IP literal (or one with a scope id, which has no Host form)
        return None


def _launch_token() -> tuple[str, bool]:
    """`(token, generated)`: the validated `INTEGRATE_UI_TOKEN`, or a fresh random one.

    The variable is removed from this process's environment as soon as it is read, so nothing spawned
    later (job workers, the library) inherits it. An empty variable means "generate one". A bad value
    raises `ValueError` whose message never contains it.
    """
    supplied = os.environ.pop(TOKEN_ENV_VAR, "")
    if supplied == "":
        return generate_token(), True
    return validate_token(supplied), False


def _serve(host: str, port: int, extra_hosts: list[str]) -> int:
    try:
        token, generated = _launch_token()
    except ValueError as error:
        print(f"error: {TOKEN_ENV_VAR}: {error}", file=sys.stderr)
        return 2
    try:
        sock = _bind(host, port)
    except OSError as error:
        reason = error.strerror or str(error)
        print(f"error: cannot bind {host}:{port}: {reason}", file=sys.stderr)
        return 1
    with sock:
        bound = sock.getsockname()[1]
        shown = f"[{host}]" if ":" in host else host
        names = allowed_hosts(extra_hosts)
        # e.g. 127.0.0.2 or 192.168.1.5: the URL printed below must answer
        own = _bound_ip_host(host) or (shown if is_loopback(host) else None)
        if own is not None and own.lower() not in names:
            names.append(own.lower())
        # create the app before the "serving" line: a failing app never announces a server
        app = create_app(allowed_hosts=names, token=token)
        local_url = _wildcard_local_url(host, bound)
        if not is_loopback(host):
            advice = (
                f"use it locally at {local_url}; LAN clients need --allowed-host <this machine's "
                "IP or name>"
                if local_url
                else "use --allowed-host to name the host names you expect"
            )
            print(
                f"warning: serving on {host} exposes the UI and the API to the network; every API "
                "call needs the launch token, but over plain HTTP it is sent in clear text "
                f"(unsupported, at risk); {advice}",
                file=sys.stderr,
                flush=True,
            )
        base = local_url or f"http://{shown}:{bound}"
        print(f"integrate-ui serving on http://{shown}:{bound}", flush=True)
        if generated:
            print(f"integrate-ui open: {base}/#token={token}", flush=True)
        config = uvicorn.Config(app, host=host, port=bound)
        uvicorn.Server(config).run(sockets=[sock])
    return 0


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "serve":
        return _serve(args.host, args.port, args.allowed_host)
    return 0
