"""Typed models of the job routes (they become the generated TypeScript contract).

`QueryConstraint` is one entry of the library's `query` `constraints` list (`integrate_query`), validated: unknown
fields are refused, ranges are bounded, `classes` xor a value comparison. The question echoed in a job status holds
the constraints only: never a path or a file name.
"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, model_validator

MAX_CONSTRAINTS = 3
MAX_CLASSES = 64
MAX_CLASS_ID = 1000
MAX_DEPTH = 100_000.0  # m
MAX_THICKNESS = 100_000.0  # m
MAX_VALUE = 1e12

ModelIndex = Annotated[StrictInt, Field(ge=1, le=99)]
ClassId = Annotated[StrictInt, Field(ge=0, le=MAX_CLASS_ID)]
Depth = Annotated[float, Field(ge=0.0, le=MAX_DEPTH, allow_inf_nan=False)]

JobState = Literal["queued", "running", "done", "failed", "cancelled"]
JobErrorCode = Literal["library_error", "timed_out", "out_of_memory", "cancelled"]
# the constant texts of the failure codes (the only error text a client ever sees)
ERROR_TEXT: dict[JobErrorCode, str] = {
    "library_error": "library error",
    "timed_out": "timed out",
    "out_of_memory": "out of memory",
    "cancelled": "cancelled",
}


class QueryConstraint(BaseModel):
    """One constraint of `integrate_query.query_probability`: the thickness (or value) of the prior model `im`."""

    model_config = ConfigDict(extra="forbid", strict=True)

    im: ModelIndex = Field(description="The prior model `/M{im}` (the library's 1-based index).")
    classes: Annotated[list[ClassId], Field(min_length=1, max_length=MAX_CLASSES)] | None = Field(
        default=None,
        description="Class ids of a discrete model (`classes`); instead of a value comparison.",
    )
    value_comparison: Literal["<", ">"] | None = Field(
        default=None,
        description="Continuous model: compare the model value with `value_threshold`.",
    )
    value_threshold: float | None = Field(
        default=None, ge=-MAX_VALUE, le=MAX_VALUE, allow_inf_nan=False
    )
    thickness_mode: Literal["cumulative", "first_occurrence"] = "cumulative"
    thickness_comparison: Literal[">", "<", ">=", "<="] = ">"
    thickness_threshold: float = Field(
        default=0.0, ge=0.0, le=MAX_THICKNESS, allow_inf_nan=False, description="[m]"
    )
    depth_min: Depth | None = Field(default=None, description="Top of the depth window [m].")
    depth_max: Depth | None = Field(default=None, description="Bottom of the depth window [m].")
    depth_min_im: ModelIndex | None = Field(
        default=None, description="Dynamic top: a scalar prior model whose value is the depth."
    )
    depth_max_im: ModelIndex | None = Field(
        default=None, description="Dynamic bottom: a scalar prior model whose value is the depth."
    )
    negate: StrictBool = False

    @model_validator(mode="after")
    def _consistent(self) -> "QueryConstraint":
        has_value = self.value_comparison is not None or self.value_threshold is not None
        if (self.classes is None) == (not has_value):
            raise ValueError("give either classes or a value comparison")
        if has_value and (self.value_comparison is None or self.value_threshold is None):
            raise ValueError("a value comparison needs value_comparison and value_threshold")
        if (
            self.depth_min is not None
            and self.depth_max is not None
            and self.depth_min > self.depth_max
        ):
            raise ValueError("depth_min is below depth_max")
        return self

    def library_dict(self) -> dict[str, object]:
        """The constraint as the library's dict: every field that is set (defaults made explicit)."""
        return self.model_dump(exclude_none=True)

    def needed_models(self) -> set[int]:
        return {m for m in (self.im, self.depth_min_im, self.depth_max_im) if m is not None}

    def describe(self) -> str:
        """A short text of the constraint for labels (the thickness part only applies to models with depth)."""
        if self.classes is not None:
            what = f"M{self.im} class {','.join(str(c) for c in self.classes)}"
        else:
            what = f"M{self.im} {self.value_comparison} {self.value_threshold:g}"
        low = _bound(self.depth_min, self.depth_min_im)
        high = _bound(self.depth_max, self.depth_max_im)
        window = f" in {low or '0'}-{high or 'bottom'} m" if low or high else ""
        mode = self.thickness_mode.replace("_", " ")
        text = f"{what}: {mode} thickness {self.thickness_comparison} {self.thickness_threshold:g} m{window}"
        return f"not ({text})" if self.negate else text


def _bound(depth: float | None, model: int | None) -> str | None:
    return f"{depth:g}" if depth is not None else (f"M{model}" if model is not None else None)


class QuerySpec(BaseModel):
    """A probability query: the posterior realizations that satisfy ALL constraints (AND)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    constraints: Annotated[list[QueryConstraint], Field(min_length=1, max_length=MAX_CONSTRAINTS)]

    def needed_models(self) -> set[int]:
        return set().union(*(c.needed_models() for c in self.constraints))

    def library_query(self) -> dict[str, object]:
        return {"constraints": [c.library_dict() for c in self.constraints]}

    def describe(self) -> str:
        return "P(" + " AND ".join(c.describe() for c in self.constraints) + ")"


class JobRequest(BaseModel):
    """Start a job on a POST file of the open project (`path` is project-relative)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["query"]
    path: str
    query: QuerySpec


class EstimateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    path: str
    query: QuerySpec


class JobEstimate(BaseModel):
    """What a query costs, from array shapes only (nothing is read): the UI confirms above 10 s (AGENT.md rule 9)."""

    n_soundings: int
    n_post: int
    n_layers: int = Field(description="Layers of the largest model the query loads.")
    prior_bytes: int = Field(description="Bytes of the PRIOR model arrays the library loads whole.")
    post_bytes: int = Field(description="Bytes of the posterior `i_use` the library loads whole.")
    seconds_min: float
    seconds_max: float
    max_bytes: int = Field(
        description="The server's limit for `prior_bytes + post_bytes` (409 above it)."
    )


class JobProgress(BaseModel):
    done: int
    total: int
    fraction: float


class QueryResult(BaseModel):
    """Summary of the probability P per sounding."""

    n: int
    mean: float
    n_above_half: int = Field(description="Soundings with P > 0.5.")
    min: float
    max: float


class JobStatus(BaseModel):
    id: str
    kind: Literal["query"]
    state: JobState
    error_code: JobErrorCode | None = None
    error: str | None = Field(
        default=None, description="Constant text: `library error`, `timed out`, ..."
    )
    progress: JobProgress
    started: datetime | None = Field(default=None, description="UTC.")
    finished: datetime | None = Field(default=None, description="UTC.")
    question: QuerySpec
    question_text: str
    library_call: str
    n_soundings: int
    result: QueryResult | None = None
