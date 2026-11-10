"""Module jobs (ADR-0014): `module_preview` (the call at the preview size into a private temp file) and `module` (the
run that adds a new file to the project root). Same mechanics as `jobs/registry.py`: a worker subprocess per job
(`adapter/module_worker.py`, a fresh interpreter in its own process group), a monitor thread that polls progress,
cancel and the timeout, constant error codes, `error_detail` only for an exception the library raised.

- A run: the server checks the values (`modules.calls.prepare`), takes the free name (`_2`, ... when the asked one is
  taken), draws a seed when none is given, builds the Copy-as-Python text ONCE, creates the staging folder
  `.integrate-ui-staging/<job id>/` (`project/module_outputs.py`) and starts the worker with `f_prior_h5` = the staging
  file. On success the final name is reserved (`O_EXCL`; if it was taken meanwhile, the next `_n` and the
  provenance's call text is updated to it) and the staged file is `os.replace`d onto it. On cancel, failure, timeout,
  project change or shutdown the staging folder is removed; no file of the job is left at a final name.
- A preview never touches the project. A done preview with the same module, values and seed is returned again
  instead of a new job (a cache of the kept jobs).
- At most `MAX_RUNNING` workers at once (others queue), at most `MAX_JOBS` kept (the least recently used finished
  one is evicted). Removing a finished run from the list never touches its written file.

This module never imports `integrate`.
"""

import json
import logging
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import weakref
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from integrate_ui import __version__
from integrate_ui.adapter import module_worker, query_job
from integrate_ui.adapter.library import library_error_detail, sanitize_error_text
from integrate_ui.jobs.errors import NoJobResult, NoSuchJob, TooManyJobs
from integrate_ui.jobs.models import (
    ERROR_TEXT,
    JobErrorCode,
    JobProgress,
    JobState,
    JobStatus,
    ModuleJobInfo,
    ModuleJobRequest,
    ModulePreviewJobRequest,
    ModulePreviewResult,
    ModuleRunResult,
    PriorModelFact,
)
from integrate_ui.modules.calls import TEMP, ModuleCall, free_name
from integrate_ui.modules.prior_generic import MAX_SEED
from integrate_ui.project import module_outputs

logger = logging.getLogger("integrate_ui.jobs")

MAX_JOBS = 8
MAX_RUNNING = 2
POLL_SECONDS = 0.1
PREVIEW_FILE = "preview.h5"
DEFAULT_RUN_TIMEOUT = 3600.0
DEFAULT_PREVIEW_TIMEOUT = 120.0
FINISHED: tuple[JobState, ...] = ("done", "failed", "cancelled")


def worker_argv(private: Path) -> list[str]:
    """The worker command line (a module-level function so tests can substitute a fake worker)."""
    return [sys.executable, "-m", "integrate_ui.adapter.module_worker", str(private)]


def timeout(preview: bool) -> float:
    name = "INTEGRATE_UI_PREVIEW_TIMEOUT" if preview else "INTEGRATE_UI_MODULE_TIMEOUT"
    default = DEFAULT_PREVIEW_TIMEOUT if preview else DEFAULT_RUN_TIMEOUT
    try:
        value = float(os.environ[name])
        return value if value > 0 else default
    except (KeyError, ValueError):
        return default


def new_seed() -> int:
    return secrets.randbelow(MAX_SEED + 1)


@dataclass
class ModuleJob:
    id: str
    request: ModuleJobRequest | ModulePreviewJobRequest
    call: ModuleCall  # with the seed and (runs) the output name of the text
    private: Path
    root: Path | None = None  # runs: the project root
    requested: str | None = None  # runs: the name asked for (or the default)
    staged: Path | None = None  # runs: the staging file
    cache_key: str | None = None  # previews
    state: JobState = "queued"
    error_code: JobErrorCode | None = None
    error_detail: str | None = None
    done: int = 0
    total: int = 0
    phase: str | None = None
    started: datetime | None = None
    finished: datetime | None = None
    output: str | None = None  # runs: the final name once placed
    run_result: ModuleRunResult | None = None
    preview_result: ModulePreviewResult | None = None
    cancel_requested: bool = False
    process: subprocess.Popen[bytes] | None = field(default=None, repr=False)

    @property
    def is_preview(self) -> bool:
        return self.request.kind == "module_preview"

    def info(self) -> ModuleJobInfo:
        call = self.call
        if self.is_preview:
            return ModuleJobInfo(
                module=call.module_id,
                params=call.library_kwargs(),
                seed=call.seed or 0,
                n=call.n,
                call_line=call.call_line(TEMP),
            )
        shown = call.with_output(self.output) if self.output else call
        return ModuleJobInfo(
            module=call.module_id,
            params=call.library_kwargs(),
            seed=call.seed or 0,
            n=call.n,
            requested_output=self.requested,
            output=self.output,
            call_line=shown.call_line(),
            python=shown.python(),
        )

    def status(self) -> JobStatus:
        info = self.info()
        n = self.call.n
        total = self.total or n
        done = total if self.state == "done" else min(self.done, total)
        unit = None
        if self.total:
            unit = "percent" if self.total == 100 and n != 100 else "realizations"
        return JobStatus(
            id=self.id,
            kind=self.request.kind,
            state=self.state,
            error_code=self.error_code,
            error=ERROR_TEXT[self.error_code] if self.error_code else None,
            error_detail=self.error_detail if self.error_code == "library_error" else None,
            progress=JobProgress(
                done=done,
                total=total,
                fraction=done / total if total else 1.0,
                unit=unit,  # type: ignore[arg-type]
                phase=self.phase,  # type: ignore[arg-type]
            ),
            started=self.started,
            finished=self.finished,
            question_text=f"{self.call.function}, N={n:,}"
            + (" (preview)" if self.is_preview else ""),
            library_calls=[info.call_line],
            n_soundings=0,
            module=info,
            module_result=self.run_result,
            preview_result=self.preview_result,
        )


def _kill(process: subprocess.Popen[bytes]) -> None:
    try:
        if hasattr(os, "killpg"):
            os.killpg(process.pid, 9)
        else:
            process.kill()
    except (ProcessLookupError, PermissionError):
        pass


def _discard(job: ModuleJob) -> None:
    if job.root is not None:
        module_outputs.discard(job.root, job.id)


def _release(jobs: "OrderedDict[str, ModuleJob]") -> None:
    for job in list(jobs.values()):
        job.cancel_requested = True
        if job.process is not None and job.process.poll() is None:
            _kill(job.process)
            try:
                job.process.wait(5)
            except subprocess.TimeoutExpired:
                pass
        _discard(job)  # only `.integrate-ui-staging/<id>/`; a placed file is never touched
        shutil.rmtree(job.private, ignore_errors=True)
    jobs.clear()


def _log_last_line(log: Path) -> None:
    try:
        tail = log.read_bytes()[-4096:].decode("utf-8", "replace").strip().splitlines()
    except OSError:
        return
    if tail:
        logger.warning("module worker output (last line): %s", sanitize_error_text(tail[-1]))


class ModuleJobs:
    """The module jobs of one app (thread-safe)."""

    def __init__(self, max_jobs: int = MAX_JOBS, max_running: int = MAX_RUNNING) -> None:
        self._max_jobs, self._max_running = max_jobs, max_running
        self._jobs: OrderedDict[str, ModuleJob] = OrderedDict()
        self._lock = threading.RLock()
        self._finalizer = weakref.finalize(self, _release, self._jobs)

    # -- submit -------------------------------------------------------------------------------------

    def submit_preview(self, request: ModulePreviewJobRequest, call: ModuleCall) -> JobStatus:
        """Queue a preview of `call` (N already the preview's); a kept done preview of the same key is reused."""
        seed = call.seed if call.seed is not None else new_seed()
        call = call.with_seed(seed)
        key = json.dumps([call.module_id, call.kwargs, seed], default=str)
        with self._lock:
            for job in self._jobs.values():
                if job.cache_key == key and job.state == "done":
                    self._jobs.move_to_end(job.id)
                    return job.status()
            self._make_room()
            job_id = secrets.token_hex(8)
            private = self._private()
            out = private / PREVIEW_FILE
            spec = self._spec("preview", request.params, None, call, out, None)
            spec["overrides"] = {"N": call.n}
            job = ModuleJob(job_id, request, call, private, cache_key=key)
            return self._start(job, spec)

    def submit_run(self, request: ModuleJobRequest, call: ModuleCall, root: Path) -> JobStatus:
        """Queue a run of `call` (its output is the asked or default name) writing into `root`."""
        seed = call.seed if call.seed is not None else new_seed()
        call = call.with_seed(seed)
        with self._lock:
            self._make_room()
            requested = call.output
            free = free_name(root, requested)
            if free is None:
                raise module_outputs.NoFreeName("no free name")
            call = call.with_output(free)
            job_id = secrets.token_hex(8)
            private = self._private()
            try:
                staged = module_outputs.make_staging(root, job_id)
            except BaseException:
                shutil.rmtree(private, ignore_errors=True)
                raise
            spec = self._spec("run", request.params, request.output, call, staged, call.python())
            spec["output_final"] = free
            job = ModuleJob(
                job_id, request, call, private, root=root, requested=requested, staged=staged
            )
            try:
                return self._start(job, spec)
            except BaseException:
                module_outputs.discard(root, job_id)
                raise

    # -- the routes' operations ---------------------------------------------------------------------

    def has(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._jobs

    def status(self, job_id: str) -> JobStatus:
        with self._lock:
            return self._get(job_id).status()

    def cancel(self, job_id: str) -> JobStatus:
        """Stop a queued or running job (nothing of it stays in the project); a finished job is forgotten (a
        written file stays)."""
        with self._lock:
            job = self._get(job_id)
            if job.state in FINISHED:
                status = job.status()
                shutil.rmtree(job.private, ignore_errors=True)
                del self._jobs[job_id]
                return status
            job.cancel_requested = True
            if job.process is not None:
                _kill(job.process)
            self._finish(job, "cancelled", "cancelled")
            self._pump()
            return job.status()

    def preview(self, job_id: str) -> tuple[ModuleJob, Path]:
        """The done preview job and its file (`NoJobResult` otherwise)."""
        with self._lock:
            job = self._get(job_id)
            if job.state != "done" or not job.is_preview:
                raise NoJobResult("the job has no result")
            return job, job.private / PREVIEW_FILE

    def preview_cost(self, job_id: str) -> tuple[ModuleJob, int]:
        """A done preview's job and file bytes (for the estimate)."""
        job, _ = self.preview(job_id)
        assert job.preview_result is not None
        return job, job.preview_result.file_bytes

    def clear(self) -> None:
        """Kill all workers, remove their staging folders and forget all jobs (project closed or replaced)."""
        with self._lock:
            _release(self._jobs)

    shutdown = clear

    # -- internals ----------------------------------------------------------------------------------

    @staticmethod
    def _private() -> Path:
        private = Path(tempfile.mkdtemp(prefix="integrate-ui-module-"))
        (private / "mpl").mkdir()
        (private / module_worker.WORK).mkdir()
        return private

    @staticmethod
    def _spec(
        mode: str,
        params: dict[str, Any],
        output: str | None,
        call: ModuleCall,
        out: Path,
        python: str | None,
    ) -> dict[str, Any]:
        return {
            "mode": mode,
            "module": call.module_id,
            "params": params,
            "output": output,
            "overrides": {},
            "seed": call.seed,
            "out": str(out),
            "python": python,
            "app_version": __version__,
        }

    def _start(self, job: ModuleJob, spec: dict[str, Any]) -> JobStatus:
        try:
            (job.private / module_worker.SPEC).write_text(json.dumps(spec))
        except OSError:
            shutil.rmtree(job.private, ignore_errors=True)
            raise
        self._jobs[job.id] = job
        self._pump()
        return job.status()

    def _get(self, job_id: str) -> ModuleJob:
        job = self._jobs.get(job_id)
        if job is None:
            raise NoSuchJob("no such job")
        self._jobs.move_to_end(job_id)
        return job

    def _make_room(self) -> None:
        while len(self._jobs) >= self._max_jobs:
            victim = next((j for j in self._jobs.values() if j.state in FINISHED), None)
            if victim is None:
                raise TooManyJobs("too many jobs")
            shutil.rmtree(victim.private, ignore_errors=True)
            del self._jobs[victim.id]

    def _pump(self) -> None:
        running = sum(1 for j in self._jobs.values() if j.state == "running")
        for job in list(self._jobs.values()):
            if running >= self._max_running:
                break
            if job.state == "queued":
                job.state, job.started = "running", datetime.now(UTC)
                running += 1
                threading.Thread(target=self._monitor, args=(job,), daemon=True).start()

    def _finish(self, job: ModuleJob, state: JobState, code: JobErrorCode | None = None) -> None:
        job.state, job.error_code, job.finished = state, code, datetime.now(UTC)
        job.error_detail = None
        if state != "done":
            _discard(job)

    def _read_progress(self, job: ModuleJob) -> None:
        try:
            value = json.loads((job.private / module_worker.PROGRESS).read_text())
            done, total = int(value["done"]), int(value["total"])
        except (OSError, ValueError, KeyError, TypeError):
            return
        if total <= 0 or done < 0:
            return
        if total != job.total:  # the library changed its scale (sharp): no monotonic carry-over
            job.total, job.done = total, min(done, total)
        else:
            job.done = max(job.done, min(done, total))
        phase = value.get("phase")
        job.phase = phase if phase in module_worker.PHASES else None

    def _monitor(self, job: ModuleJob) -> None:
        log = job.private / "worker.log"
        code: JobErrorCode | None = "library_error"
        try:
            deadline = time.monotonic() + timeout(job.is_preview)
            if job.cancel_requested:
                return
            with log.open("wb") as sink:
                process = subprocess.Popen(
                    worker_argv(job.private),
                    stdin=subprocess.DEVNULL,
                    stdout=sink,
                    stderr=sink,
                    env=query_job.worker_environment(job.private / "mpl"),
                    cwd=job.private / module_worker.WORK,
                    start_new_session=hasattr(os, "killpg"),
                )
                with self._lock:
                    job.process = process
                    if job.cancel_requested:
                        _kill(process)
                timed_out = False
                while True:
                    try:
                        process.wait(POLL_SECONDS)
                        break
                    except subprocess.TimeoutExpired:
                        pass
                    with self._lock:
                        self._read_progress(job)
                    if time.monotonic() > deadline and not timed_out:
                        timed_out = True
                        _kill(process)
            with self._lock:
                self._read_progress(job)
                code = self._outcome(job, process.returncode, timed_out)
            if code in ("library_error", "out_of_memory"):
                _log_last_line(log)
        except Exception:
            logger.exception("a module job monitor failed")
            code = "library_error"
        finally:
            with self._lock:
                if job.state == "running":
                    self._finish(job, "failed", code or "library_error")
                self._pump()

    def _outcome(self, job: ModuleJob, returncode: int, timed_out: bool) -> JobErrorCode | None:
        if job.cancel_requested:
            self._finish(job, "cancelled", "cancelled")
            return "cancelled"
        if timed_out:
            self._finish(job, "failed", "timed_out")
            return "timed_out"
        if returncode == 0:
            try:
                self._complete(job)
            except Exception:
                logger.exception("a module job could not be completed")
                self._finish(job, "failed", "library_error")
                return "library_error"
            self._finish(job, "done")
            return None
        code: JobErrorCode = (
            "out_of_memory" if returncode in (module_worker.EXIT_MEMORY, -9) else "library_error"
        )
        self._finish(job, "failed", code)
        if returncode == module_worker.EXIT_ERROR:
            job.error_detail = self._error_detail(job)
        return code

    @staticmethod
    def _error_detail(job: ModuleJob) -> str | None:
        try:
            value = json.loads((job.private / module_worker.ERROR).read_text())["detail"]
        except (OSError, ValueError, KeyError, TypeError):
            return None
        return library_error_detail(value) or None if isinstance(value, str) else None

    def _complete(self, job: ModuleJob) -> None:
        """Read the worker's meta; a run's file is moved to its final name (call with the lock held)."""
        meta = json.loads((job.private / module_worker.META).read_text())
        models = [PriorModelFact(**m) for m in meta["models"]]
        if job.is_preview:
            job.preview_result = ModulePreviewResult(
                n=job.call.n,
                models=models,
                file_bytes=int(meta["file_bytes"]),
                library_seconds=float(meta["library_seconds"]),
                peak_memory_bytes=meta.get("peak_memory_bytes"),
            )
            return
        assert job.root is not None and job.staged is not None
        module_outputs.check_staged(job.staged)
        name = module_outputs.reserve(job.root, job.call.output)
        try:
            if (
                name != job.call.output
            ):  # taken since the start: the provenance names the file it is in
                renamed = job.call.with_output(name)
                module_worker.rename_in_provenance(job.staged, renamed.python(), name)
            size = job.staged.stat().st_size
            module_outputs.move_onto(job.root, job.staged, name)
        except BaseException:
            module_outputs.release(job.root, name)
            raise
        module_outputs.discard(job.root, job.id)
        job.output = name
        started = job.started or datetime.now(UTC)
        job.run_result = ModuleRunResult(
            path=name,
            file_bytes=size,
            seconds=(datetime.now(UTC) - started).total_seconds(),
            renamed=name != job.requested,
            models=models,
        )
