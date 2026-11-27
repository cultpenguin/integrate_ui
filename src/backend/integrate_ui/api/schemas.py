"""Response models. Field names and types here become the generated TypeScript contract."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from integrate_ui.contract import absent_when_none


class LibraryInfoModel(BaseModel):
    status: Literal["ok", "unavailable"]
    version: str | None
    git_sha: str | None
    public_names: int | None
    error: str | None


class HealthResponse(BaseModel):
    status: Literal["ok"]
    app_version: str
    library: LibraryInfoModel


class ErrorDetail(BaseModel):
    """Every error body of the project routes: a constant text, never a path or an echo of the request."""

    detail: str


class RequestFieldError(BaseModel):
    """One field of a malformed request body (pydantic's error, without the submitted value)."""

    loc: list[str | int] = Field(
        description="Path of the field INSIDE the job request, without `body` and the `kind` tag: e.g. "
        '`["query", "constraints", 0, "im"]` or `["percentiles", 3]`; `[]` for the whole request. A key that '
        "is not a plain identifier (an unknown field) is shown as `<key>`."
    )
    msg: str = Field(
        description="pydantic's message, e.g. `Input should be less than or equal to 99`."
    )
    type: str = Field(
        description="pydantic's error type, e.g. `less_than_equal`, `extra_forbidden`."
    )


class InvalidRequestDetail(BaseModel):
    """A `422` body: the constant `detail`; for a malformed `query` or `percentile` job request also `errors`, one
    per field, so that an edited query can be fixed field by field (never the submitted values)."""

    model_config = ConfigDict(json_schema_extra=absent_when_none("errors"))

    detail: str
    errors: list[RequestFieldError] | None = Field(
        default=None,
        description="Only for `POST /api/jobs` and `POST /api/jobs/estimate` with `kind` `query` or `percentile` "
        "(at most 20). Absent otherwise.",
    )


class OpenProjectRequest(BaseModel):
    """`path` is the only absolute path the API accepts (ADR-0009): any existing folder opens."""

    model_config = ConfigDict(extra="forbid", strict=True)

    path: str


class CloseResponse(BaseModel):
    closed: Literal[True]
