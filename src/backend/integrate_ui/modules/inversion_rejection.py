"""`integrate_rejection` as a `ModuleSpec` and THE call of an inversion run (ADR-0015, ADR-0014, ADR-0006 amendment
2026-11-11).

Source of truth: the parity inventory `docs/parity/modules/inversion-rejection.md` (pin `db571a7`, library 1.0.2;
written at `df8eda6`, and `db571a7` changes only the prior generators): §4.1 / §4.2 (defaults, ranges, help = the
docstring line), §6 (rules, Advanced, never in the form), §7 (presets); the design
`docs/design/inversion-rejection.md` §2 to §7; ADR-0015 (owner decisions, authoritative).

The spec (one per library function, ADR-0006):
- `f_data_h5`, `f_prior_h5`: project-relative names (`x-widget: file`), always sent (R-U14), passed to the library
  exactly as given (the POST stores them; R-B6).
- `id_use` (`x-widget: data_types`): the data ids; null = every usable type of the DATA file (always sent as a list).
- `ip_range` (`x-widget: soundings`): file sounding indices from the shared selection; null = all (not sent). Sorted
  and written as compact runs (`np.r_[0:120, 340:512]`) in the call text. A subset adds `_sub{n}` to the output name.
- Temperature (owner 2026-11-11): by default ONE temperature for all types, scalar `autoT` (1 = Auto) and `T_base`
  (visible with `autoT` 0). The app switch `per_type_T` (x-app, "Separate temperature per data type") shows
  `autoT_types` / `T_base_types` instead (`x-per-type`, `x-argument` autoT / T_base), sent as lists in `id_use` order
  (null = 1 for every type). The call text shows exactly what is sent.
- Compute: no backend field (owner: jax whenever importable, numpy otherwise; `resolve_backend`, never
  `REJECTION_BACKEND`); `repeatable` (x-app, default off) sends `parallel=False` (numpy, one core). Parallel numpy
  sends `Ncpu` (null = min(cores, 8)) and `Nchunks=Ncpu` (the worker passes a callback, R-B4). jax: none of the three.
- Never in the form: `progress_callback`, `console_progress`, `showInfo`, `updatePostStat`, `post_dir`, `Nchunks`,
  `id_prior` (slice 1), `f_post_h5` (the app field `output`).

`RejectionCall` is built ONCE on the server (`prepare_rejection`, with the cross-file facts of the two files) and
serialized to the worker, which rebuilds the Copy-as-Python text from it and refuses to run when the texts differ.
No `integrate` import here.
"""

import importlib.util
import os
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import PurePosixPath
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from integrate_ui.modules.spec import (
    Definition,
    FieldError,
    ModuleRule,
    ModuleSpec,
    ParamCheck,
    Preset,
    check_params,
    format_number,
    param,
)

MODULE_ID = "integrate_rejection"
FUNCTION = "integrate_rejection"
MAX_SEED = 2**32 - 1
MAX_NCPU = 256
MAX_TYPES = 64
MAX_SOUNDINGS = 10_000_000
PREVIEW_SOUNDINGS = 5
SHORT_LIMIT = 60
APP = "Set by integrate-ui, not a library argument."
OUTPUT_ARGUMENT = "f_post_h5"
NO_FORWARD = "This PRIOR has no forward-modelled data."
NO_USABLE = "No data type of the DATA file matches the PRIOR's forward-modelled data."
CORRELATION_NOTE = (
    "Parallel numpy runs share random numbers between cores: each sounding's posterior is right, but sums over "
    "many soundings (such as region volumes) look more certain than they are. Repeatable (one core) avoids this."
)
JAX_IMPORT = "import jax  # imported before the seed: importing jax draws numbers from numpy's global random state"
PREVIEW = {
    "job": "module_preview",
    "params": {"soundings": PREVIEW_SOUNDINGS},
    "figure": "integrate.integrate_plot.plot_data_prior_post",
    "figures": [
        "integrate.integrate_plot.plot_data_prior_post",
        "integrate.integrate_plot.plot_post_stats",
    ],
}
Backend = Literal["jax", "numpy"]


class _Params(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _file(role: str, help: str) -> Any:
    return param(
        ...,
        help,
        "Inputs",
        extra={"x-widget": "file", "x-file": {"role": role, "direction": "in"}},
        max_length=4096,
    )


class RejectionParams(_Params):
    f_data_h5: str = _file(
        "DATA",
        "Path to HDF5 file containing observed data for inversion. A file of the project, passed by its "
        "project-relative name (the POST file stores it).",
    )
    f_prior_h5: str = _file(
        "PRIOR",
        "Path to HDF5 file containing prior model and data samples. It must hold forward-modelled data /D{k} "
        "for the data types used.",
    )
    id_use: list[int] | None = param(
        None,
        "List of data identifiers to use for inversion. Empty: every data type of the DATA file whose "
        "forward-modelled data the PRIOR holds (always sent as a list).",
        "Data types",
        extra={
            "x-widget": "data_types",
            "items": {"type": "integer", "minimum": 1, "maximum": 999},
            "uniqueItems": True,
        },
        min_length=1,
        max_length=MAX_TYPES,
    )
    ip_range: list[int] | None = param(
        None,
        "List of data point indices to invert. Empty: all soundings. Taken from the shared selection (file "
        "sounding indices, 0-based); the POST file still has a row for every sounding.",
        "Soundings",
        extra={
            "x-widget": "soundings",
            "items": {"type": "integer", "minimum": 0},
            "uniqueItems": True,
        },
        min_length=1,
        max_length=MAX_SOUNDINGS,
    )
    N_use: int | None = param(
        None,
        "Maximum number of prior samples to use for inversion. Empty: all realizations of the PRIOR (sent as "
        "that number); larger values use all.",
        "Sampling",
        ge=1,
    )
    nr: int = param(1000, "Number of posterior samples to retain per data point.", "Sampling", ge=1)
    per_type_T: bool = param(
        False,
        f"{APP} Separate temperature per data type (the library's per-type mode: autoT and T_base sent as "
        "lists in id_use order). Off: one temperature for all data types (autoT=1, as the gallery examples).",
        "Temperature",
        app=True,
    )
    autoT: Literal[1, 0] = param(
        1,
        "Automatic estimation of the annealing temperature (1=enabled, 0=disabled, then T=T_base).",
        "Temperature",
        visible_if=("per_type_T", [False]),
    )
    T_base: float = param(
        1,
        "Temperature used when autoT=0 (T_base=1 is no annealing). Like noise std x sqrt(T_base).",
        "Temperature",
        visible_if=("autoT", [0]),
        gt=0,
    )
    autoT_types: list[Literal[1, 0]] | None = param(
        None,
        "autoT per data type, in id_use order (1 = Auto, 0 = Fixed at T_base). Empty: Auto for every type.",
        "Temperature",
        visible_if=("per_type_T", [True]),
        extra={
            "x-per-type": {"source": "data_types", "field": "id_use"},
            "x-argument": "autoT",
            "items": {"type": "integer", "enum": [1, 0]},
        },
        min_length=1,
        max_length=MAX_TYPES,
    )
    T_base_types: list[float] | None = param(
        None,
        "T_base per data type, in id_use order (used where autoT is 0; 1 is no annealing). Empty: 1 for every "
        "type.",
        "Temperature",
        visible_if=("per_type_T", [True]),
        extra={
            "x-per-type": {"source": "data_types", "field": "id_use"},
            "x-argument": "T_base",
            "items": {"type": "number", "exclusiveMinimum": 0},
        },
        min_length=1,
        max_length=MAX_TYPES,
    )
    T_N_above: int | None = param(
        None,
        "Number of top samples used by logl_T_est to estimate the annealing temperature. Library default: 10.",
        "Temperature",
        advanced=True,
        ge=1,
    )
    T_P_acc_level: float | None = param(
        None,
        "Target acceptance probability level used by logl_T_est to estimate the annealing temperature. "
        "Library default: 0.2.",
        "Temperature",
        advanced=True,
        gt=0,
        lt=1,
    )
    repeatable: bool = param(
        False,
        f"{APP} Repeatable (one core, slower): sends parallel=False to the numpy backend, so the same seed gives "
        "the same result. Off: several cores (parallel=True, Ncpu, Nchunks=Ncpu). jax runs are repeatable anyway.",
        "Compute",
        app=True,
        advanced=True,
    )
    Ncpu: int | None = param(
        None,
        "Number of CPU cores to use (numpy backend). Empty: min(cores, 8). The result depends on it: the same "
        "seed with another Ncpu gives another result.",
        "Compute",
        advanced=True,
        visible_if=("repeatable", [False]),
        ge=1,
        le=MAX_NCPU,
    )
    dtype: Literal["float64", "float32"] | None = param(
        None,
        "Precision of the numpy likelihood computation. Library default: float64; float32 halves the memory of "
        "the likelihoods, results change slightly (jax ignores it).",
        "Compute",
        advanced=True,
        via_kwargs=True,
    )
    use_N_best: int = param(
        0,
        "Use only the N best-fitting samples (0=disabled). The library ranks by the UNWEIGHTED squared residual.",
        "Compute",
        advanced=True,
        ge=0,
    )
    Nbatch: int | None = param(
        None,
        "Soundings per batch of the jax backend. Library default: chosen from free device memory, at most 64; "
        "set it to make a GPU run repeatable.",
        "Compute",
        advanced=True,
        via_kwargs=True,
        ge=1,
    )
    normalize_likelihood: bool = param(
        True,
        "Add the Gaussian normalization constant: no effect on T or the samples; keeps EV comparable between "
        "soundings and hypotheses (compute_hypothesis_probability needs it).",
        "Compute",
        advanced=True,
        via_kwargs=True,
    )
    computeKL: bool = param(
        False,
        "Also compute the KL divergence between prior and posterior for every model (/M{k}/KL), in the "
        "statistics step integrate_posterior_stats.",
        "Output",
        advanced=True,
        via_kwargs=True,
    )
    seed: int | None = param(
        None,
        f"{APP} Applied with np.random.seed right before the call. Repeatable only with the same backend, cores "
        "and library version.",
        "Output",
        app=True,
        advanced=True,
        ge=0,
        le=MAX_SEED,
    )
    output: str | None = param(
        None,
        f"{APP} The name of the new POST file in the project folder, passed to the library as f_post_h5. "
        "Letters, digits, - _ . only; .h5 is added when missing; _2, _3, ... is added when the name is taken. "
        "Empty: POST_<prior>_Nu<N_use>_aT<autoT>[_sub<n>].h5.",
        "Output",
        app=True,
        extra={"x-widget": "file", "x-file": {"role": "POST", "direction": "out"}},
        max_length=120,
    )


_SOURCE = "examples/gallery"
PRESETS = (
    Preset(
        "getting-started",
        "Getting started (one automatic temperature)",
        f"{_SOURCE}/10_getting_started/integrate_getting_started.py:223",
        None,
        {"per_type_T": False, "autoT": 1},
    ),
    Preset(
        "workflow",
        "Workflow (strict temperature)",
        f"{_SOURCE}/20_workflow/integrate_workflow.py:341",
        None,
        {"nr": 1000, "T_N_above": 50, "T_P_acc_level": 0.2, "autoT": 1},
    ),
    Preset(
        "raw-material",
        "Raw material, joint tTEM + boreholes",
        f"{_SOURCE}/85_rawmaterial/integrate_rawmaterial_sdrfelding.py:224",
        None,
        {"N_use": 200_000, "nr": 1000, "T_N_above": 50, "T_P_acc_level": 0.2, "autoT": 1},
    ),
    Preset(
        "dual-data",
        "Dual data",
        f"{_SOURCE}/30_data/integrate_dual_data.py:172",
        None,
        {"N_use": 100_000, "Ncpu": 8},
    ),
    Preset(
        "synthetic",
        "Synthetic case",
        f"{_SOURCE}/70_synthetic/integrate_synthetic_case.py:121",
        None,
        {"Ncpu": 8, "use_N_best": 0},
    ),
    Preset("esbjerg", "Esbjerg", f"{_SOURCE}/90_other/integrate_esbjerg.py:74", None, {"Ncpu": 10}),
)

DEFINITION = Definition(
    id=MODULE_ID,
    function=FUNCTION,
    description="Perform probabilistic inversion using rejection sampling.",
    model=RejectionParams,
    rules=(
        ModuleRule(
            id="T_N_above_lt_N_use",
            kind="lt",
            fields=["T_N_above", "N_use"],
            message="N_use must be greater than T_N_above ({a}).",
        ),
    ),
    presets=PRESETS,
    preview=PREVIEW,
    group="inversion",
    output_role="POST",
)


# -- backend, cores ----------------------------------------------------------------------------------------


def jax_installed() -> bool:
    """Is jax importable here (no import: `importlib.util.find_spec`)? The environment is never read."""
    try:
        return importlib.util.find_spec("jax") is not None
    except (ImportError, ValueError):
        return False


def resolve_backend() -> Backend:
    """ADR-0015: jax whenever it is installed, numpy as the fallback (never `REJECTION_BACKEND`)."""
    return "jax" if jax_installed() else "numpy"


def cores() -> int:
    return max(1, os.cpu_count() or 1)


def default_ncpu() -> int:
    """The library's `Ncpu < 1` rule: min(cores, 8) (R:254 to R:258)."""
    return min(cores(), 8)


# -- cross-file facts (served by `GET /api/inversion/inputs`; read by `adapter/inversion_inputs.py`) --------------


class InversionDataType(BaseModel):
    """One `/D{id}` of the DATA file and whether the PRIOR can be compared with it."""

    id: int = Field(description="The data id (`/D{id}`).")
    key: str = Field(description="`D1`, `D2`, ...")
    name: str | None = Field(description="The group's `name` attribute.")
    noise_model: str | None = Field(description="The group's `noise_model` attribute as stored.")
    noise: Literal["d_std", "Cd_per_sounding", "Cd_shared", "multinomial", "none"] = Field(
        description="What the likelihood uses (inventory §3): `d_std` per value, a 3-D `Cd` per sounding, a 2-D "
        "`Cd` shared by all soundings (`Cd` wins over `d_std`), multinomial class probabilities, or nothing."
    )
    noise_text: str = Field(
        description="Constant text for the table: `gaussian, d_std per value`, `gaussian, Cd per sounding`, ..."
    )
    d_std_unused: bool = Field(description="`d_std` is present but `Cd` wins (R:1516).")
    n_values: int = Field(description="Columns of `d_obs`.")
    n_soundings_used: int | None = Field(
        description="Soundings where `/D{id}/i_use` switches the type on (None: no `i_use`, all)."
    )
    id_prior: int = Field(
        description="The PRIOR data it is compared with: `/D{id}/id_prior`, else `id`."
    )
    prior_key: str = Field(description="`D{id_prior}`.")
    prior_values: int | None = Field(
        description="Columns of the PRIOR's `/D{id_prior}` (None: missing)."
    )
    usable: bool = Field(description="The row can be checked (`Use`).")
    reason: str | None = Field(
        description="Why not (constant text), e.g. `PRIOR has no /D2.` or `PRIOR /D1 has 38 values, DATA /D1 has "
        "40.`"
    )


class InversionInputs(BaseModel):
    """The cross-file facts of a DATA and a PRIOR file for the inversion page (shapes and attributes only)."""

    data: str = Field(description="The DATA file (project-relative).")
    prior: str | None = Field(description="The PRIOR file (project-relative), None when not given.")
    n_soundings: int = Field(description="Soundings of the DATA file (`Ndp`).")
    data_types: list[InversionDataType]
    prior_n: int | None = Field(
        description="Realizations of the PRIOR (rows of its `/D` or `/M1`)."
    )
    prior_data_keys: list[str] = Field(
        description="The forward-modelled data `/D{k}` of the PRIOR."
    )
    prior_models: list[str] = Field(description="The models `/M{k}` of the PRIOR.")
    prior_data_bytes: int = Field(
        description="Bytes of the PRIOR data of the usable types, all rows (the library reads them whole)."
    )
    prior_model_bytes: int = Field(
        description="Bytes of the largest PRIOR model (the statistics step reads each whole)."
    )
    prior_model_width: int = Field(
        description="Values per realization of the widest PRIOR model (`nm`)."
    )
    forward: Literal["ok", "no_forward_data", "no_match", "no_prior"] = Field(
        description="`no_forward_data`: the PRIOR has no `/D{k}` (the notice of design §2.2); `no_match`: none of "
        "its `/D{k}` fits a data type; `no_prior`: no PRIOR given."
    )
    default_id_use: list[int] = Field(description="The usable data ids (what `id_use` null means).")
    backend: Backend = Field(
        description="The backend a run uses: jax when importable here, else numpy (ADR-0015)."
    )
    jax_installed: bool
    cores: int = Field(description="CPU cores of this computer.")
    default_ncpu: int = Field(description="min(cores, 8): `Ncpu` when not given.")
    start_method: Literal["fork", "spawn"] = Field(
        description="How the library starts parallel numpy workers here (spawn: not repeatable)."
    )
    preview_soundings: int = Field(description="Soundings of a preview (5).")


def start_method() -> Literal["fork", "spawn"]:
    import sys

    return "spawn" if sys.platform in ("win32", "darwin") else "fork"


# -- the call ------------------------------------------------------------------------------------------


class Soundings(tuple[int, ...]):
    """Sorted file sounding indices; written as `np.r_[0:120, 340:512]` (runs of consecutive indices)."""

    def runs(self) -> list[tuple[int, int]]:
        out: list[tuple[int, int]] = []
        for i in self:
            if out and out[-1][1] == i:
                out[-1] = (out[-1][0], i + 1)
            else:
                out.append((i, i + 1))
        return out

    def __repr__(self) -> str:
        parts = [f"{a}:{b}" if b - a > 1 else f"{a}" for a, b in self.runs()]
        return f"np.r_[{', '.join(parts)}]"

    def short(self) -> str:
        """The call line's form: in full up to 60 characters, else the first run, `…` and the count."""
        full = repr(self)
        if len(full) <= SHORT_LIMIT:
            return full
        runs = self.runs()
        a, b = runs[0]
        first = f"{a}:{b}" if b - a > 1 else f"{a}"
        return f"np.r_[{first}, …] ({len(self):,} soundings)"


def runs_of(indices: Sequence[int]) -> list[list[int]]:
    """Half-open runs `[[start, stop], ...]` of sorted unique indices."""
    return [[a, b] for a, b in Soundings(sorted(set(indices))).runs()]


_NAME_BAD = re.compile(r"[^A-Za-z0-9._-]+")


def autoT_tag(autoT: Any) -> str:
    """The library's `_autoT_tag` (R:1088): `aT1` for a scalar, `aT1-0` for a list."""
    if isinstance(autoT, list):
        return "aT" + "-".join(str(int(a)) for a in autoT)
    return f"aT{int(autoT)}"


def default_output(prior: str, n_use: int, autoT: Any, subset: int | None) -> str:
    """`POST_{prior stem}_Nu{N_use}_{autoT tag}[_sub{n}].h5` (the library's pattern, effective N_use)."""
    stem = PurePosixPath(prior).stem
    stem = _NAME_BAD.sub("_", stem).strip("._-") or "PRIOR"
    tail = f"_Nu{n_use}_{autoT_tag(autoT)}" + (f"_sub{subset}" if subset is not None else "")
    stem = stem[: max(1, 120 - len("POST_") - len(tail) - len(".h5"))]
    return f"POST_{stem}{tail}.h5"


@dataclass(frozen=True)
class RejectionCall:
    """THE library call of an inversion run or preview (`f_post_h5` is the output name, or `<temp>`)."""

    kwargs: tuple[tuple[str, Any], ...]  # library arguments in call order, no f_post_h5
    seed: int | None
    output: str
    n: int  # soundings inverted
    n_total: int  # soundings of the DATA file
    backend: Backend
    parallel: bool | None  # None: jax (ignored there)
    ncpu: int | None
    nchunks: int | None
    data: str
    prior: str
    n_use: int
    id_use: tuple[int, ...]
    subset: Soundings | None = None
    notes: tuple[str, ...] = ()
    module_id: str = MODULE_ID
    function: str = FUNCTION
    preamble: tuple[str, ...] = field(default=())

    @property
    def repeatable(self) -> bool:
        """With the seed: numpy serial, numpy parallel with fork (same Ncpu), jax (inventory §2.5)."""
        if self.backend == "jax":
            return True
        return not self.parallel or start_method() == "fork"

    def library_kwargs(self) -> dict[str, Any]:
        return dict(self.kwargs)

    def _line(self, output: str, short: bool) -> str:
        parts = []
        for name, value in self.kwargs:
            text = value.short() if short and isinstance(value, Soundings) else repr(value)
            parts.append(f"{name}={text}")
        parts.append(f"{OUTPUT_ARGUMENT}={output}")
        return f"integrate.{self.function}({', '.join(parts)})"

    def call_line(self, output: str | None = None, short: bool = False) -> str:
        """The call with `f_post_h5` = the output name (or the literal text `output`, e.g. `<temp>`)."""
        return self._line(repr(self.output) if output is None else output, short)

    def python(self) -> str:
        """The Copy as Python text (= the provenance `call`)."""
        seed = (
            f"np.random.seed({self.seed})"
            if self.seed is not None
            else "# np.random.seed(<seed>): the seed is drawn when the run starts"
        )
        lines = ["import numpy as np", "import integrate", *self.preamble, seed, self.call_line()]
        return "\n".join(lines)

    def with_seed(self, seed: int) -> "RejectionCall":
        return replace(self, seed=seed)

    def with_output(self, output: str) -> "RejectionCall":
        return replace(self, output=output)

    def with_soundings(self, soundings: Sequence[int]) -> "RejectionCall":
        """The same call on other soundings (the preview's), always serial with numpy."""
        chosen = Soundings(sorted(set(soundings)))
        kwargs = []
        for name, value in self.kwargs:
            if name in ("parallel", "Ncpu", "Nchunks"):
                continue
            kwargs.append((name, value))
        index = next(i for i, (k, _) in enumerate(kwargs) if k == "id_use") + 1
        kwargs = [(k, v) for k, v in kwargs if k != "ip_range"]
        kwargs.insert(index, ("ip_range", chosen))
        if self.backend == "numpy":
            kwargs.append(("parallel", False))
        return replace(
            self,
            kwargs=tuple(kwargs),
            n=len(chosen),
            subset=chosen,
            parallel=False if self.backend == "numpy" else None,
            ncpu=None,
            nchunks=None,
            notes=(),
        )

    def provenance_run(self) -> dict[str, Any]:
        """The run section of the provenance (ADR-0015): backend, parallel, Ncpu, Nchunks, the subset."""
        return {
            "backend": self.backend,
            "parallel": self.parallel,
            "Ncpu": self.ncpu,
            "Nchunks": self.nchunks,
            "repeatable": self.repeatable,
            "start_method": start_method() if self.backend == "numpy" and self.parallel else None,
            "inputs": {"f_data_h5": self.data, "f_prior_h5": self.prior},
            "soundings": {
                "n_total": self.n_total,
                "n": self.n,
                "runs": None if self.subset is None else [list(r) for r in self.subset.runs()],
            },
            "notes": list(self.notes),
        }

    # -- to and from the worker (JSON) --

    def to_json(self) -> dict[str, Any]:
        return {
            "kwargs": [[k, list(v) if isinstance(v, Soundings) else v] for k, v in self.kwargs],
            "seed": self.seed,
            "output": self.output,
            "n": self.n,
            "n_total": self.n_total,
            "backend": self.backend,
            "parallel": self.parallel,
            "ncpu": self.ncpu,
            "nchunks": self.nchunks,
            "data": self.data,
            "prior": self.prior,
            "n_use": self.n_use,
            "id_use": list(self.id_use),
            "subset": None if self.subset is None else list(self.subset),
            "notes": list(self.notes),
            "preamble": list(self.preamble),
        }

    @staticmethod
    def from_json(raw: Mapping[str, Any]) -> "RejectionCall":
        """Rebuild a call sent by the server: only library arguments of the spec (plus the compute ones the server
        sets) are accepted."""
        allowed = LIBRARY_ARGUMENTS | {"parallel", "Ncpu", "Nchunks", "backend"}
        kwargs: list[tuple[str, Any]] = []
        for name, value in raw["kwargs"]:
            if name not in allowed:
                raise ValueError("an argument the spec does not have")
            if name == "ip_range":
                value = Soundings(int(v) for v in value)
            kwargs.append((str(name), value))
        backend = raw["backend"]
        if backend not in ("jax", "numpy"):
            raise ValueError("bad backend")
        subset = raw.get("subset")
        return RejectionCall(
            kwargs=tuple(kwargs),
            seed=None if raw["seed"] is None else int(raw["seed"]),
            output=str(raw["output"]),
            n=int(raw["n"]),
            n_total=int(raw["n_total"]),
            backend=backend,
            parallel=raw["parallel"],
            ncpu=raw["ncpu"],
            nchunks=raw["nchunks"],
            data=str(raw["data"]),
            prior=str(raw["prior"]),
            n_use=int(raw["n_use"]),
            id_use=tuple(int(i) for i in raw["id_use"]),
            subset=None if subset is None else Soundings(int(i) for i in subset),
            notes=tuple(raw.get("notes", ())),
            preamble=tuple(raw.get("preamble", ())),
        )


def _library_arguments() -> set[str]:
    names = set()
    for name, info in RejectionParams.model_fields.items():
        extra = info.json_schema_extra if isinstance(info.json_schema_extra, dict) else {}
        if extra.get("x-app"):
            continue
        names.add(str(extra.get("x-argument", name)))
    return names


LIBRARY_ARGUMENTS = frozenset(_library_arguments())


@dataclass(frozen=True)
class PreparedRejection:
    check: ParamCheck | None
    errors: list[FieldError]
    call: RejectionCall | None
    requested_output: str | None


def _error(field_name: str, message: str) -> FieldError:
    return FieldError(field=field_name, message=message)


def preview_soundings(
    chosen: Sequence[int], focus: int | None, count: int = PREVIEW_SOUNDINGS
) -> list[int]:
    """Up to `count` soundings evenly spaced in `chosen` (sorted, unique; a `range` is taken as is); `focus`
    replaces the nearest one when it is in `chosen` (design §5)."""
    ordered = chosen if isinstance(chosen, range) else sorted(set(chosen))
    if len(ordered) <= count:
        picked = list(ordered)
    else:
        step = (len(ordered) - 1) / (count - 1)
        picked = sorted({ordered[round(k * step)] for k in range(count)})
    member = focus is not None and (
        focus in ordered if isinstance(ordered, range) else _contains(ordered, focus)
    )
    if member and focus not in picked:
        nearest = min(range(len(picked)), key=lambda k: (abs(picked[k] - focus), k))
        picked[nearest] = focus  # type: ignore[assignment]
        picked.sort()
    return picked


def _contains(ordered: Sequence[int], value: int) -> bool:
    import bisect

    k = bisect.bisect_left(ordered, value)
    return k < len(ordered) and ordered[k] == value


def prepare_rejection(
    spec: ModuleSpec,
    params: Mapping[str, Any],
    output: str | None,
    inputs: InversionInputs | None,
    input_errors: Sequence[FieldError] = (),
    *,
    backend: Backend | None = None,
) -> PreparedRejection:
    """Check `params` with the spec AND the cross-file facts `inputs` (None: the files could not be read; the
    reasons are in `input_errors`), resolve the defaults (id_use, N_use, Ncpu, backend) and build the call."""
    from integrate_ui.modules.calls import NAME_RULE, OUTPUT_FIELD, output_name

    values = dict(params)
    errors: list[FieldError] = []
    if output is not None:
        if OUTPUT_FIELD in values and values[OUTPUT_FIELD] != output:
            errors.append(_error(OUTPUT_FIELD, NAME_RULE))
        values[OUTPUT_FIELD] = output
    check = check_params(spec, values)
    errors = [*check.errors, *errors, *input_errors]
    sent = check.sent
    requested: str | None = None
    if sent.get(OUTPUT_FIELD) is not None:
        requested = output_name(sent[OUTPUT_FIELD])
        if requested is None:
            errors.append(_error(OUTPUT_FIELD, NAME_RULE))
    if errors or inputs is None:
        return PreparedRejection(check, errors, None, None)

    # the data types
    types = {t.id: t for t in inputs.data_types}
    if inputs.forward == "no_forward_data":
        errors.append(_error("f_prior_h5", NO_FORWARD))
    elif inputs.forward == "no_match" and "id_use" not in sent:
        errors.append(_error("f_prior_h5", NO_USABLE))
    id_use = list(sent.get("id_use") or inputs.default_id_use)
    for data_id in sent.get("id_use") or []:
        t = types.get(data_id)
        if t is None:
            errors.append(_error("id_use", f"The DATA file has no /D{data_id}."))
        elif not t.usable:
            errors.append(_error("id_use", f"/D{data_id} cannot be used: {t.reason}"))
    # per-type temperatures against the resolved id_use
    per_type = bool(sent.get("per_type_T"))
    for name in ("autoT_types", "T_base_types"):
        if name in sent and "id_use" not in sent and len(sent[name]) != len(id_use):
            errors.append(
                _error(name, f"One value per data type in use ({format_number(len(id_use))}).")
            )
    # soundings
    n_total = inputs.n_soundings
    subset: Soundings | None = None
    if sent.get("ip_range") is not None:
        chosen = sorted(sent["ip_range"])
        if chosen[-1] >= n_total:
            errors.append(
                _error(
                    "ip_range",
                    f"Sounding {chosen[-1]:,} is not in the DATA file ({format_number(n_total)} soundings).",
                )
            )
        elif len(chosen) < n_total:
            subset = Soundings(chosen)
    # realizations
    prior_n = inputs.prior_n or 0
    n_use = min(sent.get("N_use") or prior_n, prior_n) if prior_n else int(sent.get("N_use") or 0)
    if sent.get("T_N_above") is not None and n_use and sent["T_N_above"] >= n_use:
        errors.append(
            _error(
                "T_N_above",
                f"Must be smaller than the realizations used ({format_number(n_use)}).",
            )
        )
    if errors:
        return PreparedRejection(check, errors, None, None)

    chosen_backend = backend or resolve_backend()
    if per_type:
        autoT: Any = list(sent.get("autoT_types") or [1] * len(id_use))
        T_base: Any = [float(v) for v in (sent.get("T_base_types") or [1.0] * len(id_use))]
    else:
        autoT = sent.get("autoT", 1)
        T_base = sent.get("T_base")  # hidden (not sent) while autoT is 1
    kwargs: list[tuple[str, Any]] = [
        ("f_prior_h5", inputs.prior),
        ("f_data_h5", inputs.data),
        ("id_use", id_use),
    ]
    if subset is not None:
        kwargs.append(("ip_range", subset))
    kwargs += [("N_use", n_use), ("nr", sent["nr"]), ("autoT", autoT)]
    if T_base is not None:
        kwargs.append(("T_base", T_base))
    for name in (
        "T_N_above",
        "T_P_acc_level",
        "use_N_best",
        "dtype",
        "normalize_likelihood",
        "computeKL",
        "Nbatch",
    ):
        if name in sent:
            kwargs.append((name, sent[name]))
    kwargs.append(("backend", chosen_backend))
    parallel: bool | None
    ncpu = nchunks = None
    notes: tuple[str, ...] = ()
    preamble: tuple[str, ...] = ()
    if chosen_backend == "jax":
        parallel = None
        preamble = (JAX_IMPORT,)
    elif sent.get("repeatable"):
        parallel = False
        kwargs.append(("parallel", False))
    else:
        parallel = True
        ncpu = int(sent.get("Ncpu") or default_ncpu())
        nchunks = ncpu
        kwargs += [("parallel", True), ("Ncpu", ncpu), ("Nchunks", nchunks)]
        if ncpu > 1:
            notes = (CORRELATION_NOTE,)
    n = len(subset) if subset is not None else n_total
    call = RejectionCall(
        kwargs=tuple(kwargs),
        seed=sent.get("seed"),
        output=requested
        or default_output(
            inputs.prior or "PRIOR.h5", n_use, autoT, len(subset) if subset else None
        ),
        n=n,
        n_total=n_total,
        backend=chosen_backend,
        parallel=parallel,
        ncpu=ncpu,
        nchunks=nchunks,
        data=inputs.data,
        prior=inputs.prior or "",
        n_use=n_use,
        id_use=tuple(id_use),
        subset=subset,
        notes=notes,
        preamble=preamble,
    )
    return PreparedRejection(check, [], call, requested)
