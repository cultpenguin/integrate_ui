"""Response models. Field names and types here become the generated TypeScript contract."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, field_validator

from integrate_ui.project.manifest import valid_project_name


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
    """`path` is the only absolute path the API accepts (ADR-0009); `name` applies to a new project only."""

    model_config = ConfigDict(extra="forbid", strict=True)

    path: str
    create: bool = False
    name: str | None = None

    @field_validator("name")
    @classmethod
    def _valid_name(cls, value: str | None) -> str | None:
        if value is not None and not valid_project_name(value):
            raise ValueError("invalid project name")
        return value


class CloseResponse(BaseModel):
    closed: Literal[True]
