"""Ending a worker together with every process it started (no `integrate` import).

POSIX: the worker leads its own session (`start_new_session=True`), so one `killpg` ends the group. Windows has no
process groups for this: `taskkill /T /F` ends the worker's whole process tree (the library's multiprocessing pools
included), with `TerminateProcess` of the worker itself as the fallback when `taskkill` is not available.
"""

import contextlib
import os
import signal
import subprocess
import sys

WINDOWS = sys.platform == "win32"


def kill_tree(pid: int, fallback: object = None) -> None:
    """Kill the process `pid` and its children. `fallback`: an object with `kill()` (the Popen) for Windows."""
    with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
        if hasattr(os, "killpg"):
            os.killpg(pid, getattr(signal, "SIGKILL", 9))
            return
        if WINDOWS:
            done = subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(pid)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),  # no console flash
            )
            if done.returncode == 0:
                return
        if fallback is not None:
            fallback.kill()  # type: ignore[attr-defined]
