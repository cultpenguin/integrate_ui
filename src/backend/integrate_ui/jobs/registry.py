"""The in-memory job registry: worker subprocesses, a queue, progress, cancel, timeout, eviction (R75, AGENT.md rule 9).

- At most `MAX_RUNNING` workers run at once; later jobs wait in the queue (`queued`). At most `MAX_JOBS` jobs are
  kept: when a new one needs room the least recently used FINISHED job is evicted (its private directory removed);
  when every kept job is queued or running `TooManyJobs` is raised.
- One monitor thread per running job (no event loop: the routes are sync and tests drive the app without a running
  server). It polls the worker (progress file, cancel flag, timeout) and sets the final state.
- Every worker is its own process group; cancel, timeout, `clear` and shutdown kill the group.
- A worker's stdout/stderr go to a log file in its private directory; only the last line, sanitised, is logged,
  never returned. A failed job carries one of the constant error codes of `jobs/models.py`; a `library_error` that
  a library call raised (the worker exits 2 and writes `error.json`) also carries `error_detail`, made safe again
  here (`library_error_detail`). Timeouts, out of memory, cancel, an unreadable result and failures of the
  monitor never carry one.
- A private directory per job (`integrate-ui-job-*` in the temp dir) holds the spec, progress and the result; it is
  removed on eviction, removal, `clear` (project closed or replaced) and shutdown (also at interpreter exit).
- Nothing is written into the project: results live in memory and the temp dir only (R77). The one exception is a
  `demo_download` job (`adapter/demo_data.py`): its worker writes the demo files into the folder of the request (in
  the project, or an absolute folder on a loopback bind without one); its progress counts files, its timeout is
  `demo_data.download_timeout()`, and after a cancelled or failed run the monitor removes the folder's
  `.integrate-ui-download/`. Two downloads into one folder never overlap (`DownloadRunning`).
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

from integrate_ui.adapter import demo_data, query_job
from integrate_ui.adapter.demo_data import DownloadRunning, DownloadTarget
from integrate_ui.adapter.library import (
    library_error_detail,
    redact_paths_lines,
    sanitize_error_text,
)
from integrate_ui.adapter.library_calls import (
    llm_test_call,
    metric_call,
    probability_comment,
    query_call,
    region_call,
    resolve_uncertainty_stat,
    scaffold_call,
    text_query_call,
    volumes_call,
    voronoi_call,
    voronoi_calls,
    voronoi_grid_call,
)
from integrate_ui.adapter.post_arrays import NotPosterior
from integrate_ui.adapter.query_job import INVERTED, QueryPlan, SeedNotInverted, VtuTooLarge
from integrate_ui.adapter.query_worker import (
    CELL_AREA,
    ERROR,
    EXIT_ERROR,
    EXIT_MEMORY,
    EXIT_SEED,
    MASK,
    META,
    PARENT_P,
    PROGRESS,
    RESULT,
    SPEC,
    VALUES,
    VORONOI_BODY,
    VORONOI_COLUMNS,
    VORONOI_VTU,
    WORK,
)
from integrate_ui.jobs.errors import InvalidJobRequest, NoJobResult, NoSuchJob, TooManyJobs
from integrate_ui.jobs.models import (
    ERROR_TEXT,
    MAX_ANSWER_JSON,
    DemoDownloadFile,
    DemoDownloadJobRequest,
    DemoDownloadResult,
    JobErrorCode,
    JobKind,
    JobProgress,
    JobState,
    JobStatus,
    LlmTestJobRequest,
    LlmTestResult,
    PercentileJobRequest,
    PercentileResult,
    PercentileStats,
    QueryJobRequest,
    QueryResult,
    RegionJobRequest,
    RegionPolygon,
    RegionResult,
    TextQueryFailure,
    TextQueryJobRequest,
    TextQueryResult,
    VolumeJobRequest,
    VolumeResult,
    Voronoi3dJobRequest,
    Voronoi3dMeta,
    Voronoi3dParams,
    Voronoi3dResult,
    Voronoi3dVtuJobRequest,
    VtuResult,
)
from integrate_ui.processes import kill_tree

logger = logging.getLogger("integrate_ui.jobs")

MAX_JOBS = 8
MAX_RUNNING = 2
POLL_SECONDS = 0.1
FINISHED: tuple[JobState, ...] = ("done", "failed", "cancelled")
_SIGKILL = getattr(signal, "SIGKILL", 9)
Request = (
    QueryJobRequest
    | RegionJobRequest
    | VolumeJobRequest
    | Voronoi3dJobRequest
    | Voronoi3dVtuJobRequest
    | TextQueryJobRequest
    | LlmTestJobRequest
    | PercentileJobRequest
    | DemoDownloadJobRequest
)
INDETERMINATE = (
    RegionJobRequest,
    Voronoi3dJobRequest,
    Voronoi3dVtuJobRequest,
    TextQueryJobRequest,
    LlmTestJobRequest,
)
MAX_PROGRESS_LABEL = 200
LLM_KINDS: tuple[JobKind, ...] = (
    "text_query",
    "llm_test",
)  # their workers get the LLM environment and key


@dataclass
class Job:
    id: str
    request: Request
    post: (
        Path | None
    )  # real path of the POST file inside the project (None: `llm_test`, which reads no file)
    relative: str  # the project-relative path it was asked with ("" without a POST file)
    plan: QueryPlan
    stat: tuple[
        int, int
    ]  # POST size and mtime_ns at the start: a result of a changed file is refused
    private: Path
    parent: str | None = None
    state: JobState = "queued"
    error_code: JobErrorCode | None = None
    error_detail: str | None = None  # only with `library_error` raised by a library call
    done: int = 0
    started: datetime | None = None
    finished: datetime | None = None
    result: QueryResult | None = None
    region_result: RegionResult | None = None
    polygon: RegionPolygon | None = None
    volume_result: VolumeResult | None = None
    voronoi3d_result: Voronoi3dResult | None = None
    voronoi3d_meta: Voronoi3dMeta | None = None
    vtu_result: VtuResult | None = None
    text_query_result: TextQueryResult | None = None
    text_query_failure: TextQueryFailure | None = None
    llm_test_result: LlmTestResult | None = None
    percentile_result: PercentileResult | None = None
    demo_download_result: DemoDownloadResult | None = None
    # a demo_download job: the folder it writes into (absolute) and how the result names it
    target: DownloadTarget | None = None
    label: str | None = None  # the worker's last progress label (demo_download)
    settled: bool = (
        False  # its monitor has ended (and cleaned up): no process can touch its folder any more
    )
    # a text_query or llm_test job: the LLM key of the request, in memory only until its worker starts (never on disk)
    llm_key: str | None = field(default=None, repr=False)
    # a voronoi3d_vtu job: the request of its parent (kept when the parent is evicted)
    source: Voronoi3dJobRequest | None = None
    cancel_requested: bool = False
    scaffold_from_job: bool = (
        False  # a volume job over a lasso gets the cell areas from a region job
    )
    process: subprocess.Popen[bytes] | None = field(default=None, repr=False)

    @property
    def kind(self) -> JobKind:
        return self.request.kind

    @property
    def total(self) -> int:
        """The steps of the progress: soundings, or files for a `demo_download`."""
        if isinstance(self.request, DemoDownloadJobRequest):
            return len(demo_data.demo_files(self.request.case))
        return self.plan.n_soundings

    @property
    def subset(self) -> bool:
        """Some soundings of the POST were not inverted in its run: the job leaves them out."""
        return self.plan.inverted is not None

    def _probability_comment(self, params: Voronoi3dParams) -> list[str]:
        """The comment line that ends the calls of a probability of a class (nothing for any other statistic)."""
        if params.class_id is None or self.plan.class_index is None:
            return []
        return [probability_comment(params, self.plan.class_index, self.plan.class_name)]

    def calls(self) -> list[str]:
        """The exact library calls of the job (one source with the worker: `adapter/library_calls.py`)."""
        request = self.request
        if isinstance(request, QueryJobRequest):
            return [query_call(request.query).text()]
        if isinstance(request, RegionJobRequest):
            return [region_call(request).text()]
        if isinstance(request, TextQueryJobRequest):
            return [text_query_call(request.model).text()]
        if isinstance(request, LlmTestJobRequest):
            return [llm_test_call(request.model).text()]
        if isinstance(request, PercentileJobRequest):
            return [metric_call(request.metric, request.percentiles).text()]
        if isinstance(request, DemoDownloadJobRequest):
            return [
                demo_data.download_call(request.case, f.name).text()
                for f in demo_data.demo_files(request.case)
            ]
        if isinstance(request, Voronoi3dJobRequest):
            meta = self.voronoi3d_meta
            if meta is not None:  # done: the statistic of the block (None: none was sent)
                key = meta.uncertainty_stat
            elif request.uncertainty_stat == "auto":  # resolved after the first call only
                key = None
            else:  # a named statistic the file has (none: no second call)
                key = resolve_uncertainty_stat(
                    request.uncertainty_stat, False, False, self.plan.voronoi_stats
                )
            calls = voronoi_calls(
                request, self.plan.n_soundings, self.subset, key, self.plan.voronoi_key
            )
            return [c.text() for c in calls] + self._probability_comment(request)
        if isinstance(request, Voronoi3dVtuJobRequest):
            assert self.source is not None
            return [
                voronoi_call(
                    self.source, self.plan.n_soundings, self.subset, self.plan.voronoi_key
                ).text(),
                *self._probability_comment(self.source),
                voronoi_grid_call().text(),
            ]
        own_cells = request.region.from_region_job is None  # a lasso or the whole survey
        calls = [metric_call(request.metric, request.percentiles)]
        if own_cells and not self.scaffold_from_job:
            calls.append(scaffold_call())
        return [c.text() for c in [*calls, volumes_call()]]

    def status(self) -> JobStatus:
        request = self.request
        indeterminate = isinstance(request, INDETERMINATE)
        total = 1 if indeterminate else self.total
        done = total if self.state == "done" else min(self.done, total)
        fields: dict[str, object] = {}
        if isinstance(request, QueryJobRequest):
            fields = {"question": request.query, "question_text": request.query.describe()}
        elif isinstance(request, RegionJobRequest):
            fields = {"region_params": request, "question_text": "coherent area"}
        elif isinstance(request, Voronoi3dJobRequest):
            fields = {"voronoi3d_params": request, "question_text": request.describe()}
        elif isinstance(request, TextQueryJobRequest | LlmTestJobRequest | DemoDownloadJobRequest):
            fields = {"question_text": request.describe()}
        elif isinstance(request, PercentileJobRequest):
            fields = {
                "metric": request.metric,
                "percentiles": request.percentiles,
                "question_text": request.describe(),
            }
        elif isinstance(request, Voronoi3dVtuJobRequest):
            assert self.source is not None
            fields = {
                "voronoi3d_params": self.source,  # serialized as `Voronoi3dParams`: no path
                "question_text": f"{self.source.describe()}: .vtu export",
            }
        else:
            fields = {
                "metric": request.metric,
                "percentiles": request.percentiles,
                "region_job": request.region.from_region_job,
                "n_region_indices": None
                if request.region.indices is None
                else len(request.region.indices),
                "question_text": f"volume of {request.metric.describe()}",
            }
        return JobStatus(
            id=self.id,
            kind=self.kind,
            state=self.state,
            error_code=self.error_code,
            error=ERROR_TEXT[self.error_code] if self.error_code else None,
            error_detail=self.error_detail if self.error_code == "library_error" else None,
            progress=JobProgress(
                done=done,
                total=total,
                fraction=done / total if total else 1.0,
                indeterminate=indeterminate,
                label=self.label if self.state == "running" else None,
            ),
            started=self.started,
            finished=self.finished,
            parent=self.parent,
            library_calls=self.calls(),
            n_soundings=self.plan.n_soundings,
            result=self.result,
            region_result=self.region_result,
            volume_result=self.volume_result,
            voronoi3d_result=self.voronoi3d_result,
            vtu_result=self.vtu_result,
            text_query_result=self.text_query_result,
            text_query_failure=self.text_query_failure
            if self.error_code == "library_error"
            else None,
            llm_test_result=self.llm_test_result,
            percentile_result=self.percentile_result,
            demo_download_result=self.demo_download_result,
            **fields,
        )


@dataclass(frozen=True)
class VolumeInputs:
    """A validated volume request: the parent job (None: started from a file path), the POST and the files of other
    jobs the worker needs copied."""

    parent: Job | None
    post: Path
    relative: str
    copies: tuple[tuple[Path, str], ...]
    needs_scaffold: bool
    scaffold_from_job: bool


def _kill(process: subprocess.Popen[bytes]) -> None:
    kill_tree(process.pid, process)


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

    def submit_query(
        self, post: Path, relative: str, plan: QueryPlan, request: QueryJobRequest
    ) -> JobStatus:
        """Queue a probability query job (it starts at once when fewer than `max_running` jobs run)."""
        with self._lock:
            return self._submit(request, post, relative, plan, None, {})

    def submit_voronoi3d(
        self, post: Path, relative: str, plan: QueryPlan, request: Voronoi3dJobRequest
    ) -> JobStatus:
        """Queue a voronoi3d job; the worker gets the DATA and PRIOR files of the plan by absolute path."""
        if plan.data_target is None or plan.prior_target is None:
            raise NotPosterior("the DATA or the PRIOR is not found")
        extra = {
            "files": {"data": str(plan.data_target), "prior": str(plan.prior_target)},
            "n_soundings": plan.n_soundings,
            "stats": list(plan.voronoi_stats),  # of `/M{model}`, for `uncertainty_stat` `auto`
        }
        with self._lock:
            return self._submit(request, post, relative, plan, None, {}, extra=extra)

    def submit_percentile(
        self, post: Path, relative: str, plan: QueryPlan, request: PercentileJobRequest
    ) -> JobStatus:
        """Queue a percentile job; the worker gets what the metric measures (`plan.metric`) for its summary."""
        if plan.metric is None:
            raise NotPosterior("the PRIOR is not found")
        meaning = {
            "quantity": plan.metric.quantity,
            "unit": plan.metric.unit,
            "label": plan.metric.label,
        }
        with self._lock:
            return self._submit(request, post, relative, plan, None, {}, extra={"metric": meaning})

    def submit_text_query(
        self, post: Path, relative: str, plan: QueryPlan, request: TextQueryJobRequest
    ) -> JobStatus:
        """Queue a question in words (the key as `_submit_with_key`)."""
        if plan.prior_target is None:
            raise NotPosterior("the PRIOR is not found")
        return self._submit_with_key(
            request, post, relative, plan, {"prior": str(plan.prior_target)}
        )

    def submit_llm_test(self, plan: QueryPlan, request: LlmTestJobRequest) -> JobStatus:
        """Queue a test of an LLM model and key (no file; the key as `_submit_with_key`)."""
        return self._submit_with_key(request, None, "", plan, {})

    def _submit_with_key(
        self,
        request: TextQueryJobRequest | LlmTestJobRequest,
        post: Path | None,
        relative: str,
        plan: QueryPlan,
        extra: dict[str, object],
    ) -> JobStatus:
        """The key of the request stays in memory (`Job.llm_key`) until its worker starts, which gets it in its
        environment only; the request is kept, and written to the spec file, without it."""
        key = request.api_key.get_secret_value() if request.api_key is not None else None
        request = request.model_copy(update={"api_key": None})
        with self._lock:
            status = self._submit(request, post, relative, plan, None, {}, extra=extra)
            # set before the lock is released: a monitor thread takes the key under the same lock
            self._jobs[status.id].llm_key = key
            return status

    def submit_demo_download(
        self, request: DemoDownloadJobRequest, target: DownloadTarget, plan: QueryPlan
    ) -> JobStatus:
        """Queue a demo download into `target` (`DownloadRunning` while another one into that folder is not
        settled: queued, running, or its worker not yet gone)."""
        with self._lock:
            for job in self._jobs.values():
                same = job.target is not None and job.target.path == target.path
                alive = job.state in ("queued", "running") or job.started is not None
                if same and alive and not job.settled:
                    raise DownloadRunning("a download into this folder is running")
            extra = {"target": str(target.path)}
            status = self._submit(request, None, target.shown, plan, None, {}, extra=extra)
            self._jobs[status.id].target = target
            return status

    def plan_vtu(self, request: Voronoi3dVtuJobRequest) -> tuple[Job, QueryPlan]:
        """Validate a `.vtu` export against its parent (a finished voronoi3d job) and plan it."""
        with self._lock:
            parent = self._finished(request.parent, "voronoi3d")
            self.ensure_unchanged(parent)
            assert parent.voronoi3d_result is not None
            return parent, query_job.plan_vtu(parent.plan, parent.voronoi3d_result.n_wedges)

    def submit_vtu(self, request: Voronoi3dVtuJobRequest) -> JobStatus:
        """Queue a `.vtu` export of the finished voronoi3d job `request.parent` (`VtuTooLarge` above the cap)."""
        with self._lock:
            parent, plan = self.plan_vtu(request)
            if plan.vtu is None or plan.vtu.over_cap:
                raise VtuTooLarge("too many wedges")
            assert isinstance(parent.request, Voronoi3dJobRequest)
            return self._submit(
                request,
                parent.post,
                parent.relative,
                plan,
                parent,
                {VORONOI_COLUMNS: parent.private / VORONOI_COLUMNS},
                # the stored columns are those of the first call only (the uncertainty is not in the .vtu)
                extra={"library_calls": parent.calls()[:1]},
                source=parent.request,
            )

    def plan_region(self, request: RegionJobRequest) -> tuple[Job, QueryPlan]:
        """Validate a region request against its parent (a finished query job) and plan it."""
        with self._lock:
            parent = self._finished(request.parent, "query")
            if request.seed_index is not None and request.seed_index >= parent.plan.n_soundings:
                raise InvalidJobRequest("seed outside the posterior")
            if request.seed_index is not None and not parent.plan.is_inverted(request.seed_index):
                raise SeedNotInverted("the seed was not inverted")
            self.ensure_unchanged(parent)
            return parent, query_job.plan_region(parent.plan)

    def submit_region(self, request: RegionJobRequest) -> JobStatus:
        """Queue a coherent-area job on the probability of the finished query job `request.parent`."""
        with self._lock:
            parent, plan = self.plan_region(request)
            return self._submit(
                request,
                parent.post,
                parent.relative,
                plan,
                parent,
                {PARENT_P: parent.private / RESULT},
            )

    def prepare_volume(
        self, request: VolumeJobRequest, post: Path | None = None, relative: str | None = None
    ) -> VolumeInputs:
        """Validate a volume request against its jobs (`NoSuchJob`, `NoJobResult`, `InvalidJobRequest`).

        With `request.path` (no parent job) the caller passes the resolved POST file `post` and its `relative`
        name; the indices are then checked against the plan by the caller."""
        with self._lock:
            parent: Job | None = None
            n: int | None = None
            if request.parent is not None:
                parent = self._finished(request.parent, "query", "region")
                self.ensure_unchanged(parent)
                post, relative, n = parent.post, parent.relative, parent.plan.n_soundings
            if post is None or relative is None:
                raise InvalidJobRequest("no posterior")
            copies: list[tuple[Path, str]] = []
            source: Job | None = None
            if request.region.from_region_job is not None:
                source = self._finished(request.region.from_region_job, "region")
                if source.post != post:
                    raise InvalidJobRequest("another posterior")
                copies.append((source.private / MASK, MASK))
            else:
                indices = request.region.indices
                if indices is not None and n is not None and max(indices) >= n:
                    raise InvalidJobRequest("index outside the posterior")
                if parent is not None and parent.kind == "region":
                    source = parent
            if source is not None:
                copies.append((source.private / CELL_AREA, CELL_AREA))
            return VolumeInputs(
                parent,
                post,
                relative,
                tuple(copies),
                source is None,
                source is not None and request.region.from_region_job is None,
            )

    def submit_volume(
        self, inputs: VolumeInputs, request: VolumeJobRequest, plan: QueryPlan
    ) -> JobStatus:
        """Queue a volume job (indices are deduplicated and sorted first)."""
        if request.region.indices is not None:
            request = request.model_copy(
                update={
                    "region": request.region.model_copy(
                        update={"indices": sorted(set(request.region.indices))}
                    )
                }
            )
        with self._lock:
            return self._submit(
                request,
                inputs.post,
                inputs.relative,
                plan,
                inputs.parent,
                {name: path for path, name in inputs.copies},
                scaffold_from_job=inputs.scaffold_from_job,
            )

    def job(self, job_id: str) -> Job:
        """The job (`NoSuchJob`); it counts as used for the eviction order."""
        with self._lock:
            return self._get(job_id)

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

    def result(self, job_id: str, kind: JobKind = "query", name: str = RESULT) -> tuple[Job, Path]:
        """The `done` job of `kind` and its result file `name`; `NoJobResult` otherwise."""
        with self._lock:
            job = self._finished(job_id, kind)
            return job, job.private / name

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

    def _finished(self, job_id: str, *kinds: JobKind) -> Job:
        job = self._get(job_id)
        if job.state != "done" or job.kind not in kinds:
            raise NoJobResult("the job has no result")
        return job

    @staticmethod
    def ensure_unchanged(job: Job) -> None:
        if job.post is None:  # a job without a POST file has no posterior result
            raise NotPosterior("no posterior")
        info = job.post.stat()
        if (info.st_size, info.st_mtime_ns) != job.stat:  # not the posterior that was queried
            raise NotPosterior("the posterior changed")

    def _submit(
        self,
        request: Request,
        post: Path | None,
        relative: str,
        plan: QueryPlan,
        parent: Job | None,
        copies: dict[str, Path],
        scaffold_from_job: bool = False,
        extra: dict[str, object] | None = None,
        source: Voronoi3dJobRequest | None = None,
    ) -> JobStatus:
        stat = (0, 0)
        if post is not None:
            info = post.stat()
            stat = (info.st_size, info.st_mtime_ns)
        self._make_room()
        private = Path(tempfile.mkdtemp(prefix="integrate-ui-job-"))
        try:
            (private / "mpl").mkdir()
            (private / WORK).mkdir()
            links = (
                [[plan.prior_link, str(plan.prior_target)]]
                if plan.prior_link
                and plan.prior_target
                and request.kind not in ("region", "voronoi3d", "text_query")
                else []
            )
            spec: dict[str, object] = {
                "request": request.model_dump(mode="json"),
                "post": None if post is None else str(post),
                "links": links,
            }
            if plan.geometry_target is not None and request.kind in ("region", "volume"):
                spec["geometry"] = str(plan.geometry_target)  # UTMX/UTMY of a POST without them
            (private / SPEC).write_text(json.dumps({**spec, **(extra or {})}))
            if request.kind in ("query", "region", "volume", "voronoi3d", "percentile"):
                query_job.save_inverted(plan, private / INVERTED)
            for name, origin in copies.items():
                try:  # the parent's files are never changed: a hard link saves copying large columns
                    os.link(origin, private / name)
                except OSError:
                    shutil.copyfile(origin, private / name)
        except OSError:
            shutil.rmtree(private, ignore_errors=True)
            raise
        job = Job(
            secrets.token_hex(8),
            request,
            post,
            relative,
            plan,
            stat,
            private,
            parent=parent.id if parent else None,
            scaffold_from_job=scaffold_from_job,
            source=source,
        )
        self._jobs[job.id] = job
        self._pump()
        return job.status()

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
        job.error_detail = None

    @staticmethod
    def _error_detail(job: Job) -> str | None:
        """The safe detail the worker wrote for an exception of a library call (`None` when there is none)."""
        try:
            value = json.loads((job.private / ERROR).read_text())["detail"]
        except (OSError, ValueError, KeyError, TypeError):
            return None
        if not isinstance(value, str):
            return None
        return library_error_detail(value) or None

    @staticmethod
    def _text_query_failure(job: Job) -> TextQueryFailure | None:
        """What the worker wrote about a failed `text_query` (made safe again; None when it wrote nothing)."""
        try:
            value = json.loads((job.private / ERROR).read_text())["failure"]
            if not isinstance(value, dict):
                return None
            reason, answer = value.get("reason"), value.get("answer_json")
            return TextQueryFailure(
                kind=value["kind"],
                reason=(library_error_detail(reason) or None) if isinstance(reason, str) else None,
                answer_json=redact_paths_lines(answer)[:MAX_ANSWER_JSON]
                if isinstance(answer, str)
                else None,
            )
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _read_progress(self, job: Job) -> None:
        try:
            value = json.loads((job.private / PROGRESS).read_text())
            done = int(value["done"])
        except (OSError, ValueError, KeyError, TypeError):
            return
        label = value.get("label") if isinstance(value, dict) else None
        if isinstance(label, str) and job.kind == "demo_download":
            job.label = sanitize_error_text(label)[:MAX_PROGRESS_LABEL]
        job.done = max(job.done, min(done, job.total))  # monotonic, within the total

    def _monitor(self, job: Job) -> None:
        """Run the worker of `job` to its end (a thread per running job)."""
        log = job.private / "worker.log"
        code: JobErrorCode | None = "library_error"
        try:
            download = job.kind == "demo_download"
            timeout = demo_data.download_timeout() if download else query_job.query_timeout()
            deadline = time.monotonic() + timeout
            if job.cancel_requested:
                return
            with self._lock:  # the key leaves the registry with the worker's environment
                llm_key, job.llm_key = job.llm_key, None
            environment = query_job.worker_environment(
                job.private / "mpl", llm_key, llm=job.kind in LLM_KINDS, network=download
            )
            with log.open("wb") as sink:
                process = subprocess.Popen(
                    query_job.worker_argv(job.private),
                    stdin=subprocess.DEVNULL,
                    stdout=sink,
                    stderr=sink,
                    env=environment,
                    cwd=job.private / WORK,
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
                cleanup = job.target if job.state != "done" else None
            if (
                cleanup is not None
            ):  # the worker is gone: a partial file in the temp folder goes with it
                demo_data.remove_temp(cleanup.path)
            with self._lock:
                job.settled = True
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
                self._read_result(job)
            except (OSError, ValueError, KeyError, TypeError):
                job.result = job.region_result = job.volume_result = job.polygon = None
                job.voronoi3d_result = job.voronoi3d_meta = job.vtu_result = None
                job.text_query_result = job.llm_test_result = job.percentile_result = None
                job.demo_download_result = None
                self._finish(job, "failed", "library_error")
                return "library_error"
            self._finish(job, "done")
            return None
        code: JobErrorCode = (
            "out_of_memory"
            if returncode in (EXIT_MEMORY, -_SIGKILL)
            else "seed_not_usable"
            if returncode == EXIT_SEED
            else "library_error"
        )
        self._finish(job, "failed", code)
        if returncode == EXIT_ERROR:  # only this exit can come with a library exception's detail
            job.error_detail = self._error_detail(job)
            if job.kind == "text_query":
                job.text_query_failure = self._text_query_failure(job)
        return code

    @staticmethod
    def _read_result(job: Job) -> None:
        """Parse `meta.json` of a finished worker into the typed result of the job's kind (ValueError if odd)."""
        meta = json.loads((job.private / META).read_text())
        n = job.plan.n_soundings
        if job.kind == "query":
            job.result = QueryResult(
                n=int(meta["n"]),
                mean=float(meta["mean"]),
                n_above_half=int(meta["n_above_half"]),
                min=float(meta["min"]),
                max=float(meta["max"]),
                histogram=[int(c) for c in meta["histogram"]],
                n_not_inverted=int(meta.get("n_not_inverted", 0)),
            )
            if job.result.n != n or not (job.private / RESULT).is_file():
                raise ValueError("result does not match the posterior")
        elif job.kind == "region":
            job.region_result = RegionResult(
                **{k: meta[k] for k in RegionResult.model_fields if k in meta}
            )
            job.polygon = RegionPolygon(
                rings=meta["rings"],
                n_vertices=meta["n_vertices"],
                simplify_tolerance_m=meta["simplify_tolerance_m"],
            )
            if job.region_result.n_soundings != n or not (job.private / MASK).is_file():
                raise ValueError("result does not match the posterior")
        elif job.kind == "voronoi3d":
            job.voronoi3d_meta = Voronoi3dMeta(**meta["meta"])
            job.voronoi3d_result = Voronoi3dResult(
                **{"n_duplicate": 0, **meta["result"]}, max_vtu_wedges=query_job.vtu_max_wedges()
            )
            size = (job.private / VORONOI_BODY).stat().st_size
            if job.voronoi3d_meta.n_soundings != n or size != job.voronoi3d_result.body_bytes:
                raise ValueError("result does not match the posterior")
        elif job.kind == "text_query":
            job.text_query_result = TextQueryResult(**meta)
        elif job.kind == "llm_test":
            error = meta.get("error")
            job.llm_test_result = LlmTestResult(
                ok=bool(meta["ok"]),
                model=str(meta["model"]),
                error=None if error is None else library_error_detail(str(error)) or "failed",
            )
        elif job.kind == "percentile":
            assert isinstance(job.request, PercentileJobRequest)
            job.percentile_result = PercentileResult(
                n=int(meta["n"]),
                percentiles=[float(p) for p in meta["percentiles"]],
                quantity=meta["quantity"],
                unit=meta.get("unit"),
                label=str(meta["label"]),
                stats=[PercentileStats(**row) for row in meta["stats"]],
                clim=[float(c) for c in meta["clim"]],
                n_not_inverted=int(meta.get("n_not_inverted", 0)),
            )
            if (
                job.percentile_result.n != n
                or job.percentile_result.percentiles != job.request.percentiles
                or not (job.private / VALUES).is_file()
            ):
                raise ValueError("result does not match the posterior")
        elif job.kind == "demo_download":
            assert isinstance(job.request, DemoDownloadJobRequest) and job.target is not None
            files = [DemoDownloadFile(**row) for row in meta["files"]]
            expected = [(f.role, f.name, f.bytes) for f in demo_data.demo_files(job.request.case)]
            if [(f.role, f.name, f.bytes) for f in files] != expected:
                raise ValueError("the worker's files are not those of the case")
            post = next(f.name for f in files if f.role == "POST")
            shown = job.target.shown
            in_project = job.target.in_project and bool(shown)
            job.demo_download_result = DemoDownloadResult(
                case=job.request.case,
                folder=shown,
                files=files,
                post_path=f"{shown}/{post}" if in_project else post,
            )
        elif job.kind == "voronoi3d_vtu":
            job.vtu_result = VtuResult(**{k: meta[k] for k in VtuResult.model_fields})
            if (job.private / VORONOI_VTU).stat().st_size != job.vtu_result.file_bytes:
                raise ValueError("the file is not the one the worker wrote")
        else:
            job.volume_result = VolumeResult(
                **{k: meta[k] for k in VolumeResult.model_fields if k in meta}
            )
