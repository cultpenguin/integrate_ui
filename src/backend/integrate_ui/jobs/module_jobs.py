"""Module jobs (ADR-0014, ADR-0015): `module_preview` (the call at the preview size into a private temp folder) and
`module` (the run that adds a new file to the project root). Same mechanics as `jobs/registry.py`: a worker subprocess
per job (`adapter/module_worker.py`, a fresh interpreter in its own process group), a monitor thread that polls
progress, cancel and the timeout, constant error codes, `error_detail` only for an exception the library raised.

Two families share it: the generic prior generators (`modules.calls.ModuleCall`) and `integrate_rejection`
(`modules.inversion_rejection.RejectionCall`).

- A run: the server checks the values, takes the free name (`_2`, ... when the asked one is taken), draws a seed when
  none is given, builds the Copy-as-Python text ONCE, creates the staging folder `.integrate-ui-staging/<job id>/`
  (`project/module_outputs.py`) and starts the worker with the output = the staging file. An inversion runs with
  the working directory `.integrate-ui-staging/<job id>/work/`, where the project-relative names of its DATA and PRIOR
  are symlinks to the project files (the library stores the names as passed and its statistics step opens them
  relative to the working directory; R-B6). On success the final name is reserved (`O_EXCL`; if it was taken
  meanwhile, the next `_n` and the provenance's call text is updated to it) and the staged file is `os.replace`d onto
  it, where the relative names resolve again. On cancel, failure, timeout, project change or shutdown the staging
  folder is removed; no file of the job is left at a final name.
- A preview never touches the project (an inversion preview: the same links in its private `work/` folder). A done
  preview with the same module, values and seed is returned again instead of a new job (a cache of the kept jobs).
- Cancel (ADR-0015): a polite stop first (SIGTERM: the worker raises `KeyboardInterrupt`, so the library's `finally`
  frees its shared memory), then a kill of the process group after `STOP_GRACE` seconds; after the worker is gone the
  server unlinks every shared-memory segment it recorded (`shm.txt`; the library's pool leaves them in `/dev/shm` on a
  kill, R-B7) and removes the staging folder. Windows: no polite stop (the process is killed).
- At most `MAX_RUNNING` workers at once (others queue), at most `MAX_JOBS` kept (the least recently used finished
  one is evicted). Removing a finished run from the list never touches its written file.

This module never imports `integrate`.
"""

import contextlib
import json
import logging
import os
import re
import secrets
import shutil
import signal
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
    PreviewSounding,
    PriorModelFact,
)
from integrate_ui.modules.calls import TEMP, ModuleCall, free_name
from integrate_ui.modules.inversion_rejection import OUTPUT_ARGUMENT as POST_ARGUMENT
from integrate_ui.modules.inversion_rejection import RejectionCall
from integrate_ui.modules.prior_generic import MAX_SEED
from integrate_ui.project import module_outputs
from integrate_ui.project.paths import validate_relative_path

logger = logging.getLogger("integrate_ui.jobs")

MAX_JOBS = 8
MAX_RUNNING = 2
POLL_SECONDS = 0.1
PREVIEW_FILE = "preview.h5"
DEFAULT_RUN_TIMEOUT = 3600.0
DEFAULT_PREVIEW_TIMEOUT = 120.0
STOP_GRACE = 5.0  # seconds between the polite stop and the kill (ADR-0015)
FINISHED: tuple[JobState, ...] = ("done", "failed", "cancelled")
_SEGMENT = re.compile(r"[A-Za-z0-9_.-]{1,200}")
INDETERMINATE = ("initializing", "saving", "post_processing")

Call = ModuleCall | RejectionCall
Links = list[tuple[str, Path]]  # (project-relative name, absolute target)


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


def lay_links(cwd: Path, links: Links) -> None:
    """Symlinks at the project-relative names below `cwd` to the (absolute, resolved) project files."""
    for relative, target in links:
        segments = validate_relative_path(relative)
        if not segments or not target.is_absolute():
            raise ValueError("bad link")
        link = cwd.joinpath(*segments)
        link.parent.mkdir(parents=True, exist_ok=True)
        if not os.path.lexists(link):
            os.symlink(target, link)


def unlink_segments(names_file: Path) -> int:
    """Unlink the shared-memory segments named in `names_file` that still exist; the number removed."""
    try:
        names = names_file.read_text(encoding="ascii").split()
    except (OSError, UnicodeDecodeError):
        return 0
    from multiprocessing import shared_memory

    removed = 0
    for name in dict.fromkeys(names):
        if not _SEGMENT.fullmatch(name.lstrip("/")):
            continue
        extra: dict[str, Any] = {"track": False} if sys.version_info >= (3, 13) else {}
        try:
            segment = shared_memory.SharedMemory(name=name.lstrip("/"), create=False, **extra)
        except (OSError, ValueError):
            continue  # gone already (the library's `finally` ran)
        with contextlib.suppress(OSError):
            segment.close()
            segment.unlink()
            removed += 1
    return removed


@dataclass
class ModuleJob:
    id: str
    request: ModuleJobRequest | ModulePreviewJobRequest
    call: Call  # with the seed and (runs) the output name of the text
    private: Path
    out: Path  # where the library writes
    cwd: Path  # the worker's working directory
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
    kill_at: float | None = None  # monotonic time of the kill after a polite stop
    process: subprocess.Popen[bytes] | None = field(default=None, repr=False)

    @property
    def is_preview(self) -> bool:
        return self.request.kind == "module_preview"

    @property
    def is_inversion(self) -> bool:
        return isinstance(self.call, RejectionCall)

    def info(self) -> ModuleJobInfo:
        call = self.call
        shown = call if self.is_preview or not self.output else call.with_output(self.output)
        if isinstance(shown, RejectionCall):
            params = {
                k: (list(v) if k == "ip_range" else v) for k, v in shown.library_kwargs().items()
            }
            line = (
                shown.call_line(TEMP, short=True)
                if self.is_preview
                else shown.call_line(short=True)
            )
            return ModuleJobInfo(
                module=shown.module_id,
                params=params,
                seed=shown.seed or 0,
                n=shown.n,
                unit="soundings",
                n_total=shown.n_total,
                soundings=list(shown.subset) if self.is_preview and shown.subset else None,
                backend=shown.backend,
                parallel=shown.parallel,
                ncpu=shown.ncpu,
                nchunks=shown.nchunks,
                repeatable=shown.repeatable,
                notes=list(shown.notes),
                requested_output=None if self.is_preview else self.requested,
                output=None if self.is_preview else self.output,
                call_line=line,
                python=None if self.is_preview else shown.python(),
            )
        if self.is_preview:
            return ModuleJobInfo(
                module=call.module_id,
                params=call.library_kwargs(),
                seed=call.seed or 0,
                n=call.n,
                call_line=call.call_line(TEMP),
            )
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
        indeterminate = False
        if self.is_inversion:
            unit = "soundings"
            indeterminate = self.state == "running" and self.phase in (None, *INDETERMINATE)
            if self.phase != "sampling" and self.state != "done":
                done, total = (0, n) if self.phase in (None, "initializing") else (n, n)
        elif self.total:
            unit = "percent" if self.total == 100 and n != 100 else "realizations"
        if isinstance(self.call, RejectionCall):
            text = f"{self.call.function}, {n:,} of {self.call.n_total:,} soundings"
        else:
            text = f"{self.call.function}, N={n:,}"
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
                indeterminate=indeterminate,
                unit=unit,  # type: ignore[arg-type]
                phase=self.phase,  # type: ignore[arg-type]
            ),
            started=self.started,
            finished=self.finished,
            question_text=text + (" (preview)" if self.is_preview else ""),
            library_calls=[info.call_line],
            n_soundings=n if self.is_inversion else 0,
            module=info,
            module_result=self.run_result,
            preview_result=self.preview_result,
        )


def _kill(process: subprocess.Popen[bytes]) -> None:
    try:
        if hasattr(os, "killpg"):
            os.killpg(process.pid, signal.SIGKILL)
        else:
            process.kill()
    except (ProcessLookupError, PermissionError):
        pass


def _stop(process: subprocess.Popen[bytes]) -> bool:
    """The polite stop: SIGTERM to the worker itself (POSIX). False when there is none (then kill)."""
    if not hasattr(os, "killpg") or process.poll() is not None:
        return False
    try:
        os.kill(process.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        return False
    return True


def _discard(job: ModuleJob) -> None:
    if job.root is not None:
        module_outputs.discard(job.root, job.id)


def _after_worker(job: ModuleJob) -> None:
    """The worker is gone: kill what is left of its group, free its shared memory, remove its staging folder."""
    if job.process is not None and job.state != "done":
        _kill(job.process)  # pool children or a resource tracker that outlived it
    removed = unlink_segments(job.private / module_worker.SHM)
    if removed:
        logger.warning("removed %d shared-memory segment(s) left by a stopped module job", removed)
    if job.state != "done":
        _discard(job)


def _release(jobs: "OrderedDict[str, ModuleJob]") -> None:
    live = []
    for job in list(jobs.values()):
        job.cancel_requested = True
        if job.process is not None and job.process.poll() is None:
            if not _stop(job.process):
                _kill(job.process)
            live.append(job)
    deadline = time.monotonic() + STOP_GRACE
    for job in live:
        assert job.process is not None
        try:
            job.process.wait(max(0.0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            _kill(job.process)
            with contextlib.suppress(subprocess.TimeoutExpired):
                job.process.wait(5)
    for job in list(jobs.values()):
        if job.state != "done":
            job.state = "cancelled"
        _after_worker(job)  # only `.integrate-ui-staging/<id>/`; a placed file is never touched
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

    def submit_preview(
        self, request: ModulePreviewJobRequest, call: Call, links: Links | None = None
    ) -> JobStatus:
        """Queue a preview of `call` (already at the preview's size); a kept done preview of the same key is
        reused. An inversion preview gets `links` (its two input files) in its private working folder."""
        seed = call.seed if call.seed is not None else new_seed()
        call = call.with_seed(seed)
        targets = sorted((name, str(path)) for name, path in links or [])
        key = json.dumps([call.module_id, call.kwargs, seed, targets], default=str)
        with self._lock:
            for job in self._jobs.values():
                if job.cache_key == key and job.state == "done":
                    self._jobs.move_to_end(job.id)
                    return job.status()
            self._make_room()
            job_id = secrets.token_hex(8)
            private = self._private()
            work = private / module_worker.WORK
            try:
                if isinstance(call, RejectionCall):
                    lay_links(work, links or [])
                    out = work / f"integrate-ui-preview-{job_id}.h5"
                    spec = self._inversion_spec("preview", call, out, None)
                else:
                    out = private / PREVIEW_FILE
                    spec = self._spec("preview", request.params, None, call, out, None)
                    spec["overrides"] = {"N": call.n}
            except BaseException:
                shutil.rmtree(private, ignore_errors=True)
                raise
            job = ModuleJob(job_id, request, call, private, out, work, cache_key=key)
            return self._start(job, spec)

    def submit_run(
        self, request: ModuleJobRequest, call: Call, root: Path, links: Links | None = None
    ) -> JobStatus:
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
            try:
                if isinstance(call, RejectionCall):
                    cwd = staged.parent / module_worker.WORK
                    cwd.mkdir(mode=0o700)
                    lay_links(cwd, links or [])
                    spec = self._inversion_spec("run", call, staged, call.python())
                else:
                    cwd = private / module_worker.WORK
                    spec = self._spec(
                        "run", request.params, request.output, call, staged, call.python()
                    )
                    spec["output_final"] = free
                job = ModuleJob(
                    job_id,
                    request,
                    call,
                    private,
                    staged,
                    cwd,
                    root=root,
                    requested=requested,
                    staged=staged,
                )
                return self._start(job, spec)
            except BaseException:
                module_outputs.discard(root, job_id)
                shutil.rmtree(private, ignore_errors=True)
                raise

    # -- the routes' operations ---------------------------------------------------------------------

    def has(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._jobs

    def status(self, job_id: str) -> JobStatus:
        with self._lock:
            return self._get(job_id).status()

    def cancel(self, job_id: str) -> JobStatus:
        """Stop a queued or running job (nothing of it stays in the project): a polite stop, the kill after
        `STOP_GRACE` s (by the monitor); a finished job is forgotten (a written file stays)."""
        with self._lock:
            job = self._get(job_id)
            if job.state in FINISHED:
                status = job.status()
                shutil.rmtree(job.private, ignore_errors=True)
                del self._jobs[job_id]
                return status
            job.cancel_requested = True
            if job.process is not None and job.process.poll() is None:
                if _stop(job.process):
                    job.kill_at = time.monotonic() + STOP_GRACE
                else:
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
            return job, job.out

    def preview_cost(self, job_id: str) -> tuple[ModuleJob, int]:
        """A done preview's job and file bytes (for the estimate)."""
        job, _ = self.preview(job_id)
        assert job.preview_result is not None
        return job, job.preview_result.file_bytes

    def clear(self) -> None:
        """Stop all workers, remove their staging folders and forget all jobs (project closed or replaced)."""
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

    @staticmethod
    def _inversion_spec(
        mode: str, call: RejectionCall, out: Path, python: str | None
    ) -> dict[str, Any]:
        return {
            "mode": mode,
            "module": call.module_id,
            "call": call.to_json(),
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
        running = sum(
            1
            for j in self._jobs.values()
            if j.state == "running" or (j.process is not None and j.process.poll() is None)
        )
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
        if state != "done" and (job.process is None or job.process.poll() is not None):
            _discard(job)  # a live worker: the monitor removes it once the worker is gone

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
                    cwd=job.cwd,
                    start_new_session=hasattr(os, "killpg"),
                )
                with self._lock:
                    job.process = process
                    if job.cancel_requested:
                        if _stop(process):
                            job.kill_at = time.monotonic() + STOP_GRACE
                        else:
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
                        if job.kill_at is not None and time.monotonic() > job.kill_at:
                            job.kill_at = None
                            _kill(process)
                    if time.monotonic() > deadline and not timed_out:
                        timed_out = True
                        if _stop(process):
                            with self._lock:
                                job.kill_at = time.monotonic() + STOP_GRACE
                        else:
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
                _after_worker(job)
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
        call = job.call
        inversion = isinstance(call, RejectionCall)
        if job.is_preview:
            job.preview_result = ModulePreviewResult(
                n=call.n,
                models=models,
                file_bytes=int(meta["file_bytes"]),
                library_seconds=float(meta["library_seconds"]),
                peak_memory_bytes=meta.get("peak_memory_bytes"),
                phase_seconds=meta.get("phase_seconds") or {},
                soundings=[PreviewSounding(**row) for row in meta["soundings"]]
                if inversion
                else None,
                post_models=list(meta.get("post_models") or []) if inversion else None,
                id_use=list(call.id_use) if isinstance(call, RejectionCall) else None,
                backend=call.backend if isinstance(call, RejectionCall) else None,
                device=meta.get("device"),
                fallback_soundings=int(meta.get("fallback_soundings") or 0),
            )
            return
        assert job.root is not None and job.staged is not None
        module_outputs.check_staged(job.staged)
        name = module_outputs.reserve(job.root, call.output)
        try:
            if name != call.output:  # taken since the start: the provenance names the file it is in
                renamed = call.with_output(name)
                argument = POST_ARGUMENT if inversion else "f_prior_h5"
                module_worker.rename_in_provenance(job.staged, renamed.python(), name, argument)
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
            n_soundings=call.n_total if isinstance(call, RejectionCall) else None,
            n_inverted=meta.get("n_inverted") if inversion else None,
            nr=meta.get("nr") if inversion else None,
            fallback_soundings=int(meta.get("fallback_soundings") or 0),
        )
