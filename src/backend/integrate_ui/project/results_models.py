"""Typed models of a saved decision (ADR-0010, schema `integrate-ui-decision/1`) and of the routes around it.

The JSON file of a record is exactly `SavedRecord` (no `status`, no `path`: those are computed when it is read).
Project-relative paths only, always with `/`; never an absolute path. Models read from disk ignore unknown fields
(a newer minor version may add some); the schema string must match.
"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from integrate_ui.jobs.models import (
    MAX_NOTES,
    QueryConstraint,
    QueryMetric,
    QueryResult,
    VolumeResult,
)

SCHEMA = "integrate-ui-decision/1"
MAX_TITLE = 120
ID_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,100}$"
DecisionId = Annotated[str, Field(pattern=ID_PATTERN, description="The record id: its file stem.")]
Status = Literal["current", "inputs_changed", "input_missing"]


class SavedInput(BaseModel):
    """An input file as it was when the jobs ran: project-relative path and fingerprint."""

    path: str = Field(description="Project-relative, `/` separators.")
    size: int
    mtime_ns: int


class SavedInputs(BaseModel):
    post: SavedInput
    prior: SavedInput | None = None
    data: SavedInput | None = Field(
        default=None, description="Only when the DATA file named by the POST is inside the project."
    )


class SavedQuestion(BaseModel):
    constraints: list[QueryConstraint]
    metric: QueryMetric | None = Field(
        default=None, description="The percentile metric of the volume."
    )
    percentiles: list[float] | None = None
    text: str


class SavedRegion(BaseModel):
    kind: Literal["coherent", "indices"] = Field(
        description="`coherent`: `find_coherent_area`; `indices`: a hand drawn set of soundings."
    )
    n: int = Field(description="Soundings in the region.")
    area_m2: float
    p_min: float | None = None
    seed: int | None = Field(default=None, description="Seed sounding (FILE index).")
    max_area_m2: float | None = None
    polygon_vertices: int | None = None
    simplify_tolerance_m: float | None = None


class SavedArrays(BaseModel):
    file: str = Field(description="Base name of the array file next to the JSON.")
    n: int = Field(description="Length of `P` and of the region mask: soundings of the FILE.")
    has_region_mask: bool
    n_rings: int


class SavedRecord(BaseModel):
    """The JSON of `decisions/<id>.json`."""

    model_config = ConfigDict(extra="ignore")

    schema_: Literal["integrate-ui-decision/1"] = Field(
        default=SCHEMA, alias="schema", description="Always `integrate-ui-decision/1`."
    )
    id: DecisionId
    title: str
    notes: str
    created: datetime = Field(description="UTC.")
    question: SavedQuestion
    probability: QueryResult
    region: SavedRegion | None
    volumes: VolumeResult | None
    inputs: SavedInputs
    n_soundings: int
    n_post: int
    app_version: str
    library_version: str | None
    library_git_sha: str | None
    library_calls: list[str] = Field(description="The exact library calls, in order.")
    parent_id: DecisionId | None = None
    arrays: SavedArrays


class SaveDecisionRequest(BaseModel):
    """Save the results of finished jobs (of the same POST, of the open project) into the project."""

    model_config = ConfigDict(extra="forbid", strict=True)

    query_job: Annotated[str, Field(pattern=r"^[0-9a-f]{16}$")]
    region_job: Annotated[str, Field(pattern=r"^[0-9a-f]{16}$")] | None = None
    volume_job: Annotated[str, Field(pattern=r"^[0-9a-f]{16}$")] | None = None
    title: Annotated[str, Field(max_length=MAX_TITLE)] = ""
    notes: Annotated[str, Field(max_length=MAX_NOTES)] = ""
    parent_id: DecisionId | None = Field(
        default=None, description="A saved decision this one is derived from."
    )


class DecisionSummary(BaseModel):
    """One saved decision in a list (and the answer of a save)."""

    id: str
    title: str
    created: datetime
    path: str = Field(description="Project-relative path of the JSON file.")
    status: Status
    post: str = Field(description="Project-relative path of the POST file.")
    question_text: str
    n_soundings: int
    probability_mean: float
    region: SavedRegion | None
    volumes: VolumeResult | None
    parent_id: str | None


class DecisionList(BaseModel):
    decisions: list[DecisionSummary] = Field(description="Newest first, at most 500.")
    truncated: bool


class SavedDecision(SavedRecord):
    """The record as read back, with what is computed now."""

    path: str
    status: Status = Field(
        description="`current`; `inputs_changed` (size or mtime of an input differs); `input_missing`."
    )
    input_status: dict[str, Status] = Field(
        description="Status per input: `post`, `prior`, `data`."
    )


class DeleteResult(BaseModel):
    deleted: str


class LineageNode(BaseModel):
    id: str = Field(description="`file:<path>` or `decision:<id>`.")
    kind: Literal["file", "decision"]
    role: Literal["post", "prior", "data"] | None = None
    path: str | None = Field(default=None, description="Files: project-relative path.")
    title: str | None = Field(default=None, description="Decisions: the title.")
    exists: bool | None = Field(default=None, description="Files: is it still there.")
    status: Status | None = Field(
        default=None,
        description="Decisions: the record status. Files: `input_missing` when gone, `inputs_changed` when "
        "a record that used it saw another size or mtime, else `current`.",
    )


class LineageEdge(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    from_: str = Field(
        alias="from", description="The node it comes from (an input, or the parent)."
    )
    to: str
    role: Literal["post", "prior", "data"] | None = None


class Lineage(BaseModel):
    nodes: list[LineageNode]
    edges: list[LineageEdge]
    truncated: bool
