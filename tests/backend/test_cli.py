"""`integrate-ui serve` starts the local server, bound to loopback unless told otherwise."""

import os
import re
import socket
import subprocess
import sys

import pytest
import uvicorn
from fastapi import FastAPI
from integrate_ui.api.auth import validate_token
from integrate_ui.cli import build_parser, main

TOKEN_VAR = "INTEGRATE_UI_TOKEN"
FIXED_TOKEN = "fixed-dev-token-0123456789"
OPEN_LINE = re.compile(r"integrate-ui open: http://(.+):(\d+)/#token=([A-Za-z0-9._~-]+)\n")


@pytest.fixture(autouse=True)
def _no_inherited_token(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests start without `INTEGRATE_UI_TOKEN` (also in the child processes they spawn)."""
    monkeypatch.delenv(TOKEN_VAR, raising=False)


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
    line1, line2 = capsys.readouterr().out.splitlines(keepends=True)
    assert line1 == f"integrate-ui serving on http://127.0.0.1:{port}\n"
    assert line2 == f"integrate-ui open: http://127.0.0.1:{port}/#token={config.app.state.token}\n"


def test_serve_defaults_reach_uvicorn(served, capsys: pytest.CaptureFixture[str]):
    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    free_port = probe.getsockname()[1]
    probe.close()

    assert main(["serve", "--port", str(free_port)]) == 0

    assert capsys.readouterr().out.splitlines()[0] == (
        f"integrate-ui serving on http://127.0.0.1:{free_port}"
    )


def _spawn_serve(*args: str, env: dict[str, str] | None = None) -> subprocess.Popen[str]:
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
        env=env,
    )


def test_port_zero_prints_real_port_and_serves():
    import threading
    import urllib.error
    import urllib.request

    proc = _spawn_serve("--port", "0")
    try:
        first: list[str] = []
        reader = threading.Thread(
            target=lambda: first.extend([proc.stdout.readline(), proc.stdout.readline()])
        )
        reader.start()
        reader.join(20)
        assert first, "no line printed within 20 s"
        match = re.fullmatch(r"integrate-ui serving on http://127\.0\.0\.1:(\d+)\n", first[0])
        assert match, first[0]
        port = int(match.group(1))
        assert port > 0
        opened = OPEN_LINE.fullmatch(first[1])
        assert opened, "no open: line"
        assert (opened.group(1), int(opened.group(2))) == ("127.0.0.1", port)
        url = f"http://127.0.0.1:{port}/api/health"
        with pytest.raises(urllib.error.HTTPError) as denied:
            urllib.request.urlopen(url, timeout=20)
        assert denied.value.code == 401
        denied.value.close()
        request = urllib.request.Request(
            url, headers={"Authorization": f"Bearer {opened.group(3)}"}
        )
        with urllib.request.urlopen(request, timeout=20) as resp:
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
    "warning: serving on {host} exposes the UI and the API to the network; every API call needs the "
    "launch token, but over plain HTTP it is sent in clear text (unsupported, at risk); "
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


def _auth(config: uvicorn.Config) -> dict[str, str]:
    return {"authorization": f"Bearer {config.app.state.token}"}


def _answers(config: uvicorn.Config, host: str) -> int:
    from fastapi.testclient import TestClient

    headers = {"host": host, **_auth(config)}
    return TestClient(config.app).get("/api/health", headers=headers).status_code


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
    port = sockets[0][1]
    assert captured.out == (
        f"integrate-ui serving on http://{shown}:{port}\n"
        f"integrate-ui open: http://{shown}:{port}/#token={config.app.state.token}\n"
    )
    assert captured.err == WARNING.format(
        host=bind_host
    )  # still exactly the one warning (reworded for the token)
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
    shown = "[::]" if ":" in bind_host else bind_host
    line1, line2 = captured.out.splitlines()
    assert line1 == f"integrate-ui serving on http://{shown}:{port}"
    # the open: line names the address this machine reaches, never the wildcard
    assert (
        line2 == f"integrate-ui open: {local_url.format(port=port)}/#token={config.app.state.token}"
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
    port = sockets[0][1]
    assert captured.out == (
        f"integrate-ui serving on http://lab.example:{port}\n"
        f"integrate-ui open: http://lab.example:{port}/#token={config.app.state.token}\n"
    )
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
    client = TestClient(config.app, headers=_auth(config))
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
    client = TestClient(config.app, headers=_auth(config))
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


# --- per-launch token ---------------------------------------------------------------------------


def _read_all(capsys: pytest.CaptureFixture[str]) -> tuple[str, str]:
    captured = capsys.readouterr()
    return captured.out, captured.err


def test_generated_token_is_printed_on_line_2_only(served, capsys: pytest.CaptureFixture[str]):
    assert main(["serve", "--host", "127.0.0.1", "--port", "0"]) == 0

    ((config, sockets),) = served
    out, err = _read_all(capsys)
    port = sockets[0][1]
    assert out.splitlines(keepends=True)[0] == f"integrate-ui serving on http://127.0.0.1:{port}\n"
    match = OPEN_LINE.fullmatch(out.splitlines(keepends=True)[1])
    assert match
    assert (match.group(1), int(match.group(2))) == ("127.0.0.1", port)
    token = match.group(3)
    assert token == config.app.state.token
    assert validate_token(token) == token
    assert len(out.splitlines()) == 2
    assert err == ""  # the token never goes to stderr (and a loopback bind prints no warning)
    assert token not in err
    assert TOKEN_VAR not in os.environ


def test_each_launch_generates_a_different_token(served, capsys: pytest.CaptureFixture[str]):
    assert main(["serve", "--port", "0"]) == 0
    assert main(["serve", "--port", "0"]) == 0

    (first, _), (second, _) = served
    assert first.app.state.token != second.app.state.token


@pytest.mark.parametrize(
    ("bind_host", "shown"),
    [("127.0.0.1", "127.0.0.1"), ("localhost", "localhost"), ("::1", "[::1]")],
)
def test_line_2_uses_the_same_host_as_line_1(
    bind_host: str, shown: str, served, capsys: pytest.CaptureFixture[str]
):
    try:
        assert main(["serve", "--host", bind_host, "--port", "0"]) == 0
    except OSError:
        pytest.skip(f"cannot bind {bind_host}")

    line1, line2 = capsys.readouterr().out.splitlines()
    assert line1.removeprefix("integrate-ui serving on http://") == line2.split("/#token=")[
        0
    ].removeprefix("integrate-ui open: http://")
    assert line1.startswith(f"integrate-ui serving on http://{shown}:")


def test_a_supplied_token_is_used_and_never_printed(
    served, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    monkeypatch.setenv(TOKEN_VAR, FIXED_TOKEN)

    assert main(["serve", "--port", "0"]) == 0

    ((config, sockets),) = served
    out, err = _read_all(capsys)
    assert out == f"integrate-ui serving on http://127.0.0.1:{sockets[0][1]}\n"  # no line 2
    assert "open:" not in out
    assert FIXED_TOKEN not in out + err
    assert config.app.state.token == FIXED_TOKEN


def test_a_supplied_token_is_not_printed_on_a_non_loopback_bind_either(
    served, fake_bind, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    monkeypatch.setenv(TOKEN_VAR, FIXED_TOKEN)

    assert main(["serve", "--host", "0.0.0.0", "--port", "0"]) == 0

    out, err = _read_all(capsys)
    assert len(out.splitlines()) == 1
    assert FIXED_TOKEN not in out + err


def test_the_variable_is_removed_from_the_environment_once_read(
    served, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv(TOKEN_VAR, FIXED_TOKEN)

    assert main(["serve", "--port", "0"]) == 0

    assert TOKEN_VAR not in os.environ
    # a child process spawned afterwards does not inherit it
    child = subprocess.run(
        [sys.executable, "-c", f"import os; print(os.environ.get({TOKEN_VAR!r}, 'absent'))"],
        capture_output=True,
        text=True,
        check=True,
    )
    assert child.stdout.strip() == "absent"


def test_the_variable_is_removed_even_when_it_is_rejected(served, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv(TOKEN_VAR, "short")

    assert main(["serve", "--port", "0"]) == 2

    assert TOKEN_VAR not in os.environ


@pytest.mark.parametrize(
    ("value", "ok"),
    [
        ("a" * 15, False),
        ("a" * 16, True),
        ("a" * 128, True),
        ("a" * 129, False),
        ("a" * 15 + "#", False),
        ("a" * 15 + "&", False),
        ("a" * 15 + "%", False),
        ("a" * 15 + "+", False),
        ("a" * 15 + " ", False),
        ("a" * 15 + "é", False),
        ("a" * 15 + "日", False),
        ("AZaz09._~-AZaz09._~-", True),
    ],
    ids=lambda v: "ok" if v is True else "rejected" if v is False else f"len{len(v)}",
)
def test_env_token_charset_and_length(
    value: str,
    ok: bool,
    served,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
):
    monkeypatch.setenv(TOKEN_VAR, value)

    status = main(["serve", "--port", "0"])

    out, err = _read_all(capsys)
    if ok:
        assert status == 0
        assert served[0][0].app.state.token == value
        assert value not in out + err
        return
    assert status == 2
    assert served == []  # never serves
    assert out == ""
    assert value not in err
    lines = err.splitlines()
    assert len(lines) == 1
    assert lines[0].startswith("error: INTEGRATE_UI_TOKEN")
    assert "Traceback" not in err


def test_empty_env_token_means_generate_one(
    served, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    monkeypatch.setenv(TOKEN_VAR, "")

    assert main(["serve", "--port", "0"]) == 0

    out, _ = _read_all(capsys)
    assert OPEN_LINE.fullmatch(out.splitlines(keepends=True)[1])
    assert TOKEN_VAR not in os.environ


def test_invalid_env_token_exits_2_in_a_real_process_without_echoing_it():
    bad = "bad token with spaces #&%+ and é"
    proc = _spawn_serve("--port", "0", env={**os.environ, TOKEN_VAR: bad})
    out, err = proc.communicate(timeout=30)

    assert proc.returncode == 2
    assert out == ""
    assert "Traceback" not in err
    assert len(err.strip().splitlines()) == 1
    assert "bad token" not in err
    assert "é" not in err


def test_a_supplied_token_works_in_a_real_process_and_is_not_printed():
    import threading
    import urllib.error
    import urllib.request

    proc = _spawn_serve("--port", "0", env={**os.environ, TOKEN_VAR: FIXED_TOKEN})
    try:
        first: list[str] = []
        reader = threading.Thread(target=lambda: first.append(proc.stdout.readline()))
        reader.start()
        reader.join(20)
        match = re.fullmatch(r"integrate-ui serving on http://127\.0\.0\.1:(\d+)\n", first[0])
        assert match
        url = f"http://127.0.0.1:{match.group(1)}/api/health"
        with pytest.raises(urllib.error.HTTPError) as denied:
            urllib.request.urlopen(url, timeout=20)
        assert denied.value.code == 401
        denied.value.close()
        request = urllib.request.Request(url, headers={"Authorization": f"Bearer {FIXED_TOKEN}"})
        with urllib.request.urlopen(request, timeout=20) as resp:
            assert resp.status == 200
    finally:
        proc.terminate()
        out, err = proc.communicate(timeout=20)
    assert FIXED_TOKEN not in out + err
    assert "open:" not in out


@pytest.mark.parametrize("bind_host", ["192.168.1.5", "0.0.0.0", "lab.example"])
def test_the_non_loopback_warning_no_longer_says_unauthenticated(
    bind_host: str, served, fake_bind, capsys: pytest.CaptureFixture[str]
):
    assert main(["serve", "--host", bind_host, "--port", "0"]) == 0

    out, err = _read_all(capsys)
    lines = err.splitlines()
    assert len(lines) == 1  # one line, once
    warning = lines[0]
    assert "without authentication" not in warning
    assert "launch token" in warning
    assert "plain HTTP" in warning and "clear text" in warning
    assert "--allowed-host" in warning
    assert served[0][0].app.state.token not in err
    assert out.splitlines()[0].startswith("integrate-ui serving on http://")
