"""The module routes (ADR-0006 forms, ADR-0014 runs): the specs, the server's check and THE call text.

- `GET /api/modules` lists the modules (one per library function), `GET /api/modules/{module_id}` serves one
  `ModuleSpec` (JSON Schema with the `x-*` vocabulary and the cross-field rules).
- `POST /api/modules/{module_id}/validate` checks values as the run would (field errors with the constant texts of
  `docs/design/module-form.md` §3, unknown keys refused) and answers the output name, whether it is taken in the open
  project and the next free `_2`, `_3`, ... name.
- `POST /api/modules/{module_id}/call` does the same and adds the library arguments that would be sent, the call line
  and the Copy-as-Python text (built here, never by the browser; a run stores the same text in its file).
- Nothing runs and nothing is written: the run is `POST /api/jobs` with `kind: module`, the preview `kind:
  module_preview`. Constant error bodies; no absolute path in any response. Works without a project (then no name is
  checked) and with `--read-only`.
- `integrate_rejection` (ADR-0015) is checked with its two input files too (`api/inversion.py`: the files must be in
  the open project, `id_use` against the DATA file and the PRIOR's forward-modelled data, `ip_range` against the
  soundings, `T_N_above` against the realizations used): those are field errors as well. The answer adds `backend`,
  `repeatable`, `notes` and `n_soundings`; `call_line` shortens a long `ip_range`, `python` has all of it.

This module never imports `integrate`.
"""

from typing import Annotated, Literal

from fastapi import APIRouter, Path, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from integrate_ui.api import inversion
from integrate_ui.api.project import _INVALID_REQUEST, _RESPONSES, _error, _mapped
from integrate_ui.contract import optional_in_contract
from integrate_ui.jobs.models import ModuleParams
from integrate_ui.modules import get_module, module_ids
from integrate_ui.modules.calls import free_name, prepare
from integrate_ui.modules.inversion_rejection import MODULE_ID as INVERSION
from integrate_ui.modules.spec import FieldError, ModuleList, ModuleSpec, ModuleSummary
from integrate_ui.project.service import NoProjectOpen, ProjectService


class ModuleValuesRequest(BaseModel):
    """The form's values (`params`, by field name) and the output name (also accepted as `params.output`)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    params: ModuleParams = {}
    output: Annotated[str, Field(max_length=255)] | None = None


class ModuleValidation(BaseModel):
    valid: bool
    errors: list[FieldError] = Field(
        description="One per refused field (unknown keys too), with the constant texts of the form."
    )
    output: str | None = Field(
        description="The output file name (`.h5` added; the default `PRIOR_<generator>_N<N>.h5` or "
        "`POST_<prior>_Nu<N_use>_aT<autoT>[_sub<n>].h5` when none is given); None when the values are not valid."
    )
    output_taken: bool = Field(
        description="A file (or link) of that name exists in the open project."
    )
    free_output: str | None = Field(
        description="The name a run started now would write: `output`, or the first free `_2`, `_3`, ... "
        "(None without a project or valid values)."
    )


class ModuleCallText(ModuleValidation):
    model_config = ConfigDict(json_schema_extra=optional_in_contract("notes"))

    params: dict[str, object] = Field(
        description="The library arguments that would be sent (schema order; hidden, null and app fields left "
        "out). Empty when not valid."
    )
    seed: int | None = Field(description="The seed (None: drawn when the run starts).")
    call_line: str | None = Field(
        description="`integrate.<fn>(..., f_prior_h5='<free_output or output>')`."
    )
    python: str | None = Field(
        description="The Copy-as-Python text: imports, `np.random.seed(<seed>)`, the call line."
    )
    backend: Literal["jax", "numpy"] | None = Field(
        default=None, description="`integrate_rejection`: the backend the call passes."
    )
    repeatable: bool | None = Field(
        default=None, description="`integrate_rejection`: whether the seed repeats the run."
    )
    notes: list[str] = Field(
        default=[], description="`integrate_rejection`: run-bar notes (the correlation note)."
    )
    n_soundings: int | None = Field(
        default=None, description="`integrate_rejection`: soundings the run inverts."
    )


router = APIRouter(prefix="/modules", tags=["modules"], responses=_RESPONSES)
ModulePath = Annotated[
    str, Path(pattern=r"^[a-z][a-z0-9_]{0,63}$", description="A module id (`GET /api/modules`).")
]
_NOT_FOUND = _error(404, "No such module.")


def _service(request: Request) -> ProjectService:
    service: ProjectService = request.app.state.project
    return service


@router.get("", response_model=ModuleList)
def list_modules(response: Response) -> ModuleList:
    """The modules: one per library function (first: the generic prior generators, layered first)."""
    response.headers["Cache-Control"] = "no-store"
    modules = []
    for module_id in module_ids():
        _, spec = get_module(module_id)
        modules.append(
            ModuleSummary(
                id=spec.id,
                title=spec.title,
                source=spec.source,
                description=spec.description,
                group=spec.group,
            )
        )
    return ModuleList(modules=modules)


@router.get(
    "/{module_id}",
    response_model=ModuleSpec,
    responses={**_NOT_FOUND, **_error(422, "Malformed module id.")},
)
def module_spec(module_id: ModulePath, response: Response) -> ModuleSpec:
    """The `ModuleSpec` of one library function: `params_schema` (JSON Schema + `x-*`) and `rules`."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return get_module(module_id)[1]


def _invalid(errors: list[FieldError]) -> ModuleCallText:
    return ModuleCallText(
        valid=False,
        errors=errors,
        output=None,
        output_taken=False,
        free_output=None,
        params={},
        seed=None,
        call_line=None,
        python=None,
    )


def _inversion_validation(body: ModuleValuesRequest, request: Request) -> ModuleCallText:
    """`integrate_rejection`: the spec check plus the cross-file checks (the files must be in the open project)."""
    built = inversion.prepare(_service(request), body.params, body.output)
    call = built.prepared.call
    if call is None:
        return _invalid(built.prepared.errors)
    root = _service(request).root().path
    free = free_name(root, call.output)
    shown = call.with_output(free) if free is not None else call
    return ModuleCallText(
        valid=True,
        errors=[],
        output=call.output,
        output_taken=free != call.output,
        free_output=free,
        params={k: (list(v) if k == "ip_range" else v) for k, v in call.library_kwargs().items()},
        seed=call.seed,
        call_line=shown.call_line(short=True),
        python=shown.python(),
        backend=call.backend,
        repeatable=call.repeatable,
        notes=list(call.notes),
        n_soundings=call.n,
    )


def _validation(module_id: str, body: ModuleValuesRequest, request: Request) -> ModuleCallText:
    if module_id == INVERSION:
        get_module(module_id)
        return _inversion_validation(body, request)
    prepared = prepare(module_id, body.params, body.output)
    call = prepared.call
    if call is None:
        return ModuleCallText(
            valid=False,
            errors=prepared.errors,
            output=None,
            output_taken=False,
            free_output=None,
            params={},
            seed=None,
            call_line=None,
            python=None,
        )
    free = None
    taken = False
    try:
        root = _service(request).root().path
    except NoProjectOpen:
        root = None
    if root is not None:
        free = free_name(root, call.output)
        taken = free != call.output
    shown = call.with_output(free) if free is not None else call
    return ModuleCallText(
        valid=True,
        errors=[],
        output=call.output,
        output_taken=taken,
        free_output=free,
        params=call.library_kwargs(),
        seed=call.seed,
        call_line=shown.call_line(),
        python=shown.python(),
    )


_CHECK_ERRORS = {**_NOT_FOUND, **_INVALID_REQUEST}


@router.post("/{module_id}/validate", response_model=ModuleValidation, responses=_CHECK_ERRORS)
def validate_module(
    module_id: ModulePath, body: ModuleValuesRequest, request: Request, response: Response
) -> ModuleValidation:
    """Check values as a run would: field errors (`valid` false, still 200), the output name and its free form."""
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        checked = _validation(module_id, body, request)
    return ModuleValidation(**checked.model_dump(include=set(ModuleValidation.model_fields)))


@router.post("/{module_id}/call", response_model=ModuleCallText, responses=_CHECK_ERRORS)
def module_call(
    module_id: ModulePath, body: ModuleValuesRequest, request: Request, response: Response
) -> ModuleCallText:
    """The validation plus the call line and the Copy-as-Python text of these values (no job, nothing written).

    The output in the text is the name a run started now would write (`free_output`). The text of a started run
    (its `module.python` in the job status) is the one stored in the file; it differs only when the name or the seed
    was chosen at the start.
    """
    response.headers["Cache-Control"] = "no-store"
    with _mapped():
        return _validation(module_id, body, request)
