"""`integrate-ui serve` starts the local server, bound to loopback unless told otherwise."""

import re
import socket
import subprocess
import sys

import pytest
import uvicorn
from fastapi import FastAPI
from integrate_ui.cli import build_parser, main


def test_serve_defaults_to_loopback():
    args = build_parser().parse_args(["serve"])

    assert args.host == "127.0.0.1"
    assert args.port == 8000


def test_serve_accepts_port_zero():
    assert build_parser().parse_args(["serve", "--port", "0"]).port == 0


@pytest.fixture
def served(monkeypatch: pytest.MonkeyPatch) -> list[tuple[uvicorn.Config, list[tuple[str, int]]]]:
    """Replace `uvicorn.Server.run` so `main` binds for real but never serves."""
    calls: list[tuple[uvicorn.Config, list[tuple[str, int]]]] = []

    def fake_run(self: uvicorn.Server, sockets: list[socket.socket] | None = None) -> None:
        assert sockets
        calls.append((self.config, [s.getsockname() for s in sockets]))

    monkeypatch.setattr(uvicorn.Server, "run", fake_run)
    return calls


def test_serve_hands_bound_socket_to_uvicorn(served, capsys: pytest.CaptureFixture[str]):
    assert main(["serve", "--host", "127.0.0.1", "--port", "0"]) == 0

    ((config, sockets),) = served
    assert isinstance(config.app, FastAPI)
    port = sockets[0][1]
    assert port != 0
    assert capsys.readouterr().out == f"integrate-ui serving on http://127.0.0.1:{port}\n"


def test_serve_defaults_reach_uvicorn(served, capsys: pytest.CaptureFixture[str]):
    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    free_port = probe.getsockname()[1]
    probe.close()

    assert main(["serve", "--port", str(free_port)]) == 0

    assert (
        capsys.readouterr().out.strip() == f"integrate-ui serving on http://127.0.0.1:{free_port}"
    )


def _spawn_serve(*args: str) -> subprocess.Popen[str]:
    return subprocess.Popen(
        [
            sys.executable,
            "-c",
            "from integrate_ui.cli import main; raise SystemExit(main())",
            "serve",
            *args,
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def test_port_zero_prints_real_port_and_serves():
    import threading
    import urllib.request

    proc = _spawn_serve("--port", "0")
    try:
        first: list[str] = []
        reader = threading.Thread(target=lambda: first.append(proc.stdout.readline()))
        reader.start()
        reader.join(20)
        assert first, "no line printed within 20 s"
        match = re.fullmatch(r"integrate-ui serving on http://127\.0\.0\.1:(\d+)\n", first[0])
        assert match, first[0]
        port = int(match.group(1))
        assert port > 0
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=20) as resp:
            assert resp.status == 200
    finally:
        proc.terminate()
        proc.wait(timeout=20)
        proc.stdout.close()
        proc.stderr.close()


def test_busy_fixed_port_exits_1_with_one_line_error():
    with socket.socket() as busy:
        busy.bind(("127.0.0.1", 0))
        busy.listen()
        port = busy.getsockname()[1]
        proc = _spawn_serve("--port", str(port))
        out, err = proc.communicate(timeout=30)

    assert proc.returncode == 1
    assert out == ""
    assert "Traceback" not in err
    lines = err.strip().splitlines()
    assert len(lines) == 1
    assert lines[0].startswith(f"error: cannot bind 127.0.0.1:{port}: ")


@pytest.mark.parametrize("port", ["70000", "-1", "65536"])
def test_out_of_range_port_is_a_usage_error(port: str):
    proc = _spawn_serve(f"--port={port}")
    out, err = proc.communicate(timeout=30)

    assert proc.returncode == 2
    assert out == ""
    assert "Traceback" not in err
    last = err.strip().splitlines()[-1]
    assert "port" in last
    assert "0-65535" in last


def test_port_zero_and_max_are_valid():
    parser = build_parser()

    assert parser.parse_args(["serve", "--port", "0"]).port == 0
    assert parser.parse_args(["serve", "--port", "65535"]).port == 65535


def test_failing_app_construction_prints_no_serving_line(
    served, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    def boom(**_: object) -> FastAPI:
        raise RuntimeError("app construction failed")

    monkeypatch.setattr("integrate_ui.cli.create_app", boom)

    with pytest.raises(RuntimeError, match="app construction failed"):
        main(["serve", "--port", "0"])

    assert "serving" not in capsys.readouterr().out


# --- loopback hardening -------------------------------------------------------------------------

WARNING = (
    "warning: serving on {host} exposes the UI and the API to the network without authentication; "
    "use --allowed-host to name the host names you expect\n"
)


@pytest.fixture
def fake_bind(monkeypatch: pytest.MonkeyPatch) -> None:
    """Bind to loopback whatever `--host` says, so non-local addresses can be tested safely."""

    def bind(host: str, port: int) -> socket.socket:
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        return sock

    monkeypatch.setattr("integrate_ui.cli._bind", bind)


def _answers(config: uvicorn.Config, host: str) -> int:
    from fastapi.testclient import TestClient

    return TestClient(config.app).get("/api/health", headers={"host": host}).status_code


@pytest.mark.parametrize(
    ("bind_host", "shown", "good_hosts", "bad_hosts"),
    [
        (
            "192.168.1.5",
            "192.168.1.5",
            ["192.168.1.5", "192.168.1.5:9", "localhost"],
            ["192.168.1.6"],
        ),
        ("2001:db8::1", "[2001:db8::1]", ["[2001:db8::1]", "[2001:db8::1]:9"], ["[2001:db8::2]"]),
        ("2001:DB8::1", "[2001:DB8::1]", ["[2001:db8::1]:9"], ["evil.example"]),
    ],
)
def test_specific_ip_host_is_reachable_at_its_printed_url(
    bind_host: str,
    shown: str,
    good_hosts: list[str],
    bad_hosts: list[str],
    served,
    fake_bind,
    capsys: pytest.CaptureFixture[str],
):
    assert main(["serve", "--host", bind_host, "--port", "0"]) == 0

    ((config, sockets),) = served
    captured = capsys.readouterr()
    assert captured.out == f"integrate-ui serving on http://{shown}:{sockets[0][1]}\n"
    assert captured.err == WARNING.format(
        host=bind_host
    )  # still exactly the one, unchanged warning
    for host in good_hosts:
        assert _answers(config, host) == 200, host
    for host in [*bad_hosts, "evil.example"]:
        assert _answers(config, host) == 400, host


@pytest.mark.parametrize(
    ("bind_host", "local_url"),
    [("0.0.0.0", "http://127.0.0.1:{port}"), ("::", "http://[::1]:{port}")],
)
def test_wildcard_bind_warns_once_with_the_local_url_and_the_lan_hint(
    bind_host: str, local_url: str, served, fake_bind, capsys: pytest.CaptureFixture[str]
):
    assert main(["serve", "--host", bind_host, "--port", "0"]) == 0

    ((config, sockets),) = served
    port = sockets[0][1]
    captured = capsys.readouterr()
    assert (
        captured.out
        == f"integrate-ui serving on http://{'[::]' if ':' in bind_host else bind_host}:{port}\n"
    )
    lines = captured.err.splitlines()
    assert len(lines) == 1
    assert lines[0].startswith(f"warning: serving on {bind_host} exposes the UI and the API")
    assert local_url.format(port=port) in lines[0]
    assert "--allowed-host" in lines[0]
    assert "this machine" in lines[0]
    assert _answers(config, f"{bind_host}:{port}") == 400  # a wildcard is never an allowed Host
    assert _answers(config, "192.168.1.5") == 400
    assert _answers(config, "127.0.0.1") == 200


def test_hostname_host_is_never_auto_allowed(served, fake_bind, capsys: pytest.CaptureFixture[str]):
    assert main(["serve", "--host", "lab.example", "--port", "0"]) == 0

    ((config, sockets),) = served
    captured = capsys.readouterr()
    assert captured.err == WARNING.format(host="lab.example")
    assert captured.out == f"integrate-ui serving on http://lab.example:{sockets[0][1]}\n"
    assert _answers(config, "lab.example") == 400
    assert _answers(config, "localhost") == 200


def test_allowed_host_still_adds_to_an_ip_host(served, fake_bind):
    assert main(["serve", "--host", "192.168.1.5", "--allowed-host", "box", "--port", "0"]) == 0

    ((config, _),) = served
    assert _answers(config, "box") == 200
    assert _answers(config, "192.168.1.5") == 200


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "::1", "127.0.0.2"])
def test_loopback_host_prints_no_warning(host: str, served, capsys: pytest.CaptureFixture[str]):
    try:
        assert main(["serve", "--host", host, "--port", "0"]) == 0
    except OSError:  # no IPv6 / no 127.0.0.2 on this machine
        pytest.skip(f"cannot bind {host}")

    captured = capsys.readouterr()
    assert captured.err == ""
    assert captured.out.startswith("integrate-ui serving on http://")


def test_allowed_host_is_repeatable_and_defaults_to_empty():
    parser = build_parser()

    assert parser.parse_args(["serve"]).allowed_host == []
    args = parser.parse_args(
        ["serve", "--allowed-host", "Lab.Example", "--allowed-host", "10.0.0.5"]
    )
    assert args.allowed_host == ["lab.example", "10.0.0.5"]


def test_allowed_hosts_reach_the_app(served, monkeypatch: pytest.MonkeyPatch):
    from fastapi.testclient import TestClient

    assert (
        main(["serve", "--port", "0", "--allowed-host", "lab.example", "--allowed-host", "box"])
        == 0
    )

    ((config, _),) = served
    client = TestClient(config.app)
    for host, status in [
        ("lab.example:8000", 200),
        ("box", 200),
        ("localhost", 200),
        ("evil.example", 400),
    ]:
        assert client.get("/api/health", headers={"host": host}).status_code == status, host


def test_loopback_bind_host_outside_the_default_list_is_allowed(served):
    from fastapi.testclient import TestClient

    try:
        assert main(["serve", "--host", "127.0.0.2", "--port", "0"]) == 0
    except OSError:
        pytest.skip("cannot bind 127.0.0.2")

    ((config, _),) = served
    client = TestClient(config.app)
    assert client.get("/api/health", headers={"host": "127.0.0.2:9"}).status_code == 200
    assert client.get("/api/health", headers={"host": "evil.example"}).status_code == 400


@pytest.mark.parametrize(
    "value",
    [
        "http://lab.example",
        "lab.example:8000",
        "lab.example/path",
        "lab example",
        "",
        "*",
    ],
)
def test_bad_allowed_host_is_a_usage_error(value: str):
    proc = _spawn_serve(f"--allowed-host={value}", "--port", "0")
    out, err = proc.communicate(timeout=30)

    assert proc.returncode == 2
    assert out == ""
    assert "Traceback" not in err
    assert "--allowed-host" in err.strip().splitlines()[-1]
