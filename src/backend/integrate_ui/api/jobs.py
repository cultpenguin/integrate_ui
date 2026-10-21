"""The job routes: probability queries as jobs on a POST file of the open project (plan "Decision, slice 1", R75-R78).

- `POST /api/jobs/estimate` checks the query against the POST and its PRIOR and answers the cost (shapes only).
- `POST /api/jobs` starts it: a worker process runs the library's `query` (`adapter/query_worker.py`); the answer is
  the job status. `GET /api/jobs/{id}` polls it (state, progress, result summary), `DELETE /api/jobs/{id}` cancels a
  queued or running job and removes a finished one, `GET /api/jobs/{id}/map` serves the probability per sounding
  as the raw float32 `[4, M]` array of `explore/map` (x, y, P, line_id) with the same `X-Array-Meta`.
- Same rules as the explore routes: project-relative paths through `ProjectService.resolve_file`, constant error
  bodies, no path or library text in any response or header, `Cache-Control: no-store`. The PRIOR must be found
  next to the POST file under the name it is written with (the library opens it exactly so) as a regular file
  inside the project: else the constant `409`.
- Jobs run local code on files the user chose and the API has no authentication: with `--allow-network` on a
  non-loopback host the app is built with `enable_jobs=False` and every job route answers the constant `404`.

This module never imports `integrate`.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response

from integrate_ui.adapter.post_arrays import NotPosterior
from integrate_ui.adapter.query_job import plan_query, probability_map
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
    EstimateRequest,
    JobEstimate,
    JobRequest,
    JobStatus,
)
from integrate_ui.jobs.registry import JobRegistry


def _require_enabled(request: Request) -> None:
    if not request.app.state.enable_jobs:
        raise HTTPException(status_code=404, detail="not found")


def get_registry(request: Request) -> JobRegistry:
    registry: JobRegistry = request.app.state.jobs
    return registry


Registry = Annotated[JobRegistry, Depends(get_registry)]
JobId = Annotated[str, Path(pattern=r"^[0-9a-f]{16}$", description="The job id.")]

_START_ERRORS = {
    **_PATH_ERRORS,
    **_INVALID_REQUEST,
    **_error(
        409,
        "The file is not a posterior with the needed arrays and a PRIOR found as written inside the project (or "
        "it could not be read), the model is not in the PRIOR, or the PRIOR arrays are larger than the limit "
        "(`prior model too large for a query on this machine`, env `INTEGRATE_UI_MAX_QUERY_BYTES`).",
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


@router.post("/estimate", response_model=JobEstimate, responses=_START_ERRORS)
def estimate_job(body: EstimateRequest, service: Service) -> JobEstimate:
    """The cost of a probability query: soundings, realizations, bytes the library loads, a seconds range.

    From array shapes only (nothing is computed). The seconds come from a calibration on the library's examples
    (see `adapter/query_job.py`): a range, not a promise. The same checks as starting the job.
    """
    with _mapped():
        file = service.resolve_file(body.path)
        plan = plan_query(file, _prior_finder(service, body.path), body.query)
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
    """Start the probability query `query` on the POST file `path` (project-relative) in a worker process.

    At most 2 jobs run at once, others queue; at most 8 jobs are kept (the oldest finished is evicted). Nothing is
    written into the project. Poll `GET /api/jobs/{id}`.
    """
    with _mapped():
        file = service.resolve_file(body.path)
        plan = plan_query(file, _prior_finder(service, body.path), body.query)
        return registry.submit(file, plan, body.query)


@router.get("/{job_id}", response_model=JobStatus, responses=_error(422, "Malformed job id."))
def job_status(job_id: JobId, registry: Registry, response: Response) -> JobStatus:
    """State, progress `{done, total, fraction}`, error (constant text) and, when done, the summary of P."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return registry.status(job_id)


@router.delete("/{job_id}", response_model=JobStatus, responses=_error(422, "Malformed job id."))
def cancel_job(job_id: JobId, registry: Registry, response: Response) -> JobStatus:
    """Cancel a queued or running job (its process group is killed; it stays listed as `cancelled`).

    A finished job is removed (its temporary files too) and its last status returned. The request must carry
    `Content-Type: application/json` like every mutating `/api` request.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return registry.cancel(job_id)


@router.get(
    "/{job_id}/map",
    response_class=Response,
    responses={
        **_binary("Float32 `[4, M]`: x, y, P (probability, 0..1), line_id."),
        **_PATH_ERRORS,
        **_error(409, "The job has no result, or the posterior changed since it started."),
        **_error(422, "Malformed job id."),
        **_error(503, "The INTEGRATE library cannot be imported."),
    },
)
def job_map(job_id: JobId, registry: Registry) -> Response:
    """The probability of a finished query job per sounding, for the map view.

    Raw little-endian float32, shape `[4, M]` (rows `x, y, value, line_id`, value = P), `X-Array-Meta` as in
    `explore/map`: `clim` `[0, 1]`, `kind` `continuous`, the library's `temperature` colormap (as `explore/map` for
    `stat=P`), `label` `P(...)` from the question. Above 200,000 soundings every `stride`-th sounding is served.
    """
    with _mapped():
        job, p_file = registry.result(job_id)
        changed = job.post.stat()
        if (changed.st_size, changed.st_mtime_ns) != job.stat:  # not the posterior that was queried
            raise NotPosterior("the posterior changed")
        result = probability_map(job.post, p_file, job.spec.describe())
    return _array(result)
