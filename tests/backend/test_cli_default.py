"""`serve` is the default command: `integrate-ui [PROJECT_DIR] [options]` is `integrate-ui serve ...`."""

import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from integrate_ui import __version__, cli


@pytest.fixture
def serve_calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Replace `_serve`: record its arguments, start nothing."""
    calls: list[dict[str, Any]] = []

    def fake_serve(
        host: str,
        port: int,
        extra_hosts: list[str],
        allow_network: bool = False,
        project_dir: str | None = None,
        read_only: bool = False,
    ) -> int:
        calls.append(
            {
                "host": host,
                "port": port,
                "extra_hosts": extra_hosts,
                "allow_network": allow_network,
                "project_dir": project_dir,
                "read_only": read_only,
            }
        )
        return 0

    monkeypatch.setattr(cli, "_serve", fake_serve)
    return calls


DEFAULTS = {
    "host": "127.0.0.1",
    "port": 8000,
    "extra_hosts": [],
    "allow_network": False,
    "project_dir": None,
    "read_only": False,
}


def test_no_arguments_serves_with_the_defaults(serve_calls):
    assert cli.main([]) == 0
    assert serve_calls == [DEFAULTS]


def test_no_argv_reads_sys_argv(serve_calls, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(sys, "argv", ["integrate-ui"])
    assert cli.main() == 0
    assert serve_calls == [DEFAULTS]


def test_a_project_dir_without_a_subcommand_is_served(serve_calls, tmp_path: Path):
    assert cli.main([str(tmp_path)]) == 0
    assert serve_calls == [{**DEFAULTS, "project_dir": str(tmp_path)}]


def test_options_without_a_subcommand_are_served(serve_calls, tmp_path: Path):
    argv = [str(tmp_path), "--port", "9001", "--read-only", "--allowed-host", "lab.example"]
    assert cli.main(argv) == 0
    assert serve_calls == [
        {
            **DEFAULTS,
            "port": 9001,
            "read_only": True,
            "extra_hosts": ["lab.example"],
            "project_dir": str(tmp_path),
        }
    ]


def test_options_alone_are_served(serve_calls):
    assert cli.main(["--port", "0", "--host", "::1"]) == 0
    assert serve_calls == [{**DEFAULTS, "port": 0, "host": "::1"}]


def test_explicit_serve_still_works(serve_calls, tmp_path: Path):
    assert cli.main(["serve", str(tmp_path), "--port", "9002"]) == 0
    assert serve_calls == [{**DEFAULTS, "port": 9002, "project_dir": str(tmp_path)}]


def test_explicit_serve_alone_still_works(serve_calls):
    assert cli.main(["serve"]) == 0
    assert serve_calls == [DEFAULTS]


def test_a_project_folder_named_serve_works_after_the_subcommand(serve_calls):
    assert cli.main(["serve", "serve"]) == 0
    assert serve_calls == [{**DEFAULTS, "project_dir": "serve"}]


def test_a_bad_option_without_a_subcommand_is_a_usage_error(
    serve_calls, capsys: pytest.CaptureFixture[str]
):
    with pytest.raises(SystemExit) as raised:
        cli.main(["--port", "70000"])
    assert raised.value.code == 2
    assert "invalid port" in capsys.readouterr().err
    assert serve_calls == []


def test_version_prints_the_package_version(serve_calls, capsys: pytest.CaptureFixture[str]):
    with pytest.raises(SystemExit) as raised:
        cli.main(["--version"])
    assert raised.value.code == 0
    assert capsys.readouterr().out == f"integrate-ui {__version__}\n"
    assert serve_calls == []


def test_help_shows_the_serve_options_and_the_default(
    serve_calls, capsys: pytest.CaptureFixture[str]
):
    with pytest.raises(SystemExit) as raised:
        cli.main(["--help"])
    assert raised.value.code == 0
    out = capsys.readouterr().out
    assert "default command" in out
    for option in ("--host", "--port", "--allowed-host", "--allow-network", "--read-only"):
        assert option in out
    assert serve_calls == []


def _run_module(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "integrate_ui", *args],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def test_python_dash_m_shows_the_same_help():
    proc = _run_module("--help")
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.startswith("usage: integrate-ui")
    assert "default command" in proc.stdout
    assert "--read-only" in proc.stdout


def test_python_dash_m_prints_the_version():
    proc = _run_module("--version")
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout == f"integrate-ui {__version__}\n"
