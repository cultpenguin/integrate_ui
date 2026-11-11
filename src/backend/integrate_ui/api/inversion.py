"""The inversion page's cross-file facts and THE server-side build of an `integrate_rejection` call (ADR-0015).

- `GET /api/inversion/inputs?data=<DATA>&prior=<PRIOR>` answers `InversionInputs`: per data type of the DATA file its
  noise (as the likelihood uses it), number of values and whether the PRIOR holds matching forward-modelled data
  (`id_prior`, sizes, the reason when not), the PRIOR's size, the soundings, `forward` (`no_forward_data` drives the
  notice of design §2.2) and the backend a run uses (jax when importable, else numpy; never `REJECTION_BACKEND`).
  Shapes and attributes only; works with `--read-only`; constant errors as the other file routes.
- `prepare(...)` is used by the module routes (`validate`, `call`) and the job routes (`module`, `module_preview`):
  the spec check (`check_params`) plus the cross-file checks; the files are resolved inside the project
  (`ProjectService.resolve_file`: regular files, no symlink) and passed to the library by their normalized
  project-relative names.

This module never imports `integrate`.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response

from integrate_ui.adapter.data_arrays import NotDataFile
from integrate_ui.adapter.h5 import NotHdf5, UnreadableHdf5
from integrate_ui.adapter.inversion_inputs import PriorNotReadable, read_inputs
from integrate_ui.adapter.post_arrays import NotPosterior
from integrate_ui.api.project import _PATH_ERRORS, _RESPONSES, Service, _error, _mapped
from integrate_ui.jobs.errors import InvalidJobRequest
from integrate_ui.modules import get_module
from integrate_ui.modules.inversion_rejection import (
    MODULE_ID,
    InversionInputs,
    PreparedRejection,
    RejectionCall,
    prepare_rejection,
    preview_soundings,
)
from integrate_ui.modules.spec import FieldError
from integrate_ui.project.paths import InvalidProjectPath, validate_relative_path
from integrate_ui.project.service import NoProjectOpen, ProjectService

Links = list[tuple[str, Path]]
router = APIRouter(prefix="/inversion", tags=["inversion"], responses=_RESPONSES)

NOT_FOUND = "No such file in the project."
NOT_DATA = "Not a DATA file: it has no observed data /D{i}/d_obs."
NOT_READABLE = "Not a readable HDF5 file."
NO_PROJECT = "Open a project first."

FileQuery = Annotated[
    str, Query(max_length=4096, description="A file of the project, relative to its root.")
]


def normalized(relative: str) -> str:
    """The project-relative name as the library gets it (`./a//b.h5` -> `a/b.h5`)."""
    return "/".join(validate_relative_path(relative))


@router.get(
    "/inputs",
    response_model=InversionInputs,
    responses={
        **_PATH_ERRORS,
        **_error(409, "The DATA file has no observed data, or a file cannot be read."),
        **_error(415, "The file is not an HDF5 file."),
        **_error(422, "Malformed request."),
        **_error(503, "The INTEGRATE library cannot be imported."),
    },
)
def inversion_inputs(
    service: Service, response: Response, data: FileQuery, prior: FileQuery | None = None
) -> InversionInputs:
    """The cross-file facts of a DATA file and (optionally) a PRIOR for `integrate_rejection`.

    `forward`: `ok`; `no_forward_data` (the PRIOR has no `/D{k}`: show the notice, Run off); `no_match` (none of its
    `/D{k}` fits a data type); `no_prior`. Rows with `usable` false carry the constant `reason`.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        data_path = service.resolve_file(data)
        prior_path = service.resolve_file(prior) if prior is not None else None
        return read_inputs(
            data_path,
            normalized(data),
            prior_path,
            normalized(prior) if prior is not None else None,
        )


@dataclass(frozen=True)
class Inversion:
    prepared: PreparedRejection
    inputs: InversionInputs | None
    links: list[tuple[str, Path]]


def _resolve(
    service: ProjectService, name: str, value: Any, errors: list[FieldError]
) -> tuple[str, Path] | None:
    if not isinstance(value, str) or not value:
        return None  # the spec check reports it
    try:
        return normalized(value), service.resolve_file(value)
    except NoProjectOpen:
        errors.append(FieldError(field=name, message=NO_PROJECT))
    except (FileNotFoundError, InvalidProjectPath, NotADirectoryError, PermissionError):
        errors.append(FieldError(field=name, message=NOT_FOUND))
    return None


def prepare(service: ProjectService, params: Mapping[str, Any], output: str | None) -> Inversion:
    """The checked `integrate_rejection` call of `params` (field errors in `prepared.errors`)."""
    _, spec = get_module(MODULE_ID)
    errors: list[FieldError] = []
    data = _resolve(service, "f_data_h5", params.get("f_data_h5"), errors)
    prior = _resolve(service, "f_prior_h5", params.get("f_prior_h5"), errors)
    inputs = None
    if data is not None and prior is not None:
        try:
            inputs = read_inputs(data[1], data[0], prior[1], prior[0])
        except NotDataFile:
            errors.append(FieldError(field="f_data_h5", message=NOT_DATA))
        except (NotHdf5, UnreadableHdf5, NotPosterior):
            errors.append(FieldError(field="f_data_h5", message=NOT_READABLE))
        except PriorNotReadable:
            errors.append(FieldError(field="f_prior_h5", message=NOT_READABLE))
    prepared = prepare_rejection(spec, params, output, inputs, errors)
    links = [data, prior] if data is not None and prior is not None else []
    return Inversion(prepared, inputs, links)  # type: ignore[arg-type]


def job_call(
    service: ProjectService,
    params: Mapping[str, Any],
    output: str | None,
    *,
    preview: bool = False,
    focus: int | None = None,
) -> tuple[RejectionCall, InversionInputs, list[tuple[str, Path]]]:
    """The call of a job request (`InvalidJobRequest` -> constant 422 when the values fail); a preview's call is
    the same on up to 5 soundings of the chosen ones (numpy: serial)."""
    built = prepare(service, params, output)
    call = built.prepared.call
    if call is None or built.inputs is None:
        if any(e.message == NO_PROJECT for e in built.prepared.errors):
            raise NoProjectOpen("no project is open")
        raise InvalidJobRequest("the values do not pass the spec")
    if preview:
        chosen = call.subset if call.subset is not None else range(call.n_total)
        call = call.with_soundings(preview_soundings(chosen, focus))
    return call, built.inputs, built.links
