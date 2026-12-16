"""Typed models of the job and decision routes (they become the generated TypeScript contract).

`QueryConstraint` is one entry of the library's `query` `constraints` list (`integrate_query`), validated: unknown
fields are refused, ranges are bounded, `classes` xor a value comparison. `QueryMetric` is the same without the
comparison fields (the percentile `metric` of `query`). The question echoed in a job status holds the constraints
only: never a path or a file name. Job requests are one discriminated union on `kind` (`query`, `region`, `volume`,
`voronoi3d`, `voronoi3d_vtu`, `module`, `module_preview`, `text_query`, `llm_test`, `percentile`; `volume` is
`region_volumes`, `voronoi3d` the posterior statistic on 3D Voronoi columns, `voronoi3d_vtu` the library's `.vtu` grid
of a finished `voronoi3d` job, `module` a module run that writes a new file into the project (ADR-0014),
`module_preview` the same call at the preview size into a private temp file, `llm_test` the library's
`query_test_llm`, `percentile` the per-sounding percentiles of a metric, ADR-0018, `demo_download` the DAUGAARD demo
data through the library's `get_case_data`).
"""

from datetime import datetime
from itertools import pairwise
from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    StrictBool,
    StrictInt,
    field_validator,
    model_validator,
)

from integrate_ui.contract import absent_when_none, optional_in_contract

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
JobKind = Literal[
    "query",
    "region",
    "volume",
    "voronoi3d",
    "voronoi3d_vtu",
    "module",
    "module_preview",
    "text_query",
    "llm_test",
    "percentile",
    "demo_download",
]
JobErrorCode = Literal[
    "library_error", "timed_out", "out_of_memory", "cancelled", "seed_not_usable"
]
# the constant texts of the failure codes; a `library_error` raised by the library itself also carries
# `JobStatus.error_detail` (the exception's type and message, paths redacted, no traceback)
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
MAX_ERROR_DETAIL = 500  # characters of `JobStatus.error_detail`
MAX_UNCERTAINTY_NOTE = 200  # characters of `Voronoi3dResult.uncertainty_note`
# ADR-0015 "not inverted in this run": optional in the contract until the web reads it
_NOT_INVERTED = "n_not_inverted"


def _bound(depth: float | None, model: int | None) -> str | None:
    return f"{depth:g}" if depth is not None else (f"M{model}" if model is not None else None)


# The library's `integrate_query.THICKNESS_MODES` and `COMPARISONS`. `adapter/query_worker.py` refuses a value that the
# installed library does not know: older versions do not raise, they answer another question.
ThicknessMode = Literal["cumulative", "first_occurrence", "from_surface"]
Comparison = Literal[">", "<", ">=", "<="]


class _Selection(BaseModel):
    """What is measured in the prior model `im`: classes or a value comparison, in a depth window (shared fields)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    im: ModelIndex = Field(description="The prior model `/M{im}` (the library's 1-based index).")
    classes: Annotated[list[ClassId], Field(min_length=1, max_length=MAX_CLASSES)] | None = Field(
        default=None,
        description="Class ids of a discrete model (`classes`); instead of a value comparison.",
    )
    value_comparison: Comparison | None = Field(
        default=None,
        description="Continuous model: compare the model value with `value_threshold`.",
    )
    value_threshold: float | None = Field(
        default=None, ge=-MAX_VALUE, le=MAX_VALUE, allow_inf_nan=False
    )
    thickness_mode: ThicknessMode = Field(
        default="cumulative",
        description="The matching layers that count: all of them (`cumulative`), the first continuous body at any "
        "depth (`first_occurrence`), or the body that starts at the top of the depth window (`from_surface`; 0 m "
        "when the top layer does not match), for example the overburden.",
    )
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

    thickness_comparison: Comparison = ">"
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
    """The region a volume is summed over: a finished region job, a set of file sounding indices (lasso), or the
    whole survey (`whole`: every inverted sounding of the POST)."""

    model_config = ConfigDict(
        extra="forbid", strict=True, json_schema_extra=optional_in_contract("whole")
    )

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
    whole: StrictBool = Field(
        default=False,
        description="The whole survey: every sounding inverted in the run of the POST.",
    )

    @model_validator(mode="after")
    def _one(self) -> "VolumeRegion":
        given = (self.from_region_job is not None) + (self.indices is not None) + self.whole
        if given != 1:
            raise ValueError("give exactly one of from_region_job, indices or whole")
        return self


class VolumeJobRequest(BaseModel):
    """Percentiles of a metric (`query` with `metric`) summed over a region with the cell areas (`region_volumes`)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["volume"]
    parent: JobId | None = Field(
        default=None,
        description="A finished query or region job: it names the POST file. Or give `path` instead.",
    )
    path: str | None = Field(
        default=None,
        description="The POST file (project-relative), when no query or region job came first.",
    )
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
        if (self.parent is None) == (self.path is None):
            raise ValueError("give either parent or path")
        if self.parent is None and self.region.from_region_job is not None:
            raise ValueError("a region job needs its parent")
        return self


MAX_TEXT_QUERY = 2000
MAX_ASK_PERCENTILES = 9
MAX_SYSTEM_PROMPT = 100_000
MAX_ANSWER_JSON = 20_000
LLM_MODEL = r"^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,159}$"


class TextQueryJobRequest(BaseModel):
    """Translate a question in words into a query with an LLM: the library's `query_from_text` on the PRIOR of the
    POST file `path` (project-relative). Your text and the PRIOR's model description (model names, class names,
    depth ranges) go to the LLM provider of `model` (a LiteLLM model string). `api_key` is used for this one call
    only: it is never written to disk, never returned, and never logged; without it the provider's key from the
    server's environment is used."""

    model_config = ConfigDict(
        extra="forbid", strict=True, json_schema_extra=optional_in_contract("include_system_prompt")
    )

    kind: Literal["text_query"]
    path: str
    text: Annotated[str, Field(min_length=1, max_length=MAX_TEXT_QUERY)]
    model: Annotated[str, Field(pattern=LLM_MODEL)] = Field(
        description="A LiteLLM model string, e.g. `anthropic/claude-opus-5-5` or `ollama/qwen3.6:latest`."
    )
    api_key: SecretStr | None = Field(
        default=None,
        max_length=500,
        description="The provider's key for this call only (write-only; never stored or returned).",
    )
    include_system_prompt: StrictBool = Field(
        default=False,
        description="Debugging: also return the system prompt the library sent (`TextQueryResult.system_prompt`).",
    )

    def describe(self) -> str:
        text = " ".join(self.text.split())
        return f"question in words: {text[:80]}{'...' if len(text) > 80 else ''}"


class TextQueryResult(BaseModel):
    """What the LLM made of the text, checked against the query schema of the app: `query` (a probability
    question, or None when the LLM answered with a percentile one) and `metric` (the thickness the volume sums:
    the percentile `metric`, or the first constraint of a probability question without its comparison).
    `percentiles`: those of a percentile answer (None for a probability answer)."""

    model_config = ConfigDict(
        json_schema_extra=optional_in_contract("system_prompt", "percentiles", "query_json")
    )

    query_type: Literal["probability", "percentile"]
    interpretation: str = Field(
        description="The LLM's own words for what it understood (plain text)."
    )
    query: QuerySpec | None
    metric: QueryMetric | None
    query_json: str = Field(
        description='The query exactly as it goes to `ig.query` (a probability: `{"constraints": [...]}`; a '
        'percentile: `{"metric": {...}, "percentiles": [...]}`), every field explicit, in the format of '
        "`ig.save_query` (`json.dumps(query, indent=2)`). Submitted as is (as `query` of a `query` job, or "
        "spread into a `percentile` job), it runs the same question."
    )
    percentiles: list[float] | None = Field(
        default=None,
        description="A percentile answer: the percentiles the LLM asked for (checked as a `percentile` job's: "
        f"0-100, 1-{MAX_ASK_PERCENTILES}, strictly ascending); None for a probability answer.",
    )
    model: str
    system_prompt: str | None = Field(
        default=None,
        description="Only when the request set `include_system_prompt`: the system prompt the library sent to the "
        f"LLM (its query schema and the PRIOR's model description; absolute paths replaced by `<path>`, at most "
        f"{MAX_SYSTEM_PROMPT} characters). Null otherwise.",
    )


class TextQueryFailure(BaseModel):
    """Why a `text_query` job failed (design ask.md §7), next to its `error_detail`."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("reason", "answer_json"))

    kind: Literal["unsupported", "invalid_answer", "provider", "litellm_missing"] = Field(
        description="`unsupported`: the LLM said the question cannot be expressed with the query schema "
        "(`reason`: its words); `invalid_answer`: its answer was no query the app can run (empty, not JSON after "
        "the library's retry, or JSON that fails the app's check: then `answer_json`); `provider`: the call to the "
        "provider failed (authentication, network, timeout, unknown model; `reason`: the library's message); "
        "`litellm_missing`: LiteLLM is not installed on the server."
    )
    reason: str | None = Field(
        default=None,
        description="One line, the key replaced by `<key>`, absolute paths by `<path>`, at most "
        f"{MAX_ERROR_DETAIL} characters. Null when there is none.",
    )
    answer_json: str | None = Field(
        default=None,
        description="`invalid_answer` only, when the LLM's answer parsed as a JSON object: it, as `ig.save_query` "
        f"writes it (indent 2), at most {MAX_ANSWER_JSON} characters, so it can be fixed by hand. Null otherwise.",
    )


class LlmTestJobRequest(BaseModel):
    """Test a LiteLLM model and key with the library's `query_test_llm`: one tiny request to the provider of
    `model` (no project file is read or sent). `api_key` is used for this one call only, exactly as for
    `text_query`: never written to disk, never returned, never logged, and replaced by `<key>` in any error text;
    without it the provider's key from the server's environment is used."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["llm_test"]
    model: Annotated[str, Field(pattern=LLM_MODEL)] = Field(
        description="A LiteLLM model string, e.g. `anthropic/claude-opus-5-5` or `ollama/qwen3.6:latest`."
    )
    api_key: SecretStr | None = Field(
        default=None,
        max_length=500,
        description="The provider's key for this call only (write-only; never stored or returned).",
    )

    def describe(self) -> str:
        return f"LLM connection test: {self.model}"


class LlmTestResult(BaseModel):
    """The answer of `query_test_llm`: `ok` when the model answered with valid JSON."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("error"))

    ok: bool
    model: str = Field(description="The model tested (the request's).")
    error: str | None = Field(
        default=None,
        description="When not `ok`: the library's error text (the provider's message), or `LiteLLM is not "
        "installed on the server (pip install litellm)`; one line, the key replaced by `<key>`, absolute paths by `<path>`, at most "
        f"{MAX_ERROR_DETAIL} characters. Null when `ok`.",
    )


Percentile = Annotated[float, Field(ge=0.0, le=100.0, allow_inf_nan=False)]


class PercentileJobRequest(BaseModel):
    """Per-sounding percentiles of a metric over the posterior realizations of the POST file `path`
    (project-relative): the library's percentile `query` (`query_percentile`). The values are served one
    percentile at a time by `GET /api/jobs/{id}/map?percentile=<value>`."""

    model_config = ConfigDict(
        extra="forbid", strict=True, json_schema_extra=optional_in_contract("percentiles")
    )

    kind: Literal["percentile"]
    path: str
    metric: QueryMetric
    percentiles: Annotated[
        list[Percentile], Field(min_length=1, max_length=MAX_ASK_PERCENTILES)
    ] = Field(
        default=[5.0, 50.0, 95.0],
        description=f"1-{MAX_ASK_PERCENTILES} percentiles in 0-100, strictly ascending.",
    )

    @field_validator("percentiles")
    @classmethod
    def _ascending(cls, value: list[float]) -> list[float]:
        if any(a >= b for a, b in pairwise(value)):
            raise ValueError("percentiles must be strictly ascending")
        return value

    def describe(self) -> str:
        shown = ", ".join(f"P{p:g}" for p in self.percentiles)
        return f"{shown} of {self.metric.describe()}"


STAT_NAME = r"^[A-Za-z][A-Za-z0-9_]{0,31}$"
# the posterior statistics a 3D view can take its per-cell uncertainty from (`Voronoi3dParams.uncertainty_stat`),
# or `auto`: the server picks one after the first library call (`library_calls.resolve_uncertainty_stat`)
# (in this order: `typing` caches a Literal by its set of values, so another order here would reorder the enum of
# `post_region.ExploreRegionMeta.unc_source` in the contract)
UncertaintyStat = Literal["LogStd", "Std", "Entropy"]
UncertaintyRequest = Literal["auto", "Entropy", "LogStd", "Std"]
MAX_STRIDE = 1_000_000
MAX_IZ_STEP = 1000
MAX_R_MAX = 100_000.0  # m


class Voronoi3dParams(BaseModel):
    """The knobs of `post_to_voronoi_columns` (no file): which statistic, which soundings, which layers, cell size,
    and optionally a second statistic of the same model for the per-cell uncertainty (`uncertainty_stat`)."""

    model_config = ConfigDict(
        extra="forbid",
        strict=True,
        json_schema_extra=optional_in_contract("uncertainty_stat", "class_id"),
    )

    model: ModelIndex = Field(description="The model `/M{model}` (the library's `im`, 1-based).")
    stat: Annotated[str, Field(pattern=STAT_NAME)] = Field(
        description="A statistic of the model as stored in the POST file (`key`): `Median`, `Mean`, `Std`, "
        "`Mode`, `Entropy`, ... or `P`, the probability of one class of a discrete model (then `class_id` is "
        "required; for no other statistic is it allowed)."
    )
    class_id: ClassId | None = Field(
        default=None,
        description="With `stat` `P` only: the class (a value of the PRIOR's `class_id`, never an index) whose "
        "probability `/M{model}/P[:, index, iz]` is shown. The library's `post_to_voronoi_columns` has no class "
        "option: it gives the cells (with `Mode`, or `Entropy` without it), the app reads the probabilities. "
        "`stat` `P` without it, or it with another statistic, is the constant 422; an id the model does not have "
        "is refused (409).",
    )
    stride: Annotated[StrictInt, Field(ge=1, le=MAX_STRIDE)] = Field(
        default=1,
        description="Every `stride`-th sounding of the file: `ii = np.arange(N)[::stride]`.",
    )
    iz_step: Annotated[StrictInt, Field(ge=1, le=MAX_IZ_STEP)] = Field(
        default=1, description="Every `iz_step`-th layer of the PRIOR depth grid (`iz_step`)."
    )
    z_max: float | None = Field(
        default=None,
        ge=0.0,
        le=MAX_DEPTH,
        allow_inf_nan=False,
        description="Maximum depth [m] (`z_max`); default: the full depth of the PRIOR.",
    )
    r_max: float = Field(
        default=20.0,
        gt=0.0,
        le=MAX_R_MAX,
        allow_inf_nan=False,
        description="Maximum half-width [m] of a Voronoi cell (`r_max`); default 20 (the library default is 150).",
    )
    uncertainty_stat: UncertaintyRequest | None = Field(
        default=None,
        description="Also send this statistic of the same model `/M{model}/{uncertainty_stat}` per cell (the "
        "block `uncertainty` of `GET /api/jobs/{id}/voronoi3d`, e.g. for a transparency): a second "
        "`post_to_voronoi_columns` on the columns of the first. A named statistic is read as given; any of the "
        "three is allowed for any model, and when the POST file does not hold it there is no second call and no "
        "block (not an error: the estimate and the start answer as without the field). `auto`: chosen after the "
        "first call from its `is_discrete` and `log` (discrete and `Entropy` in the file: `Entropy`; else `log` "
        "and `LogStd` in the file: `LogStd`; else `Std` when in the file; else none: no block and no uncertainty "
        "fields, not an error); the meta's `uncertainty_stat` names the statistic used. The second call never "
        "fails the job: when the library refuses it (e.g. the statistic is NaN for every selected sounding) the "
        "result is that of the first call alone, without the block, and `Voronoi3dResult.uncertainty_note` has "
        "the library's message. Default none: the result is the same as without the field.",
    )

    @model_validator(mode="after")
    def _class_with_p(self) -> "Voronoi3dParams":
        if (self.stat == "P") != (self.class_id is not None):
            raise ValueError("`stat` P needs `class_id`, and only P takes one")
        return self

    def describe(self) -> str:
        every = "every sounding" if self.stride == 1 else f"every {self.stride}th sounding"
        stat = self.stat if self.class_id is None else f"P(class {self.class_id})"
        text = f"3D M{self.model} {stat}, {every}"
        named = self.uncertainty_stat not in (None, "auto")  # `auto` is not a choice of the user's
        return f"{text}, uncertainty {self.uncertainty_stat}" if named else text


class ViewSlice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    on: bool
    pos: float = Field(allow_inf_nan=False)


class ViewSlices(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: ViewSlice
    y: ViewSlice
    z: ViewSlice


Vec3 = Annotated[
    list[Annotated[float, Field(allow_inf_nan=False)]], Field(min_length=3, max_length=3)
]


class Voronoi3dViewState(BaseModel):
    """The view of the 3D tab ("Copy view state"), named like the kwargs of the library's `plot_voronoi_3d` and
    `plot_voronoi_slices` (ADR-0012: one view state for the web tab and the native viewer). `grid` repeats the
    build (`post_to_voronoi_grid` kwargs) for the record; the native viewer draws the columns of the job it is
    opened from. `uncertainty_opacity` is an app display option the native viewer does not draw."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["integrate_ui.voronoi3d_view"]
    version: Literal[1]
    file: str = Field(max_length=4096)
    grid: dict[str, Any]
    threshold: Annotated[
        list[Annotated[float, Field(allow_inf_nan=False)]], Field(min_length=2, max_length=2)
    ]
    opacity_out: float = Field(ge=0.0, le=1.0)
    z_scale: float = Field(ge=1.0, le=50.0)
    show_volume: bool
    slices: ViewSlices
    camera_position: Annotated[list[Vec3], Field(min_length=3, max_length=3)] | None = None
    uncertainty_opacity: dict[str, Any] | None = None


class NativeViewOpened(BaseModel):
    """The native viewer window was started (it runs on its own; closing it ends it)."""

    opened: Literal[True] = True


class Voronoi3dJobRequest(Voronoi3dParams):
    """Compute the 3D Voronoi columns of a statistic of a POST file of the open project (`path` is
    project-relative); the result is served by `GET /api/jobs/{id}/voronoi3d`; a `voronoi3d_vtu` job on it
    writes the `.vtu`."""

    kind: Literal["voronoi3d"]
    path: str


class Voronoi3dVtuJobRequest(BaseModel):
    """Write the library's 3D grid (`voronoi_columns_to_grid`) of the FINISHED voronoi3d job `parent` as a `.vtu`
    file, in a worker; download it with `GET /api/jobs/{id}/vtu` once the job is done."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["voronoi3d_vtu"]
    parent: JobId = Field(description="A finished voronoi3d job: its columns are exported.")


ModuleId = Annotated[
    str, Field(pattern=r"^[a-z][a-z0-9_]{0,63}$", description="A module id (`GET /api/modules`).")
]
ModuleParams = Annotated[
    dict[str, Any],
    Field(
        max_length=64,
        description="The form's values by field name (`params_schema`); fields left out take the spec "
        "default. Unknown keys are refused.",
    ),
]


class ModulePreviewJobRequest(BaseModel):
    """Run the module's library call at the preview size (`x-preview.params`, N = 1000) into a private temp file
    (never the project), then serve the library figure of it (`GET /api/jobs/{id}/preview-figure`). The same
    module, values and seed as a kept, done preview give that job back (a cache)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["module_preview"]
    module: ModuleId
    params: ModuleParams = {}
    focus: Annotated[StrictInt, Field(ge=0, le=100_000_000)] | None = Field(
        default=None,
        description="`integrate_rejection` only: the focused file sounding; it replaces the nearest of the 5 preview "
        "soundings when it is in the chosen subset (design §5).",
    )


class ModuleJobRequest(BaseModel):
    """Run a module and add its file to the project root (ADR-0014): staged, never overwriting (`_2`, `_3`, ...
    when the name is taken), with the provenance attribute `integrate_ui_provenance`."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["module"]
    module: ModuleId
    params: ModuleParams = {}
    output: Annotated[str, Field(max_length=255)] | None = Field(
        default=None,
        description="The new file's name (`.h5` added when missing); default `PRIOR_<generator>_N<N>.h5` (prior) or "
        "`POST_<prior>_Nu<N_use>_aT<autoT>[_sub<n>].h5` (`integrate_rejection`).",
    )
    preview: JobId | None = Field(
        default=None,
        description="Estimate only: a done `module_preview` job of the same module and values (N, seed and output "
        "aside); its file size per realization is extrapolated (`ModuleEstimate.basis` `preview`).",
    )


DemoCaseName = Literal["DAUGAARD"]
DemoRole = Literal["DATA", "PRIOR", "POST"]


class DemoDownloadJobRequest(BaseModel):
    """Download a demo data set (DATA, PRIOR with forward data, POSTERIOR) with the library's `get_case_data`, one
    call per file. With a project open `folder` is project-relative (the UI's default `DAUGAARD`; `""` is the root;
    no symlink on the path, no `.integrate-ui*` segment); without one it must be absolute, and that is accepted only
    on a loopback bind (like `GET /api/fs/dirs`). Files already in the folder with the expected size are skipped."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["demo_download"]
    case: DemoCaseName = Field(description="The case (`GET /api/demo`).")
    folder: Annotated[str, Field(max_length=4096)] = Field(
        description="Project-relative with a project open; absolute without one (loopback only)."
    )

    def describe(self) -> str:
        return f"Download the {self.case} demo data"


JobRequest = Annotated[
    QueryJobRequest
    | RegionJobRequest
    | VolumeJobRequest
    | Voronoi3dJobRequest
    | Voronoi3dVtuJobRequest
    | ModuleJobRequest
    | ModulePreviewJobRequest
    | TextQueryJobRequest
    | LlmTestJobRequest
    | PercentileJobRequest
    | DemoDownloadJobRequest,
    Field(discriminator="kind"),
]


class Voronoi3dEstimate(BaseModel):
    """The size of a `voronoi3d` job, from shapes only (the PRIOR depth grid is read, no statistic values)."""

    n_columns: int = Field(
        description="About ceil(N / stride): columns that are all NaN are dropped."
    )
    n_layers: int = Field(description="Layers after `z_max` and `iz_step`.")
    layer_cells: int = Field(description="n_columns x n_layers.")
    transfer_bytes: int = Field(
        description="About the size of the binary result (float32, ~7 vertices per cell; with `uncertainty_stat` "
        "4 more bytes per layer cell)."
    )
    suggested_stride: int = Field(
        description="The smallest stride with layer_cells <= default_layer_cells (same layers)."
    )
    default_layer_cells: int = Field(
        description="The default budget of layer cells (the 3D design target, about 100,000); suggested_stride keeps within it. The hard cap max_layer_cells is larger."
    )
    max_layer_cells: int = Field(
        description="The server's hard cap: above it starting the job is refused (409 "
        "`too many cells for the 3D view`)."
    )
    over_cap: bool = Field(description="layer_cells > max_layer_cells.")


class VtuEstimate(BaseModel):
    """The size of a `voronoi3d_vtu` job, from the parent's result (nothing is read)."""

    n_wedges: int = Field(
        description="VTK wedges of the grid (`Voronoi3dResult.n_wedges` of the parent)."
    )
    file_bytes: int = Field(
        description="About the size of the `.vtu` file (the library's compressed XML)."
    )
    memory_bytes: int = Field(description="About the peak memory of the worker (build plus save).")
    max_wedges: int = Field(
        description="The server's cap, from the memory per wedge and this machine's memory: above it "
        "starting the export is refused (409 `too many cells for a .vtu export`)."
    )
    over_cap: bool = Field(description="n_wedges > max_wedges.")


class ModuleEstimate(BaseModel):
    """The cost of a module run (`kind: module`; also answered for `module_preview`): a range, not a promise."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("unit"))

    n: int = Field(
        description="Realizations (`N`, prior) or soundings inverted (`integrate_rejection`)."
    )
    unit: Literal["realizations", "soundings"] = Field(
        default="realizations", description="What `n` counts."
    )
    backend: Literal["jax", "numpy"] | None = Field(
        default=None, description="`integrate_rejection`: the backend of the run."
    )
    device: str | None = Field(
        default=None,
        description="`integrate_rejection` with jax: the device measured by the preview (`cpu`, `gpu`); None: not "
        "known yet (the estimate assumes cpu).",
    )
    ncpu: int | None = Field(
        default=None, description="`integrate_rejection`, parallel numpy: the cores (`Ncpu`)."
    )
    repeatable: bool | None = Field(
        default=None,
        description="`integrate_rejection`: the same seed gives the same result (numpy one core, numpy parallel "
        "with fork and the same Ncpu, jax).",
    )
    seconds_min: float
    seconds_max: float
    file_bytes: int = Field(description="About the size of the new file.")
    memory_bytes: int = Field(description="About the peak memory of the worker.")
    free_disk_bytes: int | None = Field(
        default=None, description="Free space of the project's file system (None: no project open)."
    )
    available_memory_bytes: int | None = Field(
        default=None, description="Memory available on this computer (None: not known here)."
    )
    refused: Literal["disk", "memory"] | None = Field(
        default=None,
        description="`disk`: the file needs more than the free space; `memory`: the run more than the available "
        "memory. Starting it answers the constant 409 then.",
    )
    confirm: bool = Field(description="Above 10 s or 1 GB the UI asks before it runs.")
    basis: Literal["model", "preview"] = Field(
        description="`model`: the per-realization costs measured for the parity inventory (time and memory always "
        "come from them); `preview`: the file size is extrapolated from the `preview` job named in the request "
        "(`integrate_rejection`: also the load time and the per-sounding rate)."
    )
    preview_n: int | None = Field(
        default=None, description="Realizations (prior) or soundings (inversion) of that preview."
    )


class DemoFileInfo(BaseModel):
    role: DemoRole
    name: str = Field(description="The file name (as on the server and in the folder).")
    bytes: int


class DemoFileEstimate(DemoFileInfo):
    present: bool = Field(
        description="Already in the folder with the expected size: it is skipped (not downloaded)."
    )


class DemoDownloadEstimate(BaseModel):
    """What a `demo_download` needs: bytes still to download, the free disk where they go, and the memory note."""

    case: DemoCaseName
    files: list[DemoFileEstimate]
    total_bytes: int = Field(description="All files of the case.")
    download_bytes: int = Field(description="The files not yet in the folder (0: nothing to do).")
    needed_disk_bytes: int = Field(description="download_bytes plus 10 %.")
    free_disk_bytes: int | None = Field(
        description="Free space at the folder (its nearest existing parent); None: not known."
    )
    largest_file_bytes: int = Field(
        description="The largest file still to download: the library holds a whole file in memory while it "
        "downloads it."
    )
    memory_bytes: int = Field(
        description="About the peak memory of the worker: twice largest_file_bytes (the body is joined from "
        "its chunks)."
    )
    available_memory_bytes: int | None = Field(
        description="Memory available on this computer (None: not known here)."
    )
    refused: Literal["disk"] | None = Field(
        description="`disk`: free_disk_bytes < needed_disk_bytes. Starting it answers the constant 409 "
        "`not enough free disk space` then."
    )
    note: str = Field(description="One sentence for the dialog (disk and memory, in GB/MB).")
    source: str = Field(description="Where the files come from: `ERDA (anon.erda.au.dk)`.")


class JobEstimate(BaseModel):
    """What a job costs, from array shapes only (nothing is read): the UI confirms above 10 s (AGENT.md rule 9)."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract(_NOT_INVERTED))

    n_soundings: int = Field(
        description="Soundings the job gives a result for: those inverted in the run of the POST (the file's "
        "soundings minus `n_not_inverted`; 0 for `module` jobs). The seconds of `query`, `region` and `volume` "
        "jobs still cover every sounding of the file: the library's `query` evaluates all `/i_use` rows and "
        "`find_coherent_area` builds its Voronoi scaffold over all of them."
    )
    n_post: int = Field(description="Realizations per sounding (`/i_use` columns).")
    n_layers: int = Field(description="Layers of the largest model the job loads (0: none).")
    prior_bytes: int = Field(description="Bytes of the PRIOR model arrays the library loads whole.")
    post_bytes: int = Field(description="Bytes of the posterior `i_use` the library loads whole.")
    seconds_min: float
    seconds_max: float
    max_bytes: int = Field(
        description="The server's limit for `prior_bytes + post_bytes` (409 above it)."
    )
    voronoi3d: Voronoi3dEstimate | None = Field(
        default=None, description="`voronoi3d` jobs: columns, layers, cells and a suggested stride."
    )
    vtu: VtuEstimate | None = Field(
        default=None, description="`voronoi3d_vtu` jobs: wedges, file and memory bytes, the cap."
    )
    module: ModuleEstimate | None = Field(
        default=None,
        description="`module` and `module_preview` jobs (their posterior fields above are 0): time, file size, "
        "memory, free disk and memory, refusal and the confirm flag.",
    )
    demo_download: DemoDownloadEstimate | None = Field(
        default=None,
        description="`demo_download` jobs (their posterior fields above are 0; the seconds assume 50 to 2 MB/s).",
    )
    n_not_inverted: int = Field(
        default=0,
        description="Soundings of the POST not inverted in its run (ADR-0015): the job leaves them out; the "
        "file has `n_soundings + n_not_inverted` soundings.",
    )


class JobProgress(BaseModel):
    model_config = ConfigDict(json_schema_extra=optional_in_contract("label"))

    done: int
    total: int
    fraction: float
    indeterminate: bool = Field(
        default=False,
        description="A job without steps (region, voronoi3d, voronoi3d_vtu): total 1, done 0 until it ends.",
    )
    unit: Literal["realizations", "percent", "soundings"] | None = Field(
        default=None,
        description="Module jobs: the unit of the library's last progress report (`total` is N or 100; the scale "
        "can change during a run; `integrate_rejection`: soundings).",
    )
    phase: (
        Literal["generating", "initializing", "sampling", "saving", "post_processing", "completed"]
        | None
    ) = Field(
        default=None,
        description="Module jobs: the phase of the library's last progress report (`integrate_rejection`: "
        "`initializing` (loading the prior data), `sampling`, `saving`, `post_processing` (posterior statistics), "
        "`completed`; the ones without steps set `indeterminate`).",
    )
    label: str | None = Field(
        default=None,
        description="`demo_download` jobs: what happens now, e.g. `Downloading DAUGAARD_AVG.h5 (7.9 MB), file 1 of "
        "3` (`done`/`total` count files; within a file the progress is not known).",
    )


class PriorModelFact(BaseModel):
    """One model `/M{index}` of a written PRIOR file: names and shapes only."""

    key: str = Field(description="`M1`, `M2`, ...")
    index: int = Field(description="The library's `im` (1-based).")
    name: str | None = Field(description="The dataset's `name` attribute (`Resistivity`, ...).")
    values: int = Field(description="Values per realization (`shape[1]`).")
    x_min: float | None = Field(description="Smallest value of the `x` attribute (depth for /M1).")
    x_max: float | None = Field(description="Largest value of the `x` attribute.")
    width_varies: bool = Field(
        description="The width depends on the largest draw (sparse model of `lay_dist='chi2'` or sharp)."
    )


class ModuleJobInfo(BaseModel):
    """What a module job runs (the values at the start; no path)."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("unit", "notes"))

    module: str
    params: dict[str, Any] = Field(
        description="The library arguments sent (output name aside; `ip_range` as a list of indices)."
    )
    seed: int = Field(description="Applied with `np.random.seed(seed)` right before the call.")
    n: int = Field(
        description="Realizations of this job (the preview's N for a preview); `integrate_rejection`: soundings "
        "inverted."
    )
    unit: Literal["realizations", "soundings"] = "realizations"
    n_total: int | None = Field(
        default=None, description="`integrate_rejection`: soundings of the DATA file (`Ndp`)."
    )
    soundings: list[int] | None = Field(
        default=None, description="`integrate_rejection` previews: the preview's file soundings."
    )
    backend: Literal["jax", "numpy"] | None = Field(
        default=None, description="`integrate_rejection`: the backend passed (`backend=`)."
    )
    parallel: bool | None = Field(
        default=None, description="`integrate_rejection`, numpy: `parallel` sent (None with jax)."
    )
    ncpu: int | None = Field(default=None, description="`Ncpu` sent (numpy parallel).")
    nchunks: int | None = Field(default=None, description="`Nchunks` sent (= Ncpu).")
    repeatable: bool | None = Field(
        default=None, description="`integrate_rejection`: whether the seed repeats this run."
    )
    notes: list[str] = Field(
        default=[],
        description="`integrate_rejection`: constant notes for the run bar (the correlation note of a parallel "
        "numpy run); also stored in the provenance.",
    )
    requested_output: str | None = Field(
        default=None, description="Runs: the file name asked for (with `.h5`)."
    )
    output: str | None = Field(
        default=None,
        description="Runs: the file name written in the project root once done (`_2`, ... when the asked name "
        "was taken by then).",
    )
    call_line: str = Field(
        description="The library call (`f_prior_h5=<temp>` / `f_post_h5=<temp>` for a preview, else the output "
        "name). A long `ip_range` is shortened (`np.r_[0:120, …] (5,120 soundings)`); `python` has all of it."
    )
    python: str | None = Field(
        default=None,
        description="Runs: the Copy as Python text, identical to the `call` of the file's provenance.",
    )


class PreviewSounding(BaseModel):
    """One sounding of an `integrate_rejection` preview, as the preview POST holds it (None: not finite)."""

    index: int = Field(description="File sounding index.")
    line: float | None = Field(description="`/LINE` of the sounding.")
    T: float | None = Field(
        description="Annealing temperature (several data types: the largest T)."
    )
    EV: float | None = Field(description="Log-evidence.")
    CHI2: float | None = Field(
        description="Reduced chi-squared of the posterior samples; about 1 for a good fit."
    )
    N_UNIQUE: float | None = Field(
        description="Distinct prior realizations among the `nr` samples."
    )


class ModulePreviewResult(BaseModel):
    """A done preview: its models (the figure: `GET /api/jobs/{id}/preview-figure?model=<index>`) and costs.

    `integrate_rejection`: `models` is empty, `soundings` holds the preview rows, the figures are
    `preview-figure?figure=data_fit&sounding=<i>` and `?figure=post_stats&sounding=<i>&model=<k>`."""

    model_config = ConfigDict(
        json_schema_extra=optional_in_contract("phase_seconds", "fallback_soundings")
    )

    n: int
    models: list[PriorModelFact]
    file_bytes: int
    library_seconds: float = Field(description="Time of the library call alone.")
    peak_memory_bytes: int | None = Field(description="Peak memory of the worker (None: unknown).")
    soundings: list[PreviewSounding] | None = Field(
        default=None, description="`integrate_rejection`: one row per preview sounding."
    )
    post_models: list[int] | None = Field(
        default=None,
        description="`integrate_rejection`: the models `/M{k}` of the PRIOR (the `model` of the post_stats figure).",
    )
    id_use: list[int] | None = Field(
        default=None,
        description="`integrate_rejection`: the data ids used (the `data_id` of the data_fit figure).",
    )
    phase_seconds: dict[str, float] = Field(
        default={},
        description="Seconds from the call start to the first progress report of each phase.",
    )
    backend: Literal["jax", "numpy"] | None = None
    device: str | None = Field(default=None, description="jax: the device (`cpu`, `gpu`).")
    fallback_soundings: int = Field(
        default=0,
        description="Soundings whose acceptance probabilities were all zero: the library used random prior samples "
        "(its warning).",
    )


class ModuleRunResult(BaseModel):
    """A done run: the new file in the project root."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("fallback_soundings"))

    path: str = Field(description="Project-relative name of the new file.")
    file_bytes: int
    seconds: float = Field(description="Wall time of the job.")
    renamed: bool = Field(description="The asked name was taken: `path` has `_2`, `_3`, ...")
    models: list[PriorModelFact] = Field(description="Prior runs: the models written (else empty).")
    n_soundings: int | None = Field(
        default=None,
        description="`integrate_rejection`: soundings of the POST (all of the DATA file).",
    )
    n_inverted: int | None = Field(
        default=None, description="`integrate_rejection`: soundings with a finite `/T`."
    )
    nr: int | None = Field(
        default=None, description="`integrate_rejection`: posterior samples per sounding."
    )
    fallback_soundings: int = Field(
        default=0,
        description="`integrate_rejection`: soundings that fell back to random prior samples (library warning).",
    )


class QueryResult(BaseModel):
    """Summary of the probability P per sounding. Soundings not inverted in the run of the POST have no P (NaN in
    the map and the saved array) and are left out of the summary: `mean`, `min`, `max`, `n_above_half` and
    `histogram` cover the `n - n_not_inverted` inverted soundings."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract(_NOT_INVERTED))

    n: int = Field(
        description="Soundings of the POST file: the length of P (`GET /api/jobs/{id}/map`, the saved array), "
        "including the `n_not_inverted` ones whose P is NaN."
    )
    mean: float
    n_above_half: int = Field(description="Inverted soundings with P > 0.5.")
    min: float
    max: float
    histogram: list[int] = Field(description=f"{HISTOGRAM_BINS} equal bins of P over [0, 1].")
    n_not_inverted: int = Field(
        default=0,
        description="Soundings not inverted in the run of this POST (ADR-0015, `integrate_ui_provenance` subset, "
        "else a non-finite `/T`): P is NaN for them (served as NaN by `GET /api/jobs/{id}/map`).",
    )


class PercentileStats(BaseModel):
    """One percentile's values over the inverted soundings (None: no finite value)."""

    percentile: float
    min: float | None
    max: float | None
    mean: float | None
    median: float | None = Field(
        description="The median over the soundings (the number `query_percentile_plot` puts in its titles)."
    )


class PercentileResult(BaseModel):
    """Summary of a `percentile` job. The values (`GET /api/jobs/{id}/map?percentile=<value>`, one map per
    percentile) are NaN for soundings not inverted in the run of the POST, which the summary leaves out."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("unit"))

    n: int = Field(
        description="Soundings of the POST file (the rows of the values), including the `n_not_inverted` ones."
    )
    percentiles: list[float]
    quantity: Literal["thickness", "value"] = Field(
        description="`thickness`: the metric is a thickness [m] of the layers that match (a model with depth); "
        "`value`: the model's own value per realization (a scalar model, one value per realization)."
    )
    unit: str | None = Field(
        default=None,
        description="`m` for a thickness; for a value the PRIOR model's `unit` attribute. Null when not known.",
    )
    label: str = Field(
        description="What the values are, for titles: e.g. `M2 class 2: cumulative thickness "
        "in 0-30 m`, or `M3 Depth to bedrock` for a value."
    )
    stats: list[PercentileStats] = Field(
        description="One entry per percentile, in the order of `percentiles`."
    )
    clim: list[float] = Field(
        description="`[min, max]` over every percentile's values (`query_percentile_plot`'s shared colour "
        "scale; widened by 1 when they are equal): the `clim` of every map of the job."
    )
    n_not_inverted: int = Field(
        default=0,
        description="Soundings not inverted in the run of this POST (ADR-0015): NaN in the values.",
    )


class RegionResult(BaseModel):
    """The grown region. The mask (`GET /api/jobs/{id}/region`) is in FILE sounding indices."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract(_NOT_INVERTED))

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
    n_not_inverted: int = Field(
        default=0,
        description="Soundings not inverted in the run of this POST (ADR-0015): never part of the region (NaN P; "
        "a seed there is refused).",
    )


class RegionPolygon(BaseModel):
    """The outline of a region: absolute UTM coordinates, closed rings, exterior first, then the holes."""

    rings: list[list[list[float]]]
    n_vertices: int
    simplify_tolerance_m: float = Field(
        description="Douglas-Peucker tolerance [m] used to stay within 5000 vertices (0: none)."
    )


class VolumeResult(BaseModel):
    model_config = ConfigDict(json_schema_extra=optional_in_contract(_NOT_INVERTED))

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
    region_source: Literal["region_job", "indices", "whole"]
    n_not_inverted: int = Field(
        default=0,
        description="Soundings of the requested region not inverted in the run of this POST (ADR-0015): left out "
        "of the sums, `n_in_region` and the area.",
    )


class Voronoi3dResult(BaseModel):
    """The size of the computed columns (the arrays: `GET /api/jobs/{id}/voronoi3d`)."""

    model_config = ConfigDict(
        json_schema_extra=optional_in_contract(_NOT_INVERTED, "uncertainty_note")
    )

    n_columns: int
    n_vertices: int
    n_layers: int
    layer_cells: int = Field(description="n_columns x n_layers (NaN cells included).")
    n_finite_cells: int = Field(description="Layer cells with a value (not NaN).")
    n_wedges: int = Field(
        description="VTK wedges of the .vtu export: sum over the columns of vertices x finite layers."
    )
    max_vtu_wedges: int = Field(
        description="Above it a `voronoi3d_vtu` job on this job is refused (409); see `VtuEstimate`."
    )
    value_range: list[float] = Field(description="[min, max] of the finite values.")
    body_bytes: int
    n_duplicate: int = Field(
        description="Selected soundings left out because an earlier one has the same X, Y (the library keeps "
        "the first per location; 0 with a library that does not report it)."
    )
    n_not_inverted: int = Field(
        default=0,
        description="Selected soundings (every `stride`-th) left out because the run of this POST did not invert "
        "them (ADR-0015): no column.",
    )
    uncertainty_note: str | None = Field(
        default=None,
        description="Only when the library refused the second call of `uncertainty_stat` (a `ValueError` or "
        "`KeyError` it raised, e.g. `ValueError: post_to_voronoi_columns: /M1/Std is NaN for all selected "
        "soundings`): its type and message, one line, absolute paths replaced by `<path>`, at most "
        f"{MAX_UNCERTAINTY_NOTE} characters. The job is done all the same, with the result of the first call "
        "alone: no block `uncertainty`, no uncertainty fields in the meta, one library call. Null otherwise.",
    )


class VtuResult(BaseModel):
    """The `.vtu` file of a done `voronoi3d_vtu` job (download: `GET /api/jobs/{id}/vtu`)."""

    n_cells: int = Field(description="Wedge cells of the grid.")
    n_points: int
    file_bytes: int


class DemoDownloadFile(DemoFileInfo):
    skipped: bool = Field(description="It was already in the folder with the expected size.")


class DemoDownloadResult(BaseModel):
    """A done `demo_download`: the files are in `folder`."""

    case: DemoCaseName
    folder: str = Field(
        description='With a project open: project-relative (`/`, `""` = the root). Without one: the absolute '
        "folder the request sent (open it with `POST /api/project/open`); never any other absolute path."
    )
    files: list[DemoDownloadFile]
    post_path: str = Field(
        description="The POSTERIOR file: project-relative with a project open (select it as it is); without one "
        "relative to `folder`."
    )


class JobStatus(BaseModel):
    model_config = ConfigDict(
        json_schema_extra=optional_in_contract(
            "llm_test_result", "percentile_result", "text_query_failure", "demo_download_result"
        )
    )

    id: str
    kind: JobKind
    state: JobState
    error_code: JobErrorCode | None = None
    error: str | None = Field(
        default=None, description="Constant text: `library error`, `timed out`, ..."
    )
    error_detail: str | None = Field(
        default=None,
        description="Only with `error_code` `library_error` raised by the library itself: the exception's type "
        f"and message (`ValueError: ...`), one line, absolute paths replaced by `<path>`, no traceback, at most "
        f"{MAX_ERROR_DETAIL} characters. Never for timeouts, out of memory, cancel or errors of the app's own code. "
        "A failed `demo_download` has the reason here (`<file> could not be downloaded (...)`, `the downloaded "
        "<file> has N bytes, expected M; it was deleted`, `... is not an HDF5 file ...`).",
    )
    progress: JobProgress
    started: datetime | None = Field(default=None, description="UTC.")
    finished: datetime | None = Field(default=None, description="UTC.")
    parent: str | None = Field(
        default=None, description="The job a region, volume or voronoi3d_vtu job builds on."
    )
    question: QuerySpec | None = Field(default=None, description="Query jobs: the constraints.")
    question_text: str
    metric: QueryMetric | None = Field(default=None, description="Volume and percentile jobs.")
    percentiles: list[float] | None = Field(default=None, description="Volume and percentile jobs.")
    region_params: RegionParams | None = None
    region_job: str | None = Field(default=None, description="Volume jobs over a region job.")
    voronoi3d_params: Voronoi3dParams | None = Field(
        default=None,
        description="Voronoi3d jobs: the parameters (no file); voronoi3d_vtu jobs: those of the parent.",
    )
    n_region_indices: int | None = Field(default=None, description="Volume jobs over a lasso.")
    library_calls: list[str]
    n_soundings: int
    result: QueryResult | None = None
    region_result: RegionResult | None = None
    volume_result: VolumeResult | None = None
    voronoi3d_result: Voronoi3dResult | None = None
    vtu_result: VtuResult | None = None
    text_query_result: TextQueryResult | None = None
    text_query_failure: TextQueryFailure | None = Field(
        default=None,
        description="A failed `text_query` job (`library_error`): what kind of failure it was.",
    )
    llm_test_result: LlmTestResult | None = Field(
        default=None, description="`llm_test` jobs, when done."
    )
    percentile_result: PercentileResult | None = Field(
        default=None, description="`percentile` jobs, when done."
    )
    demo_download_result: DemoDownloadResult | None = Field(
        default=None,
        description="`demo_download` jobs, when done. A failed one has `error_code` `library_error` and the "
        "reason in `error_detail` (which file, and why: no connection, not on the server, wrong size, not HDF5).",
    )
    module: ModuleJobInfo | None = Field(
        default=None, description="`module` and `module_preview` jobs: what runs."
    )
    module_result: ModuleRunResult | None = None
    preview_result: ModulePreviewResult | None = None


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


VORONOI3D_BLOCKS = ("xy", "elevation", "poly_offset", "poly_xy", "values", "sounding")
# the 7th block, only when the request has `uncertainty_stat` and the second library call gave its values
VORONOI3D_UNCERTAINTY_BLOCK = "uncertainty"
# the meta fields of the uncertainty: all absent when the meta's `uncertainty_stat` is None
VORONOI3D_UNCERTAINTY_FIELDS = ("uncertainty_stat", "uncertainty_range", "uncertainty_percentiles")


class Voronoi3dBlock(BaseModel):
    """One array of the `voronoi3d` body: little-endian, C order, `offset_bytes` from the start (4-byte aligned)."""

    name: Literal["xy", "elevation", "poly_offset", "poly_xy", "values", "sounding", "uncertainty"]
    dtype: Literal["float32", "uint32"]
    shape: list[int]
    offset_bytes: int
    nbytes: int


class Voronoi3dMeta(BaseModel):
    """`X-Array-Meta` of `GET /api/jobs/{id}/voronoi3d` (compact JSON).

    The body is the concatenation of `blocks`, in this order: `xy` float32 `[Nc, 2]` and `poly_xy` float32
    `[Nv, 2]` relative to `origin[0:2]`, `elevation` float32 `[Nc]` relative to `origin[2]`, `poly_offset` uint32
    `[Nc + 1]` (the vertices of column c are `poly_xy[poly_offset[c]:poly_offset[c + 1]]`, counter-clockwise seen
    from above, convex), `values` float32 `[Nc, n_layers]` (NaN: no value or below the DOI), `sounding` uint32
    `[Nc]` (index of the column's sounding in the file). Layer k of column c spans the absolute heights
    `origin[2] + elevation[c] - z[k + 1]` to `origin[2] + elevation[c] - z[k]`. Soundings not inverted in the run
    of the POST (ADR-0015) have no column (`n_not_inverted`).

    Only when the request has `uncertainty_stat` (and `auto` found one): a 7th block `uncertainty` float32
    `[Nc, n_layers]` after `sounding`, the statistic `/M{model}/{uncertainty_stat}` of the same columns and layers
    (the library's second `post_to_voronoi_columns` on `ii` = the columns' soundings, aligned by sounding: a column
    that call left out, being all NaN, is NaN), and the meta fields `uncertainty_stat` (the statistic used, never
    `auto`), `uncertainty_range` and `uncertainty_percentiles` (over the cells where both `values` and
    `uncertainty` are finite, computed on the float32 values as sent; null when there is none, the block is sent
    all the same). Only for `stat` `P` (the probability of the class `class_id`): `values` are the app's read of
    `/M{model}/P[:, index of class_id, iz]` on the cells of the library's call (key `Mode`, else `Entropy`), `clim`
    [0, 1], `log` false, `is_discrete` true, the temperature colours, and the fields `class_id`, `class_name` and
    `colour_source` (absent for every other statistic). Without `uncertainty_stat`, when `auto` found none, when a named statistic is not in the file,
    or when the library refused the second call (a `ValueError` or `KeyError`, e.g. the statistic is NaN for
    every selected sounding; `Voronoi3dResult.uncertainty_note` has its message) the body and the meta are
    exactly those of a job without the field.
    """

    model_config = ConfigDict(
        json_schema_extra=absent_when_none(
            "uncertainty_stat",
            "class_id",
            "class_name",
            "colour_source",
            optional=(_NOT_INVERTED, "uncertainty_range", "uncertainty_percentiles"),
        )
    )

    endianness: Literal["little"] = "little"
    order: Literal["C"] = "C"
    byteAlignment: int = 4
    n_columns: int
    n_vertices: int
    n_layers: int
    n_soundings: int = Field(description="Soundings of the file (column `sounding` indexes them).")
    stride: int
    iz_step: int
    r_max: float
    z_max: float | None
    origin: list[float] = Field(
        description="[x, y, z] absolute (UTM, m): mean x and y of the columns, max elevation."
    )
    z: list[float] = Field(
        description="n_layers + 1 depths [m] below the surface: layer tops, then the bottom of the last."
    )
    iz: list[int] = Field(description="The PRIOR depth index of each layer.")
    stat: str
    model: int
    log: bool = Field(description="The library shows the values on a log10 scale.")
    is_discrete: bool
    clim: list[float] = Field(
        description="[low, high] colour limits in value units (the library's)."
    )
    lut: list[str] = Field(
        description="256 '#rrggbb' colours of the library colormap (`cmap_rgb`): value v maps to "
        "lut[min(255, floor(t * 256))] with t = (v - clim[0]) / (clim[1] - clim[0]), or the same in log10 "
        "units when `log`."
    )
    value_range: list[float] = Field(description="[min, max] of the finite values.")
    bounds: list[float] = Field(
        description="[xmin, xmax, ymin, ymax, zmin, zmax] absolute (cell vertices; heights)."
    )
    blocks: list[Voronoi3dBlock]
    library_call: str = Field(
        description="The exact library call that computed the columns; with the block `uncertainty`, a newline "
        "and the second call that computed it."
    )
    n_not_inverted: int = Field(
        default=0,
        description="Selected soundings left out because the run of this POST did not invert them (no column; "
        "absent when 0).",
    )
    class_id: int | None = Field(
        default=None,
        description="Only for the probability of a class (`stat` `P`): the class id; absent for every other "
        "statistic. The values are `/M{model}/P[:, index of class_id, iz]` read by the app (see `library_call`).",
    )
    class_name: str | None = Field(
        default=None,
        description="With `class_id`: the PRIOR's `class_name` of the class, empty when it has none.",
    )
    colour_source: str | None = Field(
        default=None, description="With `class_id`: where the colours and limits come from."
    )
    uncertainty_stat: UncertaintyStat | None = Field(
        default=None,
        description="The statistic of the block `uncertainty`, as resolved (never `auto`); absent without the "
        "block.",
    )
    uncertainty_range: list[float] | None = Field(
        default=None,
        description="[min, max] of `uncertainty` (the float32 values of the block) over the cells where `values` "
        "and `uncertainty` are both finite; null when no cell is; absent without the block.",
    )
    uncertainty_percentiles: list[float] | None = Field(
        default=None,
        description="[p5, p95] of `uncertainty` over the same cells (`numpy.percentile`, linear); null when no "
        "cell is; absent without the block.",
    )


class RecordRequest(BaseModel):
    """Assemble the decision record from finished jobs (ids of the same POST)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    query_job: JobId | None = Field(
        default=None, description="The probability question; optional when a volume job is given."
    )
    region_job: JobId | None = None
    volume_job: JobId | None = None
    notes: Annotated[str, Field(max_length=MAX_NOTES)] = ""

    @model_validator(mode="after")
    def _something(self) -> "RecordRequest":
        if self.query_job is None and self.volume_job is None:
            raise ValueError("give a query_job or a volume_job")
        return self


class RecordRegion(BaseModel):
    kind: Literal["coherent_area", "lasso", "whole_area"]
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
    question: QuerySpec | None = Field(
        description="None: a volume of the whole survey or a lasso, no question."
    )
    question_text: str | None
    probability: QueryResult | None
    region: RecordRegion | None
    volume: VolumeResult | None
    volume_metric: QueryMetric | None
    provenance: RecordProvenance
    library_calls: list[str] = Field(
        description="The exact library calls, with parameters, in order."
    )
    notes: str
    markdown: str = Field(description="A short readable report (tables, no HTML).")
