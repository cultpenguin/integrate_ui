"""The in-memory job registry: worker subprocesses, a queue, progress, cancel, timeout, eviction (R75, AGENT.md rule 9).

- At most `MAX_RUNNING` workers run at once; later jobs wait in the queue (`queued`). At most `MAX_JOBS` jobs are
  kept: when a new one needs room the least recently used FINISHED job is evicted (its private directory removed);
  when every kept job is queued or running `TooManyJobs` is raised.
- One monitor thread per running job (no event loop: the routes are sync and tests drive the app without a running
  server). It polls the worker (progress file, cancel flag, timeout) and sets the final state.
- Every worker is its own process group; cancel, timeout, `clear` and shutdown kill the group.
- A worker's stdout/stderr go to a log file in its private directory; only the last line, sanitised, is logged,
  never returned. A failed job carries one of the constant error codes of `jobs/models.py`.
- A private directory per job (`integrate-ui-job-*` in the temp dir) holds the spec, progress and the result; it is
  removed on eviction, removal, `clear` (project closed or replaced) and shutdown (also at interpreter exit).
- Nothing is written into the project: results live in memory and the temp dir only (R77).
"""

import json
import logging
import os
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import weakref
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from integrate_ui.adapter import query_job
from integrate_ui.adapter.library import sanitize_error_text
from integrate_ui.adapter.query_job import QueryPlan
from integrate_ui.adapter.query_worker import EXIT_MEMORY, META, PROGRESS, RESULT, SPEC, call_text
from integrate_ui.jobs.errors import NoJobResult, NoSuchJob, TooManyJobs
from integrate_ui.jobs.models import (
    ERROR_TEXT,
    JobErrorCode,
    JobProgress,
    JobState,
    JobStatus,
    QueryResult,
    QuerySpec,
)

logger = logging.getLogger("integrate_ui.jobs")

MAX_JOBS = 8
MAX_RUNNING = 2
POLL_SECONDS = 0.1
FINISHED: tuple[JobState, ...] = ("done", "failed", "cancelled")
_SIGKILL = getattr(signal, "SIGKILL", 9)


@dataclass
class Job:
    id: str
    spec: QuerySpec
    post: Path  # real path of the POST file inside the project
    plan: QueryPlan
    stat: tuple[int, int]  # POST size and mtime_ns at the start: a map of a changed file is refused
    private: Path
    state: JobState = "queued"
    error_code: JobErrorCode | None = None
    done: int = 0
    started: datetime | None = None
    finished: datetime | None = None
    result: QueryResult | None = None
    cancel_requested: bool = False
    process: subprocess.Popen[bytes] | None = field(default=None, repr=False)

    def status(self) -> JobStatus:
        total = self.plan.n_soundings
        done = total if self.state == "done" else min(self.done, total)
        return JobStatus(
            id=self.id,
            kind="query",
            state=self.state,
            error_code=self.error_code,
            error=ERROR_TEXT[self.error_code] if self.error_code else None,
            progress=JobProgress(done=done, total=total, fraction=done / total if total else 1.0),
            started=self.started,
            finished=self.finished,
            question=self.spec,
            question_text=self.spec.describe(),
            library_call=call_text(self.spec),
            n_soundings=total,
            result=self.result,
        )


def _kill(process: subprocess.Popen[bytes]) -> None:
    try:
        if hasattr(os, "killpg"):
            os.killpg(process.pid, signal.SIGKILL)
        else:  # Windows: no process groups here
            process.kill()
    except (ProcessLookupError, PermissionError):
        pass


def _release(jobs: "OrderedDict[str, Job]") -> None:
    """Kill every live worker and remove every private directory (also the finalizer at interpreter exit)."""
    for job in list(jobs.values()):
        job.cancel_requested = True
        if job.process is not None and job.process.poll() is None:
            _kill(job.process)
        shutil.rmtree(job.private, ignore_errors=True)
    jobs.clear()


def _log_last_line(log: Path) -> None:
    try:
        tail = log.read_bytes()[-4096:].decode("utf-8", "replace").strip().splitlines()
    except OSError:
        return
    if tail:
        logger.warning("query worker output (last line): %s", sanitize_error_text(tail[-1]))


class JobRegistry:
    """Holds the jobs of one app (thread-safe)."""

    def __init__(self, max_jobs: int = MAX_JOBS, max_running: int = MAX_RUNNING) -> None:
        self._max_jobs, self._max_running = max_jobs, max_running
        self._jobs: OrderedDict[str, Job] = OrderedDict()  # least recently used first
        self._lock = threading.RLock()
        self._finalizer = weakref.finalize(self, _release, self._jobs)

    # -- the routes' operations ---------------------------------------------------------------------

    def submit(self, post: Path, plan: QueryPlan, spec: QuerySpec) -> JobStatus:
        """Queue a query job (it starts at once when fewer than `max_running` jobs run)."""
        stat = post.stat()
        with self._lock:
            self._make_room()
            private = Path(tempfile.mkdtemp(prefix="integrate-ui-job-"))
            try:
                (private / "mpl").mkdir()
                (private / SPEC).write_text(
                    json.dumps({"post": plan.post_name, "query": spec.model_dump(mode="json")})
                )
            except OSError:
                shutil.rmtree(private, ignore_errors=True)
                raise
            job = Job(
                secrets.token_hex(8), spec, post, plan, (stat.st_size, stat.st_mtime_ns), private
            )
            self._jobs[job.id] = job
            self._pump()
            return job.status()

    def status(self, job_id: str) -> JobStatus:
        with self._lock:
            return self._get(job_id).status()

    def cancel(self, job_id: str) -> JobStatus:
        """Stop a queued or running job (it stays listed as `cancelled`); a finished job is removed."""
        with self._lock:
            job = self._get(job_id)
            if job.state in FINISHED:
                status = job.status()
                shutil.rmtree(job.private, ignore_errors=True)
                del self._jobs[job_id]
                return status
            job.cancel_requested = True
            if (
                job.process is not None
            ):  # a monitor that has not started the worker yet kills it on its start
                _kill(job.process)
            self._finish(job, "cancelled", "cancelled")
            self._pump()
            return job.status()

    def result(self, job_id: str) -> tuple[Job, Path]:
        """The finished job and its `P.npy`; `NoJobResult` unless it is `done`."""
        with self._lock:
            job = self._get(job_id)
            if job.state != "done":
                raise NoJobResult("the job has no result")
            return job, job.private / RESULT

    def clear(self) -> None:
        """Kill all workers and forget all jobs (the project was closed or replaced)."""
        with self._lock:
            _release(self._jobs)

    shutdown = clear

    # -- internals --------------------------------------------------------------------------------

    def _get(self, job_id: str) -> Job:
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
        """Start queued jobs, oldest first, while there is a free slot (call with the lock held)."""
        running = sum(1 for j in self._jobs.values() if j.state == "running")
        for job in list(self._jobs.values()):
            if running >= self._max_running:
                break
            if job.state == "queued":
                job.state, job.started = "running", datetime.now(UTC)
                running += 1
                threading.Thread(target=self._monitor, args=(job,), daemon=True).start()

    def _finish(self, job: Job, state: JobState, code: JobErrorCode | None = None) -> None:
        job.state, job.error_code, job.finished = state, code, datetime.now(UTC)

    def _read_progress(self, job: Job) -> None:
        try:
            value = json.loads((job.private / PROGRESS).read_text())
            done = int(value["done"])
        except (OSError, ValueError, KeyError, TypeError):
            return
        job.done = max(job.done, min(done, job.plan.n_soundings))  # monotonic, within the total

    def _monitor(self, job: Job) -> None:
        """Run the worker of `job` to its end (a thread per running job)."""
        log = job.private / "worker.log"
        code: JobErrorCode | None = "library_error"
        try:
            deadline = time.monotonic() + query_job.query_timeout()
            if job.cancel_requested:
                return
            with log.open("wb") as sink:
                process = subprocess.Popen(
                    query_job.worker_argv(job.private),
                    stdin=subprocess.DEVNULL,
                    stdout=sink,
                    stderr=sink,
                    env=query_job.worker_environment(job.private / "mpl"),
                    cwd=job.post.parent,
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
            if code == "library_error" or code == "out_of_memory":
                _log_last_line(log)
        except Exception:
            logger.exception("a query job monitor failed")
            code = "library_error"
        finally:
            with self._lock:
                if job.state == "running":
                    self._finish(job, "failed", code or "library_error")
                self._pump()

    def _outcome(self, job: Job, returncode: int, timed_out: bool) -> JobErrorCode | None:
        """Set the final state from how the worker ended; return the error code (`None` when done)."""
        if job.cancel_requested:
            self._finish(job, "cancelled", "cancelled")
            return "cancelled"
        if timed_out:
            self._finish(job, "failed", "timed_out")
            return "timed_out"
        if returncode == 0:
            try:
                meta = json.loads((job.private / META).read_text())
                job.result = QueryResult(
                    n=int(meta["n"]),
                    mean=float(meta["mean"]),
                    n_above_half=int(meta["n_above_half"]),
                    min=float(meta["min"]),
                    max=float(meta["max"]),
                )
                if job.result.n != job.plan.n_soundings or not (job.private / RESULT).is_file():
                    raise ValueError("result does not match the posterior")
            except (OSError, ValueError, KeyError, TypeError):
                job.result = None
                self._finish(job, "failed", "library_error")
                return "library_error"
            self._finish(job, "done")
            return None
        code: JobErrorCode = (
            "out_of_memory" if returncode in (EXIT_MEMORY, -_SIGKILL) else "library_error"
        )
        self._finish(job, "failed", code)
        return code
