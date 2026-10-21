"""The job routes: probability queries, coherent areas and volumes as jobs (plan "Decision, slice 1", R75-R79).

- `POST /api/jobs/estimate` checks a job request against its files and answers the cost (shapes only); the body is
  the same as for `POST /api/jobs`: one union on `kind` (`query` on a POST file, `region` and `volume` on a finished
  job named by `parent`).
- `POST /api/jobs` starts it: a worker process runs the library (`adapter/query_worker.py`); the answer is the job
  status. `GET /api/jobs/{id}` polls it (state, progress, result summary), `DELETE /api/jobs/{id}` cancels a
  queued or running job and removes a finished one.
- Results: `GET /api/jobs/{id}/map` (query job: the probability per sounding as the raw float32 `[4, M]` array of
  `explore/map`, x, y, P, line_id, with the same `X-Array-Meta`), `GET /api/jobs/{id}/region` (region job: the raw
  uint8 mask, one byte per sounding of the FILE, `X-Array-Meta` with `n_true`) and `GET /api/jobs/{id}/polygon`
  (region job: the outline as JSON; a separate route so that polling a status stays small). A volume job's result is
  in its status (no arrays).
- Same rules as the explore routes: project-relative paths through `ProjectService.resolve_file`, constant error
  bodies, no path or library text in any response or header, `Cache-Control: no-store`. The PRIOR named by the POST
  file is found next to it as written or with `.h5` (explore's resolver: a regular, non-symlink file inside the
  project); a worker gets it as a symlink at the name the attribute has.
- Jobs run local code on files the user chose and the API has no authentication: with `--allow-network` on a
  non-loopback host the app is built with `enable_jobs=False` and every job route answers the constant `404`.

This module never imports `integrate`.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response

from integrate_ui.adapter.query_job import (
    QueryPlan,
    plan_query,
    plan_volume,
    probability_map,
    region_mask,
)
from integrate_ui.api.explore import _array, _binary, _prior_finder
from integrate_ui.api.project import (
    _INVALID_REQUEST,
    _PATH_ERRORS,
    _RESPONSES,
    Service,
    _error,
    _mapped,
)
from integrate_ui.jobs.models import (
    JobEstimate,
    JobId,
    JobRequest,
    JobStatus,
    QueryJobRequest,
    RegionJobRequest,
    RegionPolygon,
)
from integrate_ui.jobs.registry import JobRegistry


def _require_enabled(request: Request) -> None:
    if not request.app.state.enable_jobs:
        raise HTTPException(status_code=404, detail="not found")


def get_registry(request: Request) -> JobRegistry:
    registry: JobRegistry = request.app.state.jobs
    return registry


Registry = Annotated[JobRegistry, Depends(get_registry)]
JobPath = Annotated[JobId, Path(description="The job id.")]

_START_ERRORS = {
    **_PATH_ERRORS,
    **_INVALID_REQUEST,
    **_error(
        409,
        "The file is not a posterior with the needed arrays and a PRIOR found inside the project (or it could "
        "not be read), the model is not in the PRIOR, the PRIOR arrays are larger than the limit (`prior model "
        "too large for a query on this machine`, env `INTEGRATE_UI_MAX_QUERY_BYTES`), the parent job is not a "
        "finished job of the right kind, or the posterior changed since the parent ran.",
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


def _plan(body: JobRequest, service: Service, registry: JobRegistry) -> QueryPlan:
    """Validate `body` against the project and the registry and plan it (nothing is started)."""
    if isinstance(body, QueryJobRequest):
        file = service.resolve_file(body.path)
        return plan_query(file, _prior_finder(service, body.path), body.query)
    if isinstance(body, RegionJobRequest):
        return registry.plan_region(body)[1]
    inputs = registry.prepare_volume(body)
    relative = inputs.parent.relative
    file = service.resolve_file(relative)
    return plan_volume(file, _prior_finder(service, relative), body.metric, inputs.needs_scaffold)


@router.post("/estimate", response_model=JobEstimate, responses=_START_ERRORS)
def estimate_job(body: JobRequest, service: Service, registry: Registry) -> JobEstimate:
    """The cost of a job: soundings, realizations, bytes the library loads, a seconds range.

    From array shapes only (nothing is computed). The seconds come from a calibration on the library's examples
    (see `adapter/query_job.py`): a range, not a promise. The same checks as starting the job. A `region` job
    needs no PRIOR (its bytes are 0): its cost is the Voronoi scaffold of the library's `find_coherent_area`.
    """
    with _mapped():
        plan = _plan(body, service, registry)
    return JobEstimate(
        n_soundings=plan.n_soundings,
        n_post=plan.n_post,
        n_layers=plan.n_layers,
        prior_bytes=plan.prior_bytes,
        post_bytes=plan.post_bytes,
        seconds_min=plan.seconds_min,
        seconds_max=plan.seconds_max,
        max_bytes=plan.max_bytes,
    )


@router.post("", response_model=JobStatus, responses=_START_ERRORS)
def start_job(body: JobRequest, service: Service, registry: Registry) -> JobStatus:
    """Start a job in a worker process.

    - `kind: query`: the probability query `query` on the POST file `path` (project-relative).
    - `kind: region`: `find_coherent_area` on the probability of the finished query job `parent`, from `seed_index`
      (default: the sounding of maximum P) while the best neighbour has P >= `p_min`; the seed is always in the
      region, so it has at least one sounding. A seed the library's edge filter dropped fails the job with `seed is
      not usable`. Needs no PRIOR.
    - `kind: volume`: the percentiles of the `metric` per sounding (the library's percentile `query`) summed over
      the region (`from_region_job` of a finished region job, or `indices`, file sounding indices of a lasso; the
      cell areas come from the library's Voronoi scaffold) with `region_volumes`. `parent` is a finished query or
      region job on the same POST file.

    At most 2 jobs run at once, others queue; at most 8 jobs are kept (the oldest finished is evicted). Nothing is
    written into the project. Poll `GET /api/jobs/{id}`.
    """
    with _mapped():
        plan = _plan(body, service, registry)
        if isinstance(body, QueryJobRequest):
            file = service.resolve_file(body.path)
            return registry.submit_query(file, body.path, plan, body)
        if isinstance(body, RegionJobRequest):
            return registry.submit_region(body)
        return registry.submit_volume(registry.prepare_volume(body), body, plan)


@router.get("/{job_id}", response_model=JobStatus, responses=_error(422, "Malformed job id."))
def job_status(job_id: JobPath, registry: Registry, response: Response) -> JobStatus:
    """State, progress `{done, total, fraction}`, error (constant text) and, when done, the result of the kind."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return registry.status(job_id)


@router.delete("/{job_id}", response_model=JobStatus, responses=_error(422, "Malformed job id."))
def cancel_job(job_id: JobPath, registry: Registry, response: Response) -> JobStatus:
    """Cancel a queued or running job (its process group is killed; it stays listed as `cancelled`).

    A finished job is removed (its temporary files too) and its last status returned. The request must carry
    `Content-Type: application/json` like every mutating `/api` request.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return registry.cancel(job_id)


_RESULT_ERRORS = {
    **_PATH_ERRORS,
    **_error(409, "The job has no result of this kind, or the posterior changed since it started."),
    **_error(422, "Malformed job id."),
    **_error(503, "The INTEGRATE library cannot be imported."),
}


@router.get(
    "/{job_id}/map",
    response_class=Response,
    responses={
        **_binary("Float32 `[4, M]`: x, y, P (probability, 0..1), line_id."),
        **_RESULT_ERRORS,
    },
)
def job_map(job_id: JobPath, registry: Registry) -> Response:
    """The probability of a finished query job per sounding, for the map view.

    Raw little-endian float32, shape `[4, M]` (rows `x, y, value, line_id`, value = P), `X-Array-Meta` as in
    `explore/map`: `clim` `[0, 1]`, `kind` `continuous`, the library's `temperature` colormap (as `explore/map` for
    `stat=P`), `label` `P(...)` from the question. Above 200,000 soundings every `stride`-th sounding is served.
    """
    with _mapped():
        job, p_file = registry.result(job_id)
        registry.ensure_unchanged(job)
        result = probability_map(job.post, p_file, job.request.query.describe())  # type: ignore[union-attr]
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
