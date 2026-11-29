"""The saved-decision routes (ADR-0010): the only routes that write into the project, and only below `decisions/`.

- `POST /api/project/decisions` saves the results of finished jobs (query, optional region and volume) of the open
  project as `decisions/<slug>-<UTC time>-<4 hex>.json` plus a `.npz` with the arrays, with the lineage (input files and
  their fingerprints, versions, library calls) and the parent decision. `GET /api/project/decisions` lists them with
  their status (`current`, `inputs_changed`, `input_missing`), `GET .../{id}` reads one, `GET .../{id}/map|region|polygon`
  serve the saved arrays like the job routes do, `DELETE .../{id}` removes one. `GET /api/project/lineage` is the graph
  of files and decisions computed from the records.
- Writes (`POST`, `DELETE`) answer the constant `403 saving is disabled on this server` with `--read-only` or when jobs
  are off (a network bind); reads still work. Like every mutating `/api` request they need `application/json`.
- Same rules as the other project routes: constant error bodies, project-relative paths only, no absolute path in any
  response, `Cache-Control: no-store`. The writer and its safety rules are in `project/results.py`.

This module never imports `integrate`.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response

from integrate_ui.adapter import results_io
from integrate_ui.adapter.query_job import probability_map_of
from integrate_ui.api.explore import _array, _binary, _prior_finder
from integrate_ui.api.jobs import Registry
from integrate_ui.api.project import (
    _INVALID_REQUEST,
    _PATH_ERRORS,
    _RESPONSES,
    Service,
    _error,
    _mapped,
)
from integrate_ui.jobs.errors import InvalidJobRequest
from integrate_ui.jobs.models import RegionPolygon
from integrate_ui.jobs.record import build_saved
from integrate_ui.project.results import DecisionStore, NoSuchRecord
from integrate_ui.project.results_models import (
    DecisionId,
    DecisionList,
    DecisionSummary,
    DeleteResult,
    Lineage,
    SavedDecision,
    SaveDecisionRequest,
)

DISABLED_DETAIL = "saving is disabled on this server"


def _require_writes(request: Request) -> None:
    if not request.app.state.writes_enabled:
        raise HTTPException(status_code=403, detail=DISABLED_DETAIL)


router = APIRouter(prefix="/project", tags=["decisions"], responses=_RESPONSES)
RecordPath = Annotated[DecisionId, Path(description="The id of a saved decision.")]
_WRITE_ERRORS = {
    **_PATH_ERRORS,
    **_error(403, f"`{DISABLED_DETAIL}` (--read-only or jobs off), or the folder is not writable."),
}
_READ_ERRORS = {**_PATH_ERRORS, **_error(422, "Malformed id.")}


@router.post(
    "/decisions",
    response_model=DecisionSummary,
    dependencies=[Depends(_require_writes)],
    responses={
        **_WRITE_ERRORS,
        **_INVALID_REQUEST,
        **_error(413, "The record would be larger than 20 MB (or its JSON larger than 1 MiB)."),
        **_error(
            409,
            "A job is not finished or of the wrong kind, the posterior changed since it ran, the project holds "
            "500 saved decisions, or `decisions/` is not a real directory.",
        ),
    },
)
def save_decision(
    body: SaveDecisionRequest, service: Service, registry: Registry, response: Response
) -> DecisionSummary:
    """Save the results of the finished jobs into the project (the explicit user action; nothing else writes).

    Reuses the results the jobs hold (probability, region mask, outline, volumes); the jobs must belong to the open
    project and to the same POST file, and the POST must be unchanged since the query ran. Creates `decisions/` on
    the first save. Writes `<slug>-<YYYYMMDD>-<HHMMSS>-<4 hex>.json` (readable JSON, schema `integrate-ui-decision/1`)
    and `.npz` (`P` float32, the region mask packed as bits, the outline rings as float64) atomically; never
    overwrites. `title` (at most 120 characters, default the question) only shapes the file name; `parent_id` names
    a saved decision this one is derived from.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        root = service.root()
        store = DecisionStore(root)
        if body.parent_id is not None and not store.exists(body.parent_id):
            raise InvalidJobRequest("no such parent decision")
        record, source = build_saved(registry, root, body)
        return store.save(record, source)


@router.get("/decisions", response_model=DecisionList, responses=_READ_ERRORS)
def list_decisions(
    service: Service,
    response: Response,
    post: Annotated[
        str | None,
        Query(max_length=4096, description="Only decisions of this POST file (project-relative)."),
    ] = None,
) -> DecisionList:
    """The saved decisions, newest first (at most 500, then `truncated`), each with its status."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return DecisionStore(service.root()).list(post)


@router.get("/decisions/{record_id}", response_model=SavedDecision, responses=_READ_ERRORS)
def get_decision(record_id: RecordPath, service: Service, response: Response) -> SavedDecision:
    """The full record (the JSON file) plus `path`, `status` and the status per input file."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return DecisionStore(service.root()).load(record_id)


_ARRAY_ERRORS = {
    **_READ_ERRORS,
    **_error(409, "The saved arrays are damaged or do not match the POST file."),
}


@router.get(
    "/decisions/{record_id}/map",
    response_class=Response,
    responses={
        **_binary(
            "Float32 `[4, M]`: x, y, P (probability, 0..1), line_id. Same as `GET /api/jobs/{id}/map`."
        ),
        **_ARRAY_ERRORS,
    },
)
def decision_map(record_id: RecordPath, service: Service) -> Response:
    """The saved probability per sounding with the POST's coordinates, for the map view, without re-running.

    The same body and `X-Array-Meta` as `GET /api/jobs/{id}/map`. The coordinates are read from the POST file now: a
    changed POST is served as long as it still has the same number of soundings (see the record's `status`); `409`
    otherwise, `404` when the file is gone.
    """
    with _mapped():
        store = DecisionStore(service.root())
        record = store.load(record_id)
        post = service.resolve_file(record.inputs.post.path)
        arrays = store.arrays_path(record_id)
        result = probability_map_of(
            post,
            lambda _np, n: results_io.read_p(arrays, n),
            record.question.text,
            _prior_finder(service, record.inputs.post.path),
        )
    return _array(result)


@router.get(
    "/decisions/{record_id}/region",
    response_class=Response,
    responses={
        **_binary(
            "Uint8 `[N]`: 1 where the sounding is in the region; index i is sounding i of the FILE. Same as "
            "`GET /api/jobs/{id}/region`."
        ),
        **_ARRAY_ERRORS,
    },
)
def decision_region(record_id: RecordPath, service: Service) -> Response:
    """The saved region mask (raw uint8, FILE indices, `X-Array-Meta` with `n_true`); `404` without a region."""
    with _mapped():
        store = DecisionStore(service.root())
        record = store.load(record_id)
        if not record.arrays.has_region_mask:
            raise NoSuchRecord("not found")
        label = "coherent area" if record.region and record.region.kind == "coherent" else "region"
        result = results_io.saved_region_mask(store.arrays_path(record_id), label)
    return _array(result)


@router.get("/decisions/{record_id}/polygon", response_model=RegionPolygon, responses=_ARRAY_ERRORS)
def decision_polygon(record_id: RecordPath, service: Service, response: Response) -> RegionPolygon:
    """The saved outline of a coherent area, like `GET /api/jobs/{id}/polygon`; `404` without one."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        store = DecisionStore(service.root())
        record = store.load(record_id)
        if record.arrays.n_rings == 0:
            raise NoSuchRecord("not found")
        tolerance = record.region.simplify_tolerance_m if record.region else None
        return results_io.saved_polygon(store.arrays_path(record_id), tolerance or 0.0)


@router.delete(
    "/decisions/{record_id}",
    response_model=DeleteResult,
    dependencies=[Depends(_require_writes)],
    responses={**_WRITE_ERRORS, **_error(422, "Malformed id.")},
)
def delete_decision(record_id: RecordPath, service: Service, response: Response) -> DeleteResult:
    """Remove a saved decision: only its `.json` (which must be a record of this app) and `.npz` in `decisions/`."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        DecisionStore(service.root()).delete(record_id)
    return DeleteResult(deleted=record_id)


@router.get("/lineage", response_model=Lineage, responses=_PATH_ERRORS)
def project_lineage(service: Service, response: Response) -> Lineage:
    """Files and saved decisions with how they relate, computed from the saved records (no index file).

    Nodes: `file` (POST, PRIOR, DATA a record used; `exists`, `status`) and `decision`; edges: an input file to the
    decision that used it, and a parent decision to the one derived from it. At most 2000 nodes (`truncated`).
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return DecisionStore(service.root()).lineage()
