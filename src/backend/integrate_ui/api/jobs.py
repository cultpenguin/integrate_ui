"""The job routes: probability queries, coherent areas and volumes as jobs (plan "Decision, slice 1", R75-R79).

- `POST /api/jobs/estimate` checks a job request against its files and answers the cost (shapes only); the body is
  the same as for `POST /api/jobs`: one union on `kind` (`query` on a POST file, `region` and `volume` on a finished
  job named by `parent`).
- `POST /api/jobs` starts it: a worker process runs the library (`adapter/query_worker.py`); the answer is the job
  status. `GET /api/jobs/{id}` polls it (state, progress, result summary), `DELETE /api/jobs/{id}` cancels a
  queued or running job and removes a finished one.
- Results: `GET /api/jobs/{id}/map` (query job: the probability per sounding as the raw float32 `[4, M]` array of
  `explore/map`, x, y, P, line_id, with the same `X-Array-Meta`; percentile job: `?percentile=<value>`, one
  percentile per sounding in the same format), `GET /api/jobs/{id}/region` (region job: the raw
  uint8 mask, one byte per sounding of the FILE, `X-Array-Meta` with `n_true`) and `GET /api/jobs/{id}/polygon`
  (region job: the outline as JSON; a separate route so that polling a status stays small). A volume job's result is
  in its status (no arrays).
- `voronoi3d` jobs (a POST file's statistic on exact 3D Voronoi columns, `post_to_voronoi_columns`): the estimate
  carries `voronoi3d` (columns, layers, layer cells, transfer bytes, a suggested stride; above the cap of layer
  cells the estimate answers with `over_cap` and a start is the constant `409`). `GET /api/jobs/{id}/voronoi3d`
  serves the columns as raw little-endian blocks with `X-Array-Meta` = `Voronoi3dMeta`; with `uncertainty_stat` a
  second library call adds the 7th block `uncertainty` (that statistic on the same cells). That second call never
  fails the job and the statistic is never refused: when the file does not hold it, or the library refuses it
  (`Voronoi3dResult.uncertainty_note`), the result is that of the first call alone.
- `voronoi3d_vtu` jobs (`parent`: a finished voronoi3d job): a worker writes the library's grid
  (`voronoi_columns_to_grid`) as a ParaView `.vtu` file; the estimate carries `vtu` (wedges, file and memory bytes,
  the cap), a start above the cap is the constant `409`, and `GET /api/jobs/{id}/vtu` downloads the file of the done
  job. The `.vtu` is never built in the server process.
- Same rules as the explore routes: project-relative paths through `ProjectService.resolve_file`, constant error
  bodies, no path or library text in any response or header, `Cache-Control: no-store`. The PRIOR named by the POST
  file is found relative to its folder, never by name, as written or with `.h5` (explore's resolver: a regular,
  non-symlink file inside the project); a worker gets it as a symlink at the name the attribute has.
- Jobs run local code on files the user chose and the API has no authentication: with `--allow-network` on a
  non-loopback host the app is built with `enable_jobs=False` and every job route answers the constant `404`.
- Ask (ADR-0018): `llm_test` tests a LiteLLM model and key (`query_test_llm`, no file); `percentile` computes the
  per-sounding percentiles of a metric (`query` with `metric`). A malformed `query` or `percentile` body answers
  `422` with `errors` (`loc`, `msg`, `type` per field, never the submitted values) so that an edited query can be
  fixed field by field; every other malformed body keeps the constant `422`.
- Module jobs (ADR-0014, `jobs/module_jobs.py`): `module_preview` runs a module's library call at the preview size
  into a private temp file (`GET /api/jobs/{id}/preview-figure` renders the library's figure of it, nothing is written
  into the project); `module` writes ONE new file into the project root (staged under `.integrate-ui-staging/`,
  never overwriting, with the provenance attribute). A `module` start answers the constant `403` with `--read-only`
  or when the project folder is not writable. Their estimate is `JobEstimate.module`.
- `demo_download` (the DAUGAARD demo data, `adapter/demo_data.py`): the worker writes three files with the library's
  `get_case_data` into `folder`: project-relative with a project open; without one an absolute folder, accepted only
  on a loopback bind (the switch of `GET /api/fs/dirs`; `403` otherwise). That absolute folder, as the client sent it,
  is the only absolute path a job response ever carries (`demo_download_result.folder`). Its estimate is
  `JobEstimate.demo_download` (bytes still to download, free disk, the memory note, `refused`); a start answers
  `403` with `--read-only` or an unwritable folder and `409` when the disk is too small or another download into
  the folder runs.

This module never imports `integrate`.
"""

import os
import re
from pathlib import PurePosixPath
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from fastapi.responses import FileResponse

from integrate_ui.adapter import demo_data, native_view, query_job
from integrate_ui.adapter.demo_data import DownloadPlan, DownloadTarget
from integrate_ui.adapter.post_arrays import meta_json
from integrate_ui.adapter.query_job import (
    QueryPlan,
    Voronoi3dTooLarge,
    percentile_map,
    plan_llm_test,
    plan_percentile,
    plan_query,
    plan_text_query,
    plan_volume,
    plan_voronoi3d,
    probability_map,
    region_mask,
)
from integrate_ui.adapter.query_worker import VALUES, VORONOI_BODY, VORONOI_COLUMNS, VORONOI_VTU
from integrate_ui.adapter.render import FigureRenderer
from integrate_ui.api import inversion
from integrate_ui.api.explore import ARRAY_HEADER, _array, _binary, _prior_finder
from integrate_ui.api.project import (
    _INVALID_FIELDS,
    _PATH_ERRORS,
    _RESPONSES,
    FIGURE_CALL_HEADER,
    ModelQuery,
    Service,
    _error,
    _mapped,
    get_renderer,
)
from integrate_ui.jobs.errors import (
    InvalidJobRequest,
    NoJobResult,
    NoSuchJob,
    NotEnoughDisk,
    NotEnoughMemory,
)
from integrate_ui.jobs.models import (
    DemoDownloadEstimate,
    DemoDownloadJobRequest,
    DemoFileEstimate,
    JobEstimate,
    JobId,
    JobRequest,
    JobStatus,
    LlmTestJobRequest,
    ModuleEstimate,
    ModuleJobRequest,
    ModulePreviewJobRequest,
    NativeViewOpened,
    PercentileJobRequest,
    QueryJobRequest,
    RegionJobRequest,
    RegionPolygon,
    TextQueryJobRequest,
    VolumeJobRequest,
    Voronoi3dEstimate,
    Voronoi3dJobRequest,
    Voronoi3dViewState,
    Voronoi3dVtuJobRequest,
    VtuEstimate,
)
from integrate_ui.jobs.module_jobs import ModuleJobs
from integrate_ui.jobs.registry import JobRegistry, VolumeInputs
from integrate_ui.modules import cost, inversion_cost
from integrate_ui.modules.calls import ModuleCall, prepare
from integrate_ui.modules.inversion_rejection import MODULE_ID as INVERSION
from integrate_ui.modules.inversion_rejection import RejectionCall
from integrate_ui.modules.prior_generic import PREVIEW_N
from integrate_ui.project.service import NoProjectOpen, ProjectService

WRITES_DISABLED = "saving is disabled on this server"


def _require_enabled(request: Request) -> None:
    if not request.app.state.enable_jobs:
        raise HTTPException(status_code=404, detail="not found")


def get_registry(request: Request) -> JobRegistry:
    registry: JobRegistry = request.app.state.jobs
    return registry


Registry = Annotated[JobRegistry, Depends(get_registry)]


def get_module_jobs(request: Request) -> ModuleJobs:
    modules: ModuleJobs = request.app.state.module_jobs
    return modules


Modules = Annotated[ModuleJobs, Depends(get_module_jobs)]
JobPath = Annotated[JobId, Path(description="The job id.")]

_START_ERRORS = {
    **_PATH_ERRORS,
    **_INVALID_FIELDS,
    **_error(
        409,
        "The file is not a posterior with the needed arrays and a PRIOR found inside the project (or it could "
        "not be read), the model is not in the PRIOR, the PRIOR arrays are larger than the limit (`prior model "
        "too large for a query on this machine`, env `INTEGRATE_UI_MAX_QUERY_BYTES`), the parent job is not a "
        "finished job of the right kind, or the posterior changed since the parent ran. `voronoi3d`: the "
        "statistic `stat` is not in the file, the DATA (`f5_data`, with UTMX, UTMY, ELEVATION) or the PRIOR (`f5_prior`, "
        "with the depth grid `x` of the model) is not found inside the project, or (start only) the layer cells "
        "are above the cap (`too many cells for the 3D view`). `voronoi3d_vtu`: the parent is not a finished "
        "voronoi3d job, or (start only) its wedges are above the cap (`too many cells for a .vtu export`). "
        "Subset runs (ADR-0015): no sounding of the POST (`voronoi3d`: of the stride's selection) was inverted "
        "(`no sounding was inverted in this run`), or a region seed was not inverted (`the seed was not "
        "inverted in this run`). "
        "`module` (start only): `not enough free disk space`, `not enough memory for this run`, `no free file "
        "name`, or `.integrate-ui-staging` is not a real directory (`the staging folder cannot be used`). "
        "`demo_download` (start only): `not enough free disk space`, or `a download into this folder is "
        "running`.",
    ),
    **_error(
        403,
        "`module` start: `saving is disabled on this server` (--read-only), or the project folder is not "
        "writable (`permission denied`). `demo_download`: an absolute folder on a server not bound to loopback "
        "(`a folder outside a project needs a local server`, estimate and start); start: --read-only or the "
        "folder is not writable.",
    ),
    **_error(415, "The file is not an HDF5 file."),
    **_error(429, "Too many jobs: every kept job is queued or running."),
    **_error(503, "The INTEGRATE library cannot be imported."),
}

router = APIRouter(
    prefix="/jobs",
    tags=["jobs"],
    dependencies=[Depends(_require_enabled)],
    responses={
        **_RESPONSES,
        **_error(404, "No such job, no project is open, or jobs are off (non-loopback bind)."),
    },
)


def _demo_plan(
    body: DemoDownloadJobRequest, service: ProjectService, request: Request
) -> tuple[DownloadTarget, DownloadPlan]:
    """The checked folder of a demo download (project-relative with a project open, else absolute on loopback only)
    and what it needs."""
    current = service.current()
    root = current[0].path if current is not None else None
    target = demo_data.resolve_target(body.folder, root, request.app.state.browse_filesystem)
    return target, demo_data.plan_download(body.case, target.path)


def _demo_estimate(plan: DownloadPlan) -> JobEstimate:
    low, high = plan.seconds
    return JobEstimate(
        n_soundings=0,
        n_post=0,
        n_layers=0,
        prior_bytes=0,
        post_bytes=0,
        seconds_min=low,
        seconds_max=high,
        max_bytes=0,
        demo_download=DemoDownloadEstimate(
            case=plan.case,  # type: ignore[arg-type]
            files=[
                DemoFileEstimate(
                    role=f.file.role, name=f.file.name, bytes=f.file.bytes, present=f.present
                )
                for f in plan.files
            ],
            total_bytes=plan.total_bytes,
            download_bytes=plan.download_bytes,
            needed_disk_bytes=plan.needed_disk_bytes,
            free_disk_bytes=plan.free_disk_bytes,
            largest_file_bytes=plan.largest_file_bytes,
            memory_bytes=plan.largest_file_bytes * demo_data.MEMORY_FACTOR,
            available_memory_bytes=cost.available_memory(),
            refused=plan.refused,
            note=demo_data.download_note(plan),
            source=demo_data.DEMO_SOURCE,
        ),
    )


def _plan(body: JobRequest, service: Service, registry: JobRegistry) -> QueryPlan:
    """Validate `body` against the project and the registry and plan it (nothing is started)."""
    if isinstance(body, QueryJobRequest):
        file = service.resolve_file(body.path)
        return plan_query(file, _prior_finder(service, body.path), body.query)
    if isinstance(body, RegionJobRequest):
        return registry.plan_region(body)[1]
    if isinstance(body, Voronoi3dJobRequest):
        file = service.resolve_file(body.path)
        return plan_voronoi3d(file, _prior_finder(service, body.path), body)
    if isinstance(body, Voronoi3dVtuJobRequest):
        return registry.plan_vtu(body)[1]
    if isinstance(body, TextQueryJobRequest):
        file = service.resolve_file(body.path)
        return plan_text_query(file, _prior_finder(service, body.path))
    if isinstance(body, PercentileJobRequest):
        file = service.resolve_file(body.path)
        return plan_percentile(file, _prior_finder(service, body.path), body.metric)
    if isinstance(body, LlmTestJobRequest):
        return plan_llm_test()
    inputs = _volume_inputs(body, service, registry)
    file = service.resolve_file(inputs.relative)
    plan = plan_volume(
        file, _prior_finder(service, inputs.relative), body.metric, inputs.needs_scaffold
    )
    if body.region.indices is not None and max(body.region.indices) >= plan.n_soundings:
        raise InvalidJobRequest("index outside the posterior")
    return plan


def _volume_inputs(body: VolumeJobRequest, service: Service, registry: JobRegistry) -> VolumeInputs:
    """The volume request checked against its jobs; with `path`, the POST file of the open project."""
    if body.path is not None:
        return registry.prepare_volume(body, service.resolve_file(body.path), body.path)
    return registry.prepare_volume(body)


ModuleRequest = ModuleJobRequest | ModulePreviewJobRequest


def _module_call(body: ModuleRequest) -> ModuleCall:
    """The checked call of a module request (`InvalidJobRequest` -> constant 422 when the values fail the spec)."""
    overrides = {"N": PREVIEW_N} if isinstance(body, ModulePreviewJobRequest) else None
    output = body.output if isinstance(body, ModuleJobRequest) else None
    prepared = prepare(body.module, body.params, output, overrides)
    if prepared.call is None:
        raise InvalidJobRequest("the values do not pass the spec")
    return prepared.call


def _inversion_call(
    body: ModuleRequest, service: ProjectService
) -> tuple[RejectionCall, inversion.InversionInputs, inversion.Links]:
    preview = isinstance(body, ModulePreviewJobRequest)
    return inversion.job_call(
        service,
        body.params,
        None if preview else body.output,  # type: ignore[union-attr]
        preview=preview,
        focus=body.focus if preview else None,  # type: ignore[union-attr]
    )


_SAME_PREVIEW_IGNORES = ("ip_range", "parallel", "Ncpu", "Nchunks")


def _inversion_estimate(
    body: ModuleRequest, service: ProjectService, modules: ModuleJobs
) -> tuple[RejectionCall, ModuleEstimate, inversion.Links]:
    """`integrate_rejection`: the checked call, its cost (refined by a done preview of the same inputs), the links."""
    call, inputs, links = _inversion_call(body, service)
    try:
        root = service.root().path
    except NoProjectOpen:
        root = None
    timing = None
    if isinstance(body, ModuleJobRequest) and body.preview is not None:
        try:
            job, _ = modules.preview(body.preview)
        except (NoSuchJob, NoJobResult):
            job = None
        theirs = job.call if job is not None else None
        if isinstance(theirs, RejectionCall) and theirs.backend == call.backend:
            same = {k: v for k, v in call.kwargs if k not in _SAME_PREVIEW_IGNORES}
            other = {k: v for k, v in theirs.kwargs if k not in _SAME_PREVIEW_IGNORES}
            result = job.preview_result if job is not None else None
            if same == other and result is not None:
                timing = inversion_cost.PreviewTiming(
                    n=theirs.n,
                    library_seconds=result.library_seconds,
                    phase_seconds=result.phase_seconds,
                    file_bytes=result.file_bytes,
                    device=result.device,
                )
    return call, inversion_cost.estimate(call, inputs, root, timing), links


def _module_estimate(
    body: ModuleRequest, service: ProjectService, modules: ModuleJobs
) -> tuple[ModuleCall, ModuleEstimate]:
    """The checked call and its cost; a `module` request needs an open project (`NoProjectOpen`)."""
    call = _module_call(body)
    try:
        root = service.root().path
    except NoProjectOpen:
        if isinstance(body, ModuleJobRequest):
            raise
        root = None
    preview = None
    if isinstance(body, ModuleJobRequest) and body.preview is not None:
        try:
            job, size = modules.preview_cost(body.preview)
        except (NoSuchJob, NoJobResult):
            job, size = None, 0
        if job is not None and job.call.module_id == call.module_id:
            ours = {k: v for k, v in call.kwargs if k != "N"}
            theirs = {k: v for k, v in job.call.kwargs if k != "N"}
            if ours == theirs:
                preview = cost.PreviewCost(job.call.n, size)
    return call, cost.estimate(call.module_id, call.n, call.library_kwargs(), root, preview)


@router.post("/estimate", response_model=JobEstimate, responses=_START_ERRORS)
def estimate_job(
    body: JobRequest, service: Service, registry: Registry, modules: Modules, request: Request
) -> JobEstimate:
    """The cost of a job: soundings, realizations, bytes the library loads, a seconds range.

    From array shapes only (nothing is computed). The seconds come from a calibration on the library's examples
    (see `adapter/query_job.py`): a range, not a promise. The same checks as starting the job. A `region` job
    needs no PRIOR (its bytes are 0): its cost is the Voronoi scaffold of the library's `find_coherent_area`.
    A `voronoi3d` job reads the whole statistic array (`post_bytes`; with `uncertainty_stat` that array as well
    when the model has it, for `auto` the largest of the candidates the model has; a named statistic the model
    does not have is not refused and counts nothing, as the start then makes no second call)
    and no PRIOR array; its `voronoi3d` field has the columns, layers, layer cells, transfer bytes (with the block
    `uncertainty` when requested) and `suggested_stride` (the smallest stride within the
    web default of layer cells). Unlike the start, the estimate of a job above the cap of layer cells is answered
    (`over_cap` true), so that the client can show the suggested stride. A `voronoi3d_vtu` job reads nothing; its
    `vtu` field has the wedges, the approximate file size and peak memory, and the cap (`over_cap` true above it;
    the start then refuses).

    A `percentile` job is costed as a `volume` job's percentile `query` (no Voronoi scaffold). An `llm_test` job
    reads no file: a fixed range (2-60 s), all sizes 0, and no project needs to be open.

    A `module` or `module_preview` job has its cost in `module` (the posterior fields are 0): seconds, file size
    and memory from the per-realization costs of the parity inventory (the file size from a done preview of the
    same values when `preview` names one), the free disk and memory, `refused` and `confirm` (above 10 s or 1 GB).
    A `module` estimate needs an open project (its disk). Values that fail the spec are the constant `422`; the
    field errors come from `POST /api/modules/{id}/validate`.

    A `demo_download` job has its cost in `demo_download` (the posterior fields are 0): every file of the case with
    `present` (already in the folder with the expected size: skipped), the bytes still to download, the free disk at
    the folder (its nearest existing parent), `needed_disk_bytes` (+10 %), `refused` `disk` when the free disk is
    smaller (the start then answers `409`), the largest file and the memory (the library holds a whole file in memory
    while downloading it), and a `note` for the dialog. The seconds assume 50 MB/s down to 2 MB/s.
    """
    if isinstance(body, DemoDownloadJobRequest):
        with _mapped():
            _, plan = _demo_plan(body, service, request)
        return _demo_estimate(plan)
    if isinstance(body, ModuleJobRequest | ModulePreviewJobRequest):
        with _mapped():
            if body.module == INVERSION:
                _, module, _ = _inversion_estimate(body, service, modules)
            else:
                _, module = _module_estimate(body, service, modules)
        return JobEstimate(
            n_soundings=0,
            n_post=0,
            n_layers=0,
            prior_bytes=0,
            post_bytes=0,
            seconds_min=module.seconds_min,
            seconds_max=module.seconds_max,
            max_bytes=0,
            module=module,
        )
    with _mapped():
        plan = _plan(body, service, registry)
    size, vtu = plan.voronoi, plan.vtu
    return JobEstimate(
        n_soundings=plan.n_inverted,
        n_post=plan.n_post,
        n_layers=plan.n_layers,
        prior_bytes=plan.prior_bytes,
        post_bytes=plan.post_bytes,
        seconds_min=plan.seconds_min,
        seconds_max=plan.seconds_max,
        max_bytes=plan.max_bytes,
        n_not_inverted=plan.n_not_inverted,
        voronoi3d=None
        if size is None
        else Voronoi3dEstimate(
            n_columns=size.n_columns,
            n_layers=size.n_layers,
            layer_cells=size.layer_cells,
            transfer_bytes=size.transfer_bytes,
            suggested_stride=size.suggested_stride,
            default_layer_cells=query_job.VORONOI_DEFAULT_LAYER_CELLS,
            max_layer_cells=query_job.VORONOI_MAX_LAYER_CELLS,
            over_cap=size.layer_cells > query_job.VORONOI_MAX_LAYER_CELLS,
        ),
        vtu=None
        if vtu is None
        else VtuEstimate(
            n_wedges=vtu.n_wedges,
            file_bytes=vtu.file_bytes,
            memory_bytes=vtu.memory_bytes,
            max_wedges=vtu.max_wedges,
            over_cap=vtu.over_cap,
        ),
    )


@router.post("", response_model=JobStatus, responses=_START_ERRORS)
def start_job(
    body: JobRequest, service: Service, registry: Registry, modules: Modules, request: Request
) -> JobStatus:
    """Start a job in a worker process.

    - `kind: query`: the probability query `query` on the POST file `path` (project-relative).
    - `kind: region`: `find_coherent_area` on the probability of the finished query job `parent`, from `seed_index`
      (default: the sounding of maximum P) while the best neighbour has P >= `p_min`; the seed is always in the
      region, so it has at least one sounding. A seed the library's edge filter dropped fails the job with `seed is
      not usable`. Needs no PRIOR.
    - `kind: volume`: the percentiles of the `metric` per sounding (the library's percentile `query`) summed over
      the region (`from_region_job` of a finished region job, or `indices`, file sounding indices of a lasso; the
      cell areas come from the library's Voronoi scaffold, or `whole`: every inverted sounding of the POST) with
      `region_volumes`. `parent` is a finished query or region job on the same POST file; without one, `path`
      names the POST file (project-relative), with `indices` or `whole` as the region.
    - `kind: voronoi3d`: `post_to_voronoi_columns` of the statistic `stat` of `/M{model}` of the POST file `path`
      on every `stride`-th sounding (`iz_step`, `z_max`, `r_max` as the library's), with the DATA and PRIOR files
      the POST file names, found inside the project. Result: `GET /api/jobs/{id}/voronoi3d`. Refused (`409`)
      above the cap of layer cells (see the estimate). `uncertainty_stat` (`Entropy`, `LogStd` or `Std`, read as
      given; or `auto`, chosen after the first call; never refused): a second `post_to_voronoi_columns` with that
      key on the soundings of the first call's columns, sent as the block `uncertainty`. No second call and no
      block when the file does not hold the statistic under `/M{model}`. The second call never fails the job: when
      the library refuses it (a `ValueError` or `KeyError`, e.g. the statistic is NaN for every selected sounding)
      the job is done with the first call's result alone, `library_calls` lists that call only, and
      `voronoi3d_result.uncertainty_note` has the library's message.
    - `kind: text_query`: the library's `query_from_text` (an LLM, through LiteLLM) on the PRIOR of the POST file
      `path`: `text` (the question in words) and the PRIOR's model description go to the provider of `model`.
      `api_key` is used for this call only (never stored, logged or returned; without it the server's environment
      is used). The answer is checked against the query schema: `text_query_result` holds the probability `query`
      (None for a percentile answer), the volume `metric` and the LLM's `interpretation`. An answer that is no
      valid query fails as `library_error` with the reason in `error_detail`.
    - `kind: llm_test`: the library's `query_test_llm(model=..., api_key=<key>, verbose=0)`: one tiny request to the
      provider of `model` (no project file; no project needs to be open). `api_key` travels as `text_query`'s
      (never stored, logged or returned). Done: `llm_test_result` `{ok, model, error?}`; `error` is the library's
      text with the key replaced by `<key>`; LiteLLM not installed is a done test with `ok` false.
    - `kind: percentile`: the library's percentile `query(<POST>, {"metric": ..., "percentiles": [...]})` on the
      POST file `path`: values `[N, n_percentiles]` per sounding (NaN for soundings not inverted in the run).
      `percentile_result` has, per percentile, min, max, mean and median over the inverted soundings, the unit and
      label of the metric and the maps' shared `clim`; the maps: `GET /api/jobs/{id}/map?percentile=<value>`.
    - `kind: voronoi3d_vtu`: `voronoi_columns_to_grid` of the columns of the finished voronoi3d job `parent`,
      saved as `.vtu` by a worker (the file stays with the job). Download: `GET /api/jobs/{id}/vtu`. Refused
      (`409`) above the wedge cap (see the estimate, `Voronoi3dResult.max_vtu_wedges`).

    - `kind: module_preview`: the module's library call (`module`, `params` as in its spec, the seed `params.seed`
      or a random one) with `N` = 1000 into a private temp file; `preview_result` lists the models, the figure is
      `GET /api/jobs/{id}/preview-figure`. A kept done preview of the same values and seed is answered again.
    - `kind: module`: the run (ADR-0014): the library writes into `.integrate-ui-staging/<job id>/`, then the file
      gets its name in the project root (`output`, default `PRIOR_<generator>_N<N>.h5`; `_2`, `_3`, ... when taken,
      never an overwrite) with the root attribute `integrate_ui_provenance`. `module.python` in the status is the
      Copy-as-Python text, identical to the provenance's `call`. Cancel, failure or a closed project leave nothing.
      `403` with `--read-only` or an unwritable folder; `409` when the estimate refuses (disk, memory).
    - `module: integrate_rejection` (ADR-0015): the same write path for a POST file. The worker runs in
      `.integrate-ui-staging/<job id>/work/`, where the project-relative names of `f_data_h5` and `f_prior_h5` are
      symlinks to the project files, with an explicit `backend` (jax when importable, else numpy; never
      `REJECTION_BACKEND`), `np.random.seed(seed)` (jax imported before it) and the posterior statistics inside the
      call; the provenance adds `run` (backend, parallel, Ncpu, Nchunks, the subset, the notes). `module_preview`
      runs it on up to 5 of the chosen soundings (`focus` replaces the nearest) in a private folder; its figures:
      `GET /api/jobs/{id}/preview-figure?figure=data_fit|post_stats&sounding=<i>`. Cancel stops the worker
      politely, kills its process group 5 s later and unlinks the shared memory it left.

    - `kind: demo_download`: the files of `case` (`GET /api/demo`) with the library's `get_case_data(case=...,
      filelist=['UI/<name>'], showInfo=-1)`, one call per file, into `folder` (project-relative with a project open; else
      absolute, loopback only). Each file is downloaded into `<folder>/.integrate-ui-download/`, checked (HDF5
      signature, expected size) and moved into the folder; a file already there with the expected size is skipped.
      Progress counts files (`progress.label` names the file and its size). Done: `demo_download_result` (`folder`,
      the files with `skipped`, `post_path`: project-relative with a project open, so the UI can select it; without
      one relative to `folder`, which the UI opens with `POST /api/project/open`). Failed: `library_error` with the
      reason in `error_detail`. Cancel, failure or a closed project leave no partial file in the folder. Opening or
      closing a project cancels a running download (like every job).

    At most 2 jobs run at once, others queue; at most 8 jobs are kept (the oldest finished is evicted); module jobs
    have their own 2 and 8. Only a `module` job writes into the project. Poll `GET /api/jobs/{id}`.
    """
    if isinstance(body, DemoDownloadJobRequest):
        with _mapped():
            target, plan = _demo_plan(body, service, request)
        if not request.app.state.writes_enabled:
            raise HTTPException(status_code=403, detail=WRITES_DISABLED)
        with _mapped():
            nearest = demo_data.nearest_existing(target.path)
            if nearest is None or not os.access(nearest, os.W_OK | os.X_OK):
                raise PermissionError("permission denied")
            if plan.refused == "disk":
                raise NotEnoughDisk("not enough free disk space")
            low, high = plan.seconds
            return registry.submit_demo_download(
                body, target, query_job.plan_demo_download((low, high))
            )
    if isinstance(body, ModulePreviewJobRequest):
        with _mapped():
            if body.module == INVERSION:
                rejection, _, links = _inversion_call(body, service)
                return modules.submit_preview(body, rejection, links)
            return modules.submit_preview(body, _module_call(body))
    if isinstance(body, ModuleJobRequest) and body.module == INVERSION:
        if not request.app.state.writes_enabled:
            raise HTTPException(status_code=403, detail=WRITES_DISABLED)
        with _mapped():
            rejection, estimate, links = _inversion_estimate(body, service, modules)
            if estimate.refused == "disk":
                raise NotEnoughDisk("not enough free disk space")
            if estimate.refused == "memory":
                raise NotEnoughMemory("not enough memory")
            return modules.submit_run(body, rejection, service.root().path, links)
    if isinstance(body, ModuleJobRequest):
        if not request.app.state.writes_enabled:
            raise HTTPException(status_code=403, detail=WRITES_DISABLED)
        with _mapped():
            call, estimate = _module_estimate(body, service, modules)
            if estimate.refused == "disk":
                raise NotEnoughDisk("not enough free disk space")
            if estimate.refused == "memory":
                raise NotEnoughMemory("not enough memory")
            return modules.submit_run(body, call, service.root().path)
    with _mapped():
        plan = _plan(body, service, registry)
        if isinstance(body, QueryJobRequest):
            file = service.resolve_file(body.path)
            return registry.submit_query(file, body.path, plan, body)
        if isinstance(body, RegionJobRequest):
            return registry.submit_region(body)
        if isinstance(body, Voronoi3dJobRequest):
            if plan.voronoi is None or plan.voronoi.layer_cells > query_job.VORONOI_MAX_LAYER_CELLS:
                raise Voronoi3dTooLarge("too many cells")
            return registry.submit_voronoi3d(service.resolve_file(body.path), body.path, plan, body)
        if isinstance(body, Voronoi3dVtuJobRequest):
            return registry.submit_vtu(body)
        if isinstance(body, TextQueryJobRequest):
            return registry.submit_text_query(
                service.resolve_file(body.path), body.path, plan, body
            )
        if isinstance(body, PercentileJobRequest):
            return registry.submit_percentile(
                service.resolve_file(body.path), body.path, plan, body
            )
        if isinstance(body, LlmTestJobRequest):
            return registry.submit_llm_test(plan, body)
        return registry.submit_volume(_volume_inputs(body, service, registry), body, plan)


@router.get("/{job_id}", response_model=JobStatus, responses=_error(422, "Malformed job id."))
def job_status(
    job_id: JobPath, registry: Registry, modules: Modules, response: Response
) -> JobStatus:
    """State, progress `{done, total, fraction}`, error (constant text; `error_detail` for an exception the library
    raised) and, when done, the result of the kind."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        if modules.has(job_id):
            return modules.status(job_id)
        return registry.status(job_id)


@router.delete("/{job_id}", response_model=JobStatus, responses=_error(422, "Malformed job id."))
def cancel_job(
    job_id: JobPath, registry: Registry, modules: Modules, response: Response
) -> JobStatus:
    """Cancel a queued or running job (its process group is killed; it stays listed as `cancelled`).

    A finished job is removed (its temporary files too) and its last status returned. The request must carry
    `Content-Type: application/json` like every mutating `/api` request. Cancelling a `module` job removes its
    staging folder (nothing reaches the project); removing a finished one never touches the file it wrote.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        if modules.has(job_id):
            return modules.cancel(job_id)
        return registry.cancel(job_id)


_RESULT_ERRORS = {
    **_PATH_ERRORS,
    **_error(409, "The job has no result of this kind, or the posterior changed since it started."),
    **_error(422, "Malformed job id."),
    **_error(503, "The INTEGRATE library cannot be imported."),
}


PercentileQuery = Annotated[
    float | None,
    Query(
        ge=0.0,
        le=100.0,
        description="Percentile jobs (required there, refused for query jobs): one of the job's `percentiles`.",
    ),
]
NO_SUCH_PERCENTILE = "not found"


@router.get(
    "/{job_id}/map",
    response_class=Response,
    responses={
        **_binary(
            "Float32 `[4, M]`: x, y, value, line_id; value = P (probability, 0..1) of a query job, or the "
            "requested percentile of a percentile job."
        ),
        **_RESULT_ERRORS,
        **_error(
            404,
            "No such job, no project is open, jobs are off, or `percentile` is not one of the job's.",
        ),
        **_error(
            422,
            "Malformed job id or `percentile`; `percentile` missing for a percentile job or given for a "
            "query job.",
        ),
    },
)
def job_map(
    job_id: JobPath, registry: Registry, service: Service, percentile: PercentileQuery = None
) -> Response:
    """The result of a finished query or percentile job per sounding, for the map view.

    Raw little-endian float32, shape `[4, M]` (rows `x, y, value, line_id`), `X-Array-Meta` as in `explore/map`,
    `kind` `continuous`. Above 200,000 soundings every `stride`-th sounding is served. The value is NaN for a
    sounding not inverted in the run of the POST (ADR-0015; `n_not_inverted` of the result, the indices in
    `explore/summary` `not_inverted`).

    - Query job (no `percentile`): value = P, `clim` `[0, 1]`, the library's `temperature` colormap (as
      `explore/map` for `stat=P`), `label` `P(...)` from the question.
    - Percentile job (`percentile` = one of the job's `percentiles`, e.g. `50`): the values of that percentile,
      coloured as the library's `query_percentile_plot` colours them: `cmap` `viridis`, `clim` the job's shared
      `percentile_result.clim` (the same for every percentile), `label` `P50 of <metric> [unit]`.
    """
    with _mapped():
        job = registry.job(job_id)
        if job.kind == "percentile":
            if percentile is None:
                raise InvalidJobRequest("a percentile is needed")
            job, values = registry.result(job_id, "percentile", VALUES)
            assert isinstance(job.request, PercentileJobRequest) and job.percentile_result
            column = next(
                (i for i, p in enumerate(job.request.percentiles) if abs(p - percentile) < 1e-9),
                None,
            )
            if column is None:
                raise NoSuchJob(NO_SUCH_PERCENTILE)
            registry.ensure_unchanged(job)
            outcome = job.percentile_result
            unit = f" [{outcome.unit}]" if outcome.unit else ""
            label = f"P{job.request.percentiles[column]:g} of {outcome.label}{unit}"
            assert job.post is not None
            result = percentile_map(
                job.post,
                values,
                column,
                outcome.clim,
                label,
                _prior_finder(service, job.relative),
            )
        else:
            if percentile is not None:
                raise InvalidJobRequest("a query job has no percentiles")
            job, p_file = registry.result(job_id)
            registry.ensure_unchanged(job)
            assert job.post is not None and isinstance(job.request, QueryJobRequest)
            result = probability_map(
                job.post,
                p_file,
                job.request.query.describe(),
                _prior_finder(service, job.relative),
            )
    return _array(result)


@router.get(
    "/{job_id}/region",
    response_class=Response,
    responses={
        **_binary(
            "Uint8 `[N]`: 1 where the sounding is in the region. Index i is sounding i of the FILE (never "
            "decimated, unlike the map above 200,000 soundings): `stride` is 1."
        ),
        **_RESULT_ERRORS,
    },
)
def job_region(job_id: JobPath, registry: Registry) -> Response:
    """The mask of a finished region job: raw uint8, one byte per sounding of the file.

    `X-Array-Meta`: dtype `uint8`, `shape` `[N]`, `stride` 1, `n_total` N, `n_true` (soundings in the region),
    `index_space` `file`. A map decimated by a `stride` shows sounding `i * stride` at point `i`: look the mask up
    with the file index.
    """
    with _mapped():
        job, mask_file = registry.result(job_id, "region", "mask.npy")
        assert job.region_result is not None
        result = region_mask(mask_file, job.region_result.n, "coherent area")
    return _array(result)


@router.get(
    "/{job_id}/polygon",
    response_model=RegionPolygon,
    responses={
        **_PATH_ERRORS,
        **_error(409, "The job is not a finished region job."),
        **_error(422, "Malformed job id."),
    },
)
def job_polygon(job_id: JobPath, registry: Registry, response: Response) -> RegionPolygon:
    """The outline of a finished region job: closed rings of absolute UTM coordinates, the exterior first, then
    the holes. At most 5000 vertices in all: the library's polygon is simplified (Douglas-Peucker, topology
    preserved) with the tolerance `simplify_tolerance_m` [m] when it has more (0: unchanged)."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        job, _ = registry.result(job_id, "region", "mask.npy")
        assert job.polygon is not None
        return job.polygon


VORONOI_HEADER_TEXT = (
    "Compact JSON: `Voronoi3dMeta` (see components.schemas): the blocks of the body (name, dtype, shape, "
    "offset_bytes, nbytes), origin, z, iz, stat, model, log, is_discrete, clim, lut, value_range, bounds and the "
    "exact library call(s); with the block `uncertainty` also uncertainty_stat, uncertainty_range and "
    "uncertainty_percentiles. Never a path."
)


@router.get(
    "/{job_id}/voronoi3d",
    response_class=Response,
    responses={
        200: {
            "description": "Blocks, each little-endian, C order, 4-byte aligned, in this order: `xy` float32 "
            "[Nc, 2] and `elevation` float32 [Nc] relative to `origin`, `poly_offset` uint32 [Nc + 1], "
            "`poly_xy` float32 [Nv, 2] relative to `origin`, `values` float32 [Nc, n_layers] (NaN kept), "
            "`sounding` uint32 [Nc]; only with `uncertainty_stat` (and its values): `uncertainty` float32 [Nc, n_layers] (NaN "
            "kept).",
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
            "headers": {
                ARRAY_HEADER: {"description": VORONOI_HEADER_TEXT, "schema": {"type": "string"}}
            },
        },
        **_RESULT_ERRORS,
    },
)
def job_voronoi3d(job_id: JobPath, registry: Registry) -> Response:
    """The Voronoi columns of a finished voronoi3d job, for the 3D view (the browser builds the prisms).

    One column per selected sounding (the library drops columns that are all NaN; a sounding not inverted in the
    run of the POST has none, ADR-0015, `n_not_inverted` in the meta when > 0): its convex Voronoi cell (counter-
    clockwise seen from above), hanging below the sounding's elevation, with one value per layer of the PRIOR
    depth grid. Coordinates are float32 relative to `origin` (`X-Array-Meta`): absolute x = `origin[0] + x`, the
    height of the top of layer k of column c = `origin[2] + elevation[c] - z[k]`. Colours: the library's (`clim`
    in value units, `log`, `lut` from its colormap); `library_call` is the exact call.
    """
    with _mapped():
        job, body = registry.result(job_id, "voronoi3d", VORONOI_BODY)
        registry.ensure_unchanged(job)
        assert job.voronoi3d_meta is not None
        meta = meta_json(job.voronoi3d_meta)
        if not body.is_file():
            raise FileNotFoundError("the result is gone")
    return FileResponse(
        body,
        media_type="application/octet-stream",
        headers={
            ARRAY_HEADER: meta,
            "Access-Control-Expose-Headers": ARRAY_HEADER,
            "Cache-Control": "no-store",
        },
    )


@router.post(
    "/{job_id}/native-view",
    response_model=NativeViewOpened,
    responses={
        **_PATH_ERRORS,
        **_error(
            409,
            "The job is not a done voronoi3d job, the posterior changed, the native viewer is not installed "
            "(`uv sync --extra desktop`) or the server has no display.",
        ),
        **_error(422, "Malformed job id or view state."),
    },
)
def job_native_view(
    job_id: JobPath, body: Voronoi3dViewState, registry: Registry
) -> NativeViewOpened:
    """Open the columns of a finished voronoi3d job in the native pyvistaqt viewer (ADR-0012) with the view state of
    the 3D tab: the library's `voronoi_columns_to_grid`, then `plot_voronoi_3d` (`threshold`, `opacity_out`, `z_scale`)
    when `show_volume` and `plot_voronoi_slices` for the slices that are on, the camera when given. The window opens
    on the machine of the server (the desktop window's or the browser's on a local server) and runs on its own."""
    with _mapped():
        job, columns = registry.result(job_id, "voronoi3d", VORONOI_COLUMNS)
        registry.ensure_unchanged(job)
        if not columns.is_file():
            raise FileNotFoundError("the result is gone")
        assert isinstance(job.request, Voronoi3dJobRequest)
        title = f"{PurePosixPath(job.relative).name}: {job.request.describe()}"
    try:
        native_view.open_viewer(columns, body.model_dump(mode="json"), title)
    except native_view.NativeViewerMissing:
        raise HTTPException(status_code=409, detail="the native viewer is not installed") from None
    except native_view.NoDisplay:
        raise HTTPException(status_code=409, detail="the server has no display") from None
    return NativeViewOpened()


def _vtu_name(relative: str, stat: str) -> str:
    stem = PurePosixPath(relative).stem
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("._") or "posterior"
    return f"{safe}_{stat}_voronoi3d.vtu"


@router.get(
    "/{job_id}/vtu",
    response_class=Response,
    responses={
        200: {
            "description": "A VTK XML unstructured grid of wedges (ParaView), as a download "
            '(`Content-Disposition: attachment; filename="<POST stem>_<stat>_voronoi3d.vtu"`).',
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
        },
        **_PATH_ERRORS,
        **_error(
            409,
            "The job is not a done voronoi3d_vtu job, or the posterior changed since its parent started.",
        ),
        **_error(422, "Malformed job id."),
    },
)
def job_vtu(job_id: JobPath, registry: Registry) -> Response:
    """The `.vtu` file a done `voronoi3d_vtu` job wrote: the library's 3D grid (`voronoi_columns_to_grid`).

    Wedge cells with cell data `value`, `log10_value` (when `log`), `sounding` and `iz`, and the colour scale as
    field data, exactly as the library builds it, plus the field `integrate_ui_provenance` (one JSON string: app
    and library versions, the exact library calls, the UTC time). The file name is
    `<POST stem>_<stat>_voronoi3d.vtu`. Nothing is computed here.
    """
    with _mapped():
        job, out = registry.result(job_id, "voronoi3d_vtu", VORONOI_VTU)
        registry.ensure_unchanged(job)
        assert job.source is not None
        if not out.is_file():
            raise FileNotFoundError("the result is gone")
    return FileResponse(
        out,
        media_type="application/octet-stream",
        filename=_vtu_name(job.relative, job.source.stat),
        headers={"Cache-Control": "no-store"},
    )


FigureQuery = Annotated[
    Literal["data_fit", "post_stats"] | None,
    Query(
        description="`integrate_rejection` previews: `data_fit` (`plot_data_prior_post`) or `post_stats` "
        "(`plot_post_stats`). Not with a prior preview."
    ),
]
SoundingQuery = Annotated[
    int | None,
    Query(
        ge=0,
        le=10_000_000,
        description="`integrate_rejection` previews: a file sounding of the preview (`i_plot`; one of "
        "`module.soundings`).",
    ),
]
DataIdQuery = Annotated[
    int | None,
    Query(
        ge=1,
        le=999,
        description="`data_fit`: the data id (`id=`; one of `preview_result.id_use`, default the first).",
    ),
]


@router.get(
    "/{job_id}/preview-figure",
    response_class=Response,
    responses={
        200: {
            "description": "The library's figure of the preview file as a PNG.",
            "content": {"image/png": {"schema": {"type": "string", "format": "binary"}}},
            "headers": {
                FIGURE_CALL_HEADER: {
                    "description": "Constant text: the library call that made the figure (never a path).",
                    "schema": {"type": "string"},
                }
            },
        },
        **_PATH_ERRORS,
        **_error(
            409,
            "The job is not a done module_preview job, the sounding is not one of the preview, or the figure "
            "could not be rendered.",
        ),
        **_error(422, "Malformed job id, model, figure, sounding or data id."),
        **_error(504, "The figure took longer than 60 seconds."),
    },
)
async def job_preview_figure(
    job_id: JobPath,
    modules: Modules,
    service: Service,
    renderer: Annotated[FigureRenderer, Depends(get_renderer)],
    model: ModelQuery = None,
    figure: FigureQuery = None,
    sounding: SoundingQuery = None,
    data_id: DataIdQuery = None,
) -> Response:
    """The library's own figure of a done preview (Tier 1), rendered by the figure worker (cached); the preview
    file lives in the job's private temp folder, never in the project.

    - Prior previews: `plot_prior_stats` (the figure of the PRIOR file view); `model` is the library's `im`.
    - `integrate_rejection` previews: `figure=data_fit` (default) is `plot_data_prior_post(f_post_h5, i_plot=sounding,
      id=data_id)`, `figure=post_stats` is `plot_post_stats(f_post_h5, i_plot=sounding, im=model)`, both with
      `hardcopy=False`; `sounding` is required and must be one of the preview's soundings. The figure reads the
      project's DATA and PRIOR through the preview's links (the project must still be open).
    """
    with _mapped():
        job, file = modules.preview(job_id)
        call = job.call
        if isinstance(call, RejectionCall):
            if sounding is None or call.subset is None or sounding not in call.subset:
                raise NoJobResult("not a sounding of the preview")
            kind = "POST_STATS" if figure == "post_stats" else "POST_FIT"
            if kind == "POST_FIT":
                if model is not None or (data_id is not None and data_id not in call.id_use):
                    raise NoJobResult("no such figure")
                chosen = data_id if data_id is not None else call.id_use[0]
                drawn = await renderer.figure(
                    file,
                    service.root().path,
                    f"module-preview/{job_id}",
                    kind,
                    sounding=sounding,
                    data_id=chosen,
                )
            else:
                if data_id is not None:
                    raise NoJobResult("no such figure")
                drawn = await renderer.figure(
                    file,
                    service.root().path,
                    f"module-preview/{job_id}",
                    kind,
                    model,
                    sounding=sounding,
                )
        else:
            if figure is not None or sounding is not None or data_id is not None:
                raise NoJobResult("no such figure")
            drawn = await renderer.figure(
                file, file.parent, f"module-preview/{job_id}", "PRIOR", model
            )
    return Response(
        content=drawn.png,
        media_type="image/png",
        headers={FIGURE_CALL_HEADER: drawn.call, "Cache-Control": "no-store"},
    )
