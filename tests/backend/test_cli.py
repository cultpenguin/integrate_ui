"""`integrate-ui serve` starts the local server, bound to loopback unless told otherwise."""

from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from integrate_ui.cli import build_parser, main


def test_serve_defaults_to_loopback():
    args = build_parser().parse_args(["serve"])

    assert args.host == "127.0.0.1"
    assert args.port == 8000


def test_serve_calls_uvicorn(monkeypatch: pytest.MonkeyPatch):
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)

    exit_code = main(["serve", "--host", "0.0.0.0", "--port", "9123"])

    assert exit_code == 0
    run.assert_called_once()
    (app,) = run.call_args.args
    assert isinstance(app, FastAPI)
    assert run.call_args.kwargs == {"host": "0.0.0.0", "port": 9123}


def test_serve_defaults_reach_uvicorn(monkeypatch: pytest.MonkeyPatch):
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)

    assert main(["serve"]) == 0

    assert run.call_args.kwargs == {"host": "127.0.0.1", "port": 8000}
