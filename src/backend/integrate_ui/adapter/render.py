"""Render the library's own figure of an HDF5 file in a worker process (AGENT.md rules 1, 2, 9; no `integrate` import).

`FigureRenderer.figure(path, root, kind)` starts `python -m integrate_ui.adapter.render_worker` (the only code that
imports the library and matplotlib) with `asyncio.create_subprocess_exec`, so the server stays responsive:

- scrubbed environment: only `PATH`, `HOME`, `LANG`, `MPLBACKEND=Agg` and a private `MPLCONFIGDIR` (plus `SYSTEMROOT`
  on Windows); the working directory is a private temp dir, so the library cannot write into the project;
- at most `MAX_PARALLEL` renders at a time, a hard `TIMEOUT_SECONDS` limit (the whole process group is killed), a
  `MAX_PNG_BYTES` cap and a PNG signature check on the output;
- stdout and stderr go to a log file in the private dir; only the last line, sanitised, is logged, never returned;
- an in-memory LRU (`CACHE_ENTRIES`) keyed by relative path, size, mtime_ns and kind. A POST figure also depends on
  the PRIOR and DATA files it references; changing those does not invalidate the entry (known limit).

Raises `FigureFailed`, `FigureTimeout`, `NoFigure`; callers map them to constant HTTP errors.
"""

import asyncio
import contextlib
import logging
import os
import shutil
import signal
import sys
import tempfile
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

from integrate_ui.adapter.library import sanitize_error_text
from integrate_ui.adapter.render_worker import KINDS, WORK_DEPTH, call_text

logger = logging.getLogger("integrate_ui.adapter")

TIMEOUT_SECONDS = 60.0
MAX_PARALLEL = 2
MAX_PNG_BYTES = 20 * 1024 * 1024
CACHE_ENTRIES = 8
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


class FigureFailed(Exception):
    """The worker failed, wrote no valid PNG or too large a one."""


class NoFigure(Exception):
    """The library has no figure for this file type (FORWARD, UNKNOWN)."""


class FigureTimeout(Exception):
    """The worker did not finish within `TIMEOUT_SECONDS`."""


@dataclass(frozen=True)
class Figure:
    png: bytes
    call: str


def worker_argv(
    kind: str, file: Path, out: Path, root: Path, selector: str | None = None
) -> list[str]:
    """The worker command line (a module-level function so tests can substitute a fake worker)."""
    return [
        sys.executable,
        "-m",
        "integrate_ui.adapter.render_worker",
        kind,
        str(file),
        str(out),
        str(root),
        *([selector] if selector else []),
    ]


def _environment(config_dir: Path) -> dict[str, str]:
    env = {key: os.environ[key] for key in ("PATH", "HOME", "LANG") if key in os.environ}
    if sys.platform == "win32" and "SYSTEMROOT" in os.environ:
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    env["MPLBACKEND"] = "Agg"
    env["MPLCONFIGDIR"] = str(config_dir)
    return env


def _kill(process: asyncio.subprocess.Process) -> None:
    with contextlib.suppress(ProcessLookupError, PermissionError):
        if hasattr(os, "killpg"):
            os.killpg(process.pid, signal.SIGKILL)
        else:  # Windows: no process groups here
            process.kill()


def _log_last_line(log: Path) -> None:
    try:
        tail = log.read_bytes()[-4096:].decode("utf-8", "replace").strip().splitlines()
    except OSError:
        return
    if tail:
        logger.warning("figure worker output (last line): %s", sanitize_error_text(tail[-1]))


def figure_selector(
    kind: str,
    model: int | None,
    data_key: str | None,
    sounding: int | None,
    data_id: int | None = None,
) -> str | None:
    """The worker's selector argument (`name=value`, comma-joined) from the validated query values.

    One the type lacks is a failure: `model` for PRIOR and POST_STATS, `data_key` for DATA, `sounding` for DATA,
    POST_FIT and POST_STATS, `data_id` for POST_FIT.
    """
    chosen = [
        (("PRIOR", "POST_STATS"), "im", model),
        (("DATA",), "Dkey", data_key),
        (("POST_FIT",), "id", data_id),
        (("DATA", "POST_FIT", "POST_STATS"), "sounding", sounding),
    ]
    given = [(kinds, name, value) for kinds, name, value in chosen if value is not None]
    if any(kind not in kinds for kinds, _, _ in given):
        raise FigureFailed("figure could not be rendered")
    return ",".join(f"{name}={value}" for _, name, value in given) or None


class FigureRenderer:
    """Renders figures; holds the LRU cache and the concurrency limit (one instance per app)."""

    def __init__(self) -> None:
        self._cache: OrderedDict[tuple[str, int, int, str, str], Figure] = OrderedDict()
        self._semaphore: asyncio.Semaphore | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    def _limit(self) -> asyncio.Semaphore:
        loop = asyncio.get_running_loop()
        if self._semaphore is None or self._loop is not loop:  # one semaphore per event loop
            self._semaphore, self._loop = asyncio.Semaphore(MAX_PARALLEL), loop
        return self._semaphore

    async def figure(
        self,
        file: Path,
        root: Path,
        relative: str,
        kind: str,
        model: int | None = None,
        data_key: str | None = None,
        sounding: int | None = None,
        data_id: int | None = None,
    ) -> Figure:
        """The figure of `file` (a regular file of `kind` inside `root`); `relative` only keys the cache.

        `model` (PRIOR, library `im`, 1-based), `data_key` (DATA, library `Dkey`) and `sounding` (DATA, 0-based index,
        drawn as a window of soundings via `i_plot`) are already validated by the route; one that does not apply to `kind` is `FigureFailed`. The worker gets them as one argv value (a sounding outside the file is a worker failure).
        """
        if kind not in KINDS:
            raise NoFigure("no figure for this file type")
        selector = figure_selector(kind, model, data_key, sounding, data_id)
        info = os.stat(file)
        key = (relative, info.st_size, info.st_mtime_ns, kind, selector or "")
        cached = self._cache.get(key)
        if cached is not None:
            self._cache.move_to_end(key)
            return cached
        async with self._limit():
            figure = await self._render(file, root, kind, selector)
        self._cache[key] = figure
        while len(self._cache) > CACHE_ENTRIES:
            self._cache.popitem(last=False)
        return figure

    async def _render(self, file: Path, root: Path, kind: str, selector: str | None) -> Figure:
        private = Path(tempfile.mkdtemp(prefix="integrate-ui-figure-"))
        try:
            return await self._run(file, root, kind, private, selector)
        finally:
            await asyncio.to_thread(shutil.rmtree, private, True)

    async def _run(
        self, file: Path, root: Path, kind: str, private: Path, selector: str | None
    ) -> Figure:
        config = private / "mpl"
        config.mkdir()
        work = private.joinpath(*(f"w{i}" for i in range(WORK_DEPTH)))
        work.mkdir(parents=True)
        out, log = private / "figure.png", private / "worker.log"
        argv = worker_argv(kind, file, out, root, selector)
        with log.open("wb") as sink:
            process = await asyncio.create_subprocess_exec(
                *argv,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=sink,
                stderr=sink,
                env=_environment(config),
                cwd=work,
                start_new_session=hasattr(os, "killpg"),
            )
            try:
                await asyncio.wait_for(process.wait(), TIMEOUT_SECONDS)
            except TimeoutError:
                _kill(process)
                await process.wait()
                logger.warning("a figure render timed out after %s s", TIMEOUT_SECONDS)
                raise FigureTimeout("figure timed out") from None
            finally:
                if (
                    process.returncode is None
                ):  # cancelled (client gone): do not leave the worker running
                    _kill(process)
                    await process.wait()
        if process.returncode != 0:
            _log_last_line(log)
            raise FigureFailed("figure could not be rendered")
        png = await asyncio.to_thread(self._read_png, out)
        return Figure(png=png, call=call_text(kind, selector))

    @staticmethod
    def _read_png(out: Path) -> bytes:
        try:
            if out.stat().st_size > MAX_PNG_BYTES:
                logger.warning("a figure render produced a PNG over the size cap")
                raise FigureFailed("figure could not be rendered")
            data = out.read_bytes()
        except OSError:
            raise FigureFailed("figure could not be rendered") from None
        if not data.startswith(PNG_MAGIC):
            logger.warning("a figure render produced a file that is not a PNG")
            raise FigureFailed("figure could not be rendered")
        return data
