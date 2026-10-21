"""Typed models of the job and decision routes (they become the generated TypeScript contract).

`QueryConstraint` is one entry of the library's `query` `constraints` list (`integrate_query`), validated: unknown
fields are refused, ranges are bounded, `classes` xor a value comparison. `QueryMetric` is the same without the
comparison fields (the percentile `metric` of `query`). The question echoed in a job status holds the constraints
only: never a path or a file name. Job requests are one discriminated union on `kind` (`query`, `region`, `volume`).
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

JobId = Annotated[str, Field(pattern=r"^[0-9a-f]{16}$", description="A job id.")]
ModelIndex = Annotated[StrictInt, Field(ge=1, le=99)]
ClassId = Annotated[StrictInt, Field(ge=0, le=MAX_CLASS_ID)]
Depth = Annotated[float, Field(ge=0.0, le=MAX_DEPTH, allow_inf_nan=False)]

JobState = Literal["queued", "running", "done", "failed", "cancelled"]
JobKind = Literal["query", "region", "volume"]
JobErrorCode = Literal[
    "library_error", "timed_out", "out_of_memory", "cancelled", "seed_not_usable"
]
# the constant texts of the failure codes (the only error text a client ever sees)
ERROR_TEXT: dict[JobErrorCode, str] = {
    "library_error": "library error",
    "timed_out": "timed out",
    "out_of_memory": "out of memory",
    "cancelled": "cancelled",
    "seed_not_usable": "seed is not usable",
}
MAX_INDICES = 200_000
MAX_PERCENTILES = 7
MAX_NOTES = 2000
HISTOGRAM_BINS = 20


def _bound(depth: float | None, model: int | None) -> str | None:
    return f"{depth:g}" if depth is not None else (f"M{model}" if model is not None else None)


class _Selection(BaseModel):
    """What is measured in the prior model `im`: classes or a value comparison, in a depth window (shared fields)."""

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
    depth_min: Depth | None = Field(default=None, description="Top of the depth window [m].")
    depth_max: Depth | None = Field(default=None, description="Bottom of the depth window [m].")
    depth_min_im: ModelIndex | None = Field(
        default=None, description="Dynamic top: a scalar prior model whose value is the depth."
    )
    depth_max_im: ModelIndex | None = Field(
        default=None, description="Dynamic bottom: a scalar prior model whose value is the depth."
    )

    @model_validator(mode="after")
    def _consistent(self) -> "_Selection":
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
        """The fields as the library's dict: every field that is set (defaults made explicit)."""
        return self.model_dump(exclude_none=True)

    def needed_models(self) -> set[int]:
        return {m for m in (self.im, self.depth_min_im, self.depth_max_im) if m is not None}

    def _what(self) -> str:
        if self.classes is not None:
            return f"M{self.im} class {','.join(str(c) for c in self.classes)}"
        return f"M{self.im} {self.value_comparison} {self.value_threshold:g}"

    def _window(self) -> str:
        low = _bound(self.depth_min, self.depth_min_im)
        high = _bound(self.depth_max, self.depth_max_im)
        return f" in {low or '0'}-{high or 'bottom'} m" if low or high else ""


class QueryConstraint(_Selection):
    """One constraint of `integrate_query.query_probability`: the thickness (or value) of the prior model `im`."""

    thickness_comparison: Literal[">", "<", ">=", "<="] = ">"
    thickness_threshold: float = Field(
        default=0.0, ge=0.0, le=MAX_THICKNESS, allow_inf_nan=False, description="[m]"
    )
    negate: StrictBool = False

    def describe(self) -> str:
        """A short text of the constraint for labels (the thickness part only applies to models with depth)."""
        mode = self.thickness_mode.replace("_", " ")
        text = (
            f"{self._what()}: {mode} thickness {self.thickness_comparison} "
            f"{self.thickness_threshold:g} m{self._window()}"
        )
        return f"not ({text})" if self.negate else text


class QueryMetric(_Selection):
    """The `metric` of the library's percentile `query`: a constraint without the comparison fields."""

    def describe(self) -> str:
        return f"{self._what()}: {self.thickness_mode.replace('_', ' ')} thickness{self._window()}"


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


class QueryJobRequest(BaseModel):
    """Start a probability query on a POST file of the open project (`path` is project-relative)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["query"]
    path: str
    query: QuerySpec


class RegionParams(BaseModel):
    """`find_coherent_area` knobs: grow from a seed while the best neighbour has P >= p_min."""

    model_config = ConfigDict(extra="forbid", strict=True)

    p_min: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    seed_index: Annotated[StrictInt, Field(ge=0, le=2_000_000_000)] | None = Field(
        default=None, description="Seed sounding (file index); default: the sounding of maximum P."
    )
    max_area_m2: float | None = Field(default=None, gt=0.0, le=1e15, allow_inf_nan=False)


class RegionJobRequest(RegionParams):
    """Grow a coherent high-probability area on the probability of a FINISHED query job (`parent`)."""

    kind: Literal["region"]
    parent: JobId


class VolumeRegion(BaseModel):
    """The region a volume is summed over: a finished region job, or a set of file sounding indices (lasso)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    from_region_job: JobId | None = None
    indices: (
        Annotated[
            list[Annotated[StrictInt, Field(ge=0, le=2_000_000_000)]],
            Field(min_length=1, max_length=MAX_INDICES),
        ]
        | None
    ) = Field(
        default=None, description="File sounding indices (not map points); deduplicated and sorted."
    )

    @model_validator(mode="after")
    def _one(self) -> "VolumeRegion":
        if (self.from_region_job is None) == (self.indices is None):
            raise ValueError("give either from_region_job or indices")
        return self


class VolumeJobRequest(BaseModel):
    """Percentiles of a metric (`query` with `metric`) summed over a region with the cell areas (`region_volumes`)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["volume"]
    parent: JobId = Field(description="A finished query or region job: it names the POST file.")
    metric: QueryMetric
    percentiles: Annotated[
        list[Annotated[float, Field(ge=0.0, le=100.0, allow_inf_nan=False)]],
        Field(min_length=1, max_length=MAX_PERCENTILES),
    ] = [5.0, 50.0, 95.0]
    region: VolumeRegion

    @model_validator(mode="after")
    def _ascending(self) -> "VolumeJobRequest":
        if any(a >= b for a, b in zip(self.percentiles, self.percentiles[1:], strict=False)):
            raise ValueError("percentiles must be strictly ascending")
        return self


JobRequest = Annotated[
    QueryJobRequest | RegionJobRequest | VolumeJobRequest, Field(discriminator="kind")
]


class JobEstimate(BaseModel):
    """What a job costs, from array shapes only (nothing is read): the UI confirms above 10 s (AGENT.md rule 9)."""

    n_soundings: int
    n_post: int
    n_layers: int = Field(description="Layers of the largest model the job loads (0: none).")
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
    indeterminate: bool = Field(
        default=False, description="A job without steps (region): total 1, done 0 until it ends."
    )


class QueryResult(BaseModel):
    """Summary of the probability P per sounding."""

    n: int
    mean: float
    n_above_half: int = Field(description="Soundings with P > 0.5.")
    min: float
    max: float
    histogram: list[int] = Field(description=f"{HISTOGRAM_BINS} equal bins of P over [0, 1].")


class RegionResult(BaseModel):
    """The grown region. The mask (`GET /api/jobs/{id}/region`) is in FILE sounding indices."""

    n: int = Field(description="Soundings in the region (the seed is always one).")
    area_m2: float = Field(description="Sum of the Voronoi cell areas of the region.")
    seed: int
    x_center: float
    y_center: float
    p_min: float
    max_area_m2: float | None
    n_edge_dropped: int = Field(description="Soundings the library's edge filter made unusable.")
    n_vertices: int = Field(description="Vertices of the polygon (`GET /api/jobs/{id}/polygon`).")
    simplify_tolerance_m: float = Field(description="0: the library's polygon unchanged.")
    n_soundings: int


class RegionPolygon(BaseModel):
    """The outline of a region: absolute UTM coordinates, closed rings, exterior first, then the holes."""

    rings: list[list[list[float]]]
    n_vertices: int
    simplify_tolerance_m: float = Field(
        description="Douglas-Peucker tolerance [m] used to stay within 5000 vertices (0: none)."
    )


class VolumeResult(BaseModel):
    percentiles: list[float]
    volumes_m3: list[float] = Field(description="`region_volumes`: sum of percentile x cell area.")
    n_in_region: int
    area_m2: float
    mean_thickness_m: list[float | None] = Field(
        description="DERIVED: volume / area per percentile (None when the area is 0)."
    )
    n_nan: int = Field(
        description="NaN percentile values inside the region (counted as 0 by the sum)."
    )
    region_source: Literal["region_job", "indices"]


class JobStatus(BaseModel):
    id: str
    kind: JobKind
    state: JobState
    error_code: JobErrorCode | None = None
    error: str | None = Field(
        default=None, description="Constant text: `library error`, `timed out`, ..."
    )
    progress: JobProgress
    started: datetime | None = Field(default=None, description="UTC.")
    finished: datetime | None = Field(default=None, description="UTC.")
    parent: str | None = Field(
        default=None, description="The job a region or volume job builds on."
    )
    question: QuerySpec | None = Field(default=None, description="Query jobs: the constraints.")
    question_text: str
    metric: QueryMetric | None = None
    percentiles: list[float] | None = None
    region_params: RegionParams | None = None
    region_job: str | None = Field(default=None, description="Volume jobs over a region job.")
    n_region_indices: int | None = Field(default=None, description="Volume jobs over a lasso.")
    library_calls: list[str]
    n_soundings: int
    result: QueryResult | None = None
    region_result: RegionResult | None = None
    volume_result: VolumeResult | None = None


class MaskMeta(BaseModel):
    """`X-Array-Meta` of the region mask: one uint8 per sounding of the FILE (never decimated)."""

    dtype: Literal["uint8"] = "uint8"
    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 1
    shape: list[int]
    columns: list[str] = ["in_region"]
    stride: int = Field(
        default=1, description="Always 1: index i of the mask is sounding i of the file."
    )
    n_total: int
    n_true: int
    index_space: Literal["file"] = "file"
    label: str


class RecordRequest(BaseModel):
    """Assemble the decision record from finished jobs (ids of the same POST)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    query_job: JobId
    region_job: JobId | None = None
    volume_job: JobId | None = None
    notes: Annotated[str, Field(max_length=MAX_NOTES)] = ""


class RecordRegion(BaseModel):
    kind: Literal["coherent_area", "lasso"]
    n: int
    area_m2: float
    p_min: float | None = None
    seed_index: int | None = None
    max_area_m2: float | None = None
    n_polygon_vertices: int | None = None


class RecordProvenance(BaseModel):
    """Versions and FILE BASE NAMES only (no folders)."""

    app_version: str
    library_version: str | None
    library_git_sha: str | None
    post_file: str
    prior_file: str | None
    data_file: str | None
    n_soundings: int
    n_post: int
    created: datetime = Field(description="UTC.")


class DecisionRecord(BaseModel):
    question: QuerySpec
    question_text: str
    probability: QueryResult
    region: RecordRegion | None
    volume: VolumeResult | None
    volume_metric: QueryMetric | None
    provenance: RecordProvenance
    library_calls: list[str] = Field(
        description="The exact library calls, with parameters, in order."
    )
    notes: str
    markdown: str = Field(description="A short readable report (tables, no HTML).")
