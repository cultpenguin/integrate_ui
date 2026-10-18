"""Response models. Field names and types here become the generated TypeScript contract."""

from typing import Literal

from pydantic import BaseModel


class LibraryInfoModel(BaseModel):
    status: Literal["ok", "unavailable"]
    version: str | None
    path: str | None
    git_sha: str | None
    public_names: int | None
    error: str | None


class HealthResponse(BaseModel):
    status: Literal["ok"]
    app_version: str
    library: LibraryInfoModel
