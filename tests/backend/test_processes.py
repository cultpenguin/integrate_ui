"""`integrate_ui.processes.kill_tree`: the whole tree of a worker ends (POSIX group; Windows `taskkill /T`)."""

import subprocess
import sys
import time

import pytest
from integrate_ui import processes


def test_posix_kills_the_session_group():
    if not hasattr(processes.os, "killpg"):
        pytest.skip("POSIX only")
    child = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True
    )
    processes.kill_tree(child.pid, child)
    assert child.wait(10) != 0


class Recorder:
    def __init__(self) -> None:
        self.killed = False

    def kill(self) -> None:
        self.killed = True


def test_windows_uses_taskkill_on_the_tree_and_falls_back_to_the_process(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.delattr(processes.os, "killpg", raising=False)
    monkeypatch.setattr(processes, "WINDOWS", True)
    calls: list[list[str]] = []
    code = {"value": 0}

    def run(argv: list[str], **kw: object) -> subprocess.CompletedProcess[bytes]:
        calls.append(argv)
        return subprocess.CompletedProcess(argv, code["value"])

    monkeypatch.setattr(processes.subprocess, "run", run)
    process = Recorder()
    processes.kill_tree(1234, process)
    assert calls == [["taskkill", "/T", "/F", "/PID", "1234"]] and process.killed is False
    code["value"] = 128  # taskkill failed: the worker itself is still ended
    processes.kill_tree(1234, process)
    assert process.killed is True


def test_a_gone_process_is_no_error(monkeypatch: pytest.MonkeyPatch):
    def gone(pid: int, sig: int) -> None:
        raise ProcessLookupError

    monkeypatch.setattr(processes.os, "killpg", gone, raising=False)
    processes.kill_tree(999999)
    time.sleep(0)
