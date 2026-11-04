"""Command line entry point: `integrate-ui [serve] [PROJECT_DIR] [--host 127.0.0.1] [--port 8000]`.

`serve` is the default command: `integrate-ui` alone, or `integrate-ui PROJECT_DIR [options]`, is
`integrate-ui serve [PROJECT_DIR] [options]`.
"""

import argparse
import ipaddress
import os
import socket
import sys

import uvicorn

from integrate_ui import __version__
from integrate_ui.api.app import create_app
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


def _host(text: str) -> str:
    """A `--host` value: empty (all interfaces), or one bare host name or IP address.

    Anything else is a usage error whose message never echoes the value (it may hold control
    characters). A bracketed IPv6 literal loses its brackets: that is the form a socket binds.
    """
    if text == "":
        return text
    try:
        normalize_allowed_host(text)
    except ValueError:
        raise argparse.ArgumentTypeError(
            "invalid host: expected a bare host name or IP address "
            "(no scheme, port, path, wildcard or spaces), or an empty value for all interfaces"
        ) from None
    return text[1:-1] if text.startswith("[") and text.endswith("]") else text


# argv tokens that the top-level parser itself handles; any other first token goes to `serve`
_TOP_LEVEL_OPTIONS = frozenset({"-h", "--help", "--version"})


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="integrate-ui",
        description="Start the INTEGRATE UI workbench. `serve` is the default command:\n"
        "`integrate-ui [PROJECT_DIR] [options]` is the same as\n"
        "`integrate-ui serve [PROJECT_DIR] [options]`.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser(
        "serve", help="start the local web server that serves the GUI (the default command)"
    )
    serve.add_argument(
        "project_dir",
        nargs="?",
        metavar="PROJECT_DIR",
        help="folder to open as the project at startup (relative paths resolve against the "
        "current directory); without it, open one from the UI",
    )
    serve.add_argument(
        "--host",
        type=_host,
        default=DEFAULT_HOST,
        help="interface to bind (default: %(default)s); anything but loopback needs --allow-network",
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
    serve.add_argument(
        "--allow-network",
        action="store_true",
        help="allow --host to be a non-loopback address or name: this exposes the UI and the API "
        "to the network, and the API has no authentication",
    )
    serve.add_argument(
        "--read-only",
        action="store_true",
        help="never write into the project: saving decision results is refused (403) and the UI hides it",
    )
    parser.epilog = "The default command, serve:\n\n" + serve.format_help()
    return parser


def _with_default_command(argv: list[str], commands: frozenset[str]) -> list[str]:
    """`argv` with `serve` inserted when it names no subcommand (and is not -h/--help/--version).

    Only the first token is checked, so a project folder named `serve` is `integrate-ui serve serve`.
    """
    if argv and (argv[0] in commands or argv[0] in _TOP_LEVEL_OPTIONS):
        return argv
    return ["serve", *argv]


def _commands(parser: argparse.ArgumentParser) -> frozenset[str]:
    for action in parser._actions:  # argparse exposes subcommands no other way
        if isinstance(action, argparse._SubParsersAction):
            return frozenset(action.choices)
    return frozenset()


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


def _own_host(host: str) -> str | None:
    """The `Host` form of a non-loopback, non-wildcard `--host` (IP literal or name); else `None`.

    The URL printed for such a bind must answer. An IP literal can only come from a page at that very
    address; a host *name* typed by the user is, with `--allow-network`, an explicit choice of that name.
    """
    try:
        if ipaddress.ip_address(host).is_unspecified:
            return None
    except ValueError:  # a name
        pass
    try:
        return normalize_allowed_host(host)
    except ValueError:  # cannot happen after `_host`; fail closed anyway
        return None


def _project_dir(text: str | None) -> str | None:
    """The absolute folder for `PROJECT_DIR` (against the current directory), `None` if none was given.

    Raises `ValueError` (constant message, the value is not echoed) when it is not an existing, readable folder.
    """
    if text is None:
        return None
    try:
        path = os.path.abspath(text)
        if not os.path.isdir(path) or not os.access(path, os.R_OK | os.X_OK):
            raise ValueError
    except (ValueError, OSError):  # includes a NUL character
        raise ValueError("PROJECT_DIR is not an existing readable directory") from None
    return path


def browse_filesystem_enabled(host: str, allow_network: bool) -> bool:
    """The folder browser (`/api/fs/dirs`) lists local folders, so it is off when the server is exposed to the network."""
    return is_loopback(host) or not allow_network


def jobs_enabled(host: str, allow_network: bool) -> bool:
    """Jobs run local code on user-chosen files with no authentication: off, like the folder browser, on a network bind."""
    return is_loopback(host) or not allow_network


def _serve(
    host: str,
    port: int,
    extra_hosts: list[str],
    allow_network: bool = False,
    project_dir: str | None = None,
    read_only: bool = False,
) -> int:
    try:
        project = _project_dir(project_dir)  # before any bind: a bad folder binds nothing
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    if not is_loopback(host) and not allow_network:
        # `host` was validated by `_host`: no control characters, safe to show
        shown = host or '""'
        print(
            f"error: refusing to bind {shown}: this exposes the UI and the API "
            "(no authentication) to the network; pass --allow-network to allow it",
            file=sys.stderr,
        )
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
        # e.g. 127.0.0.2, 192.168.1.5 or myhost.lan: the URL printed below must answer
        own = shown if is_loopback(host) else _own_host(host)
        if own is not None and own.lower() not in names:
            names.append(own.lower())
        # create the app before the "serving" line: a failing app never announces a server
        app = create_app(
            allowed_hosts=names,
            browse_filesystem=browse_filesystem_enabled(host, allow_network),
            enable_jobs=jobs_enabled(host, allow_network),
            read_only=read_only,
        )
        if project is not None:
            try:
                app.state.project.open(project)
            except (
                OSError,
                ValueError,
            ):  # InvalidProjectPath is a ValueError; messages carry no path
                print("error: PROJECT_DIR cannot be opened", file=sys.stderr)
                return 2
        local_url = _wildcard_local_url(host, bound)
        if not is_loopback(host):
            advice = (
                f"use it locally at {local_url}; LAN clients need --allowed-host <this machine's "
                "IP or name>"
                if local_url
                else "use --allowed-host to name the host names you expect"
            )
            print(
                f"warning: serving on {host} exposes the UI and the API to the network; the API "
                f"has no authentication and plain HTTP is not encrypted (unsupported, at risk); {advice}",
                file=sys.stderr,
                flush=True,
            )
        print(f"integrate-ui serving on http://{shown}:{bound}", flush=True)
        config = uvicorn.Config(app, host=host, port=bound)
        uvicorn.Server(config).run(sockets=[sock])
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    tokens = sys.argv[1:] if argv is None else list(argv)
    args = parser.parse_args(_with_default_command(tokens, _commands(parser)))
    if args.command == "serve":
        return _serve(
            args.host,
            args.port,
            args.allowed_host,
            args.allow_network,
            args.project_dir,
            args.read_only,
        )
    return 0
