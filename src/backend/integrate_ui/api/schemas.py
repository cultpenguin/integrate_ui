"""Response models. Field names and types here become the generated TypeScript contract."""

from typing import Literal

from pydantic import BaseModel, ConfigDict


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


class OpenProjectRequest(BaseModel):
    """`path` is the only absolute path the API accepts (ADR-0009): any existing folder opens."""

    model_config = ConfigDict(extra="forbid", strict=True)

    path: str


class CloseResponse(BaseModel):
    closed: Literal[True]
