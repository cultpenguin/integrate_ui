"""The generic prior generators as `ModuleSpec`s (ADR-0014 "Generators offered", ADR-0006 amendment).

Source of truth: the parity inventory `docs/parity/modules/prior-generic.md` (pin `db571a7`, library 1.0.2): §0.2
(the changes of `db571a7`), §4 per function (defaults, types, ranges, help = the docstring line), §6 (rules,
visibility, Advanced), §6.1 (groups, enum spellings, native `RHO_dist` defaults, the `nlayers` sentinel), §7
(presets). The design contract `docs/design/prior-generic.md` §2 adds the hint suffixes (clip bounds,
`RHO_threshold`, `nlayers`, the `N` cap).

- Four specs, one per function: `prior_model_layered`, `prior_model_smooth` (`regularization` fixed to the library
  default `'L2'`, not sent), `prior_model_blocky` and `prior_model_sharp` (wrappers with `**kwargs` only, so every
  field is `x-via-kwargs`). `prior_model_workbench` and `prior_model_workbench_direct` are left out because they
  are deprecated upstream (inventory C4, C7).
- `RHO_dist` offers the docstrings' spelling `'lognormal'` only (the library also accepts the alias `'log-normal'`);
  smooth (L2) does not offer `'normal'` (the library raises); blocky (L1) has no `RHO_dist` and no `RHO_ref` (the
  library reads neither, C10).
- Left out: `showInfo`, `progress_callback`, `regularization` (the worker owns them); `f_prior_h5` (the app field
  `output` fills it).
- App fields (`x-app`): `seed` (applied with `np.random.seed` before the call) and `output` (the new file's name in
  the project root, passed as `f_prior_h5`). Null means "the app chooses" (a random seed, `PRIOR_<g>_N<N>.h5`).
- `N` is capped at 2,000,000 (owner). `nlayers` uses `minimum: 1` and default 30 (the library's 0 means 30).
- Presets never set `N`, the seed or the output name; the Merge-prior set is not offered.
"""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict

from integrate_ui.modules.spec import Definition, ModuleRule, Preset, param

MAX_N = 2_000_000
PREVIEW_N = 1000
MAX_SEED = 2**32 - 1
OHMM = "Ω·m"
LN_OHMM = "ln(Ω·m)"
CLIP = " Also a hard clip bound: values outside are set to the bound."
THRESHOLD = " The effective minimum is max(RHO_min, RHO_threshold)."
APP = "Set by integrate-ui, not a library argument."
PREVIEW = {
    "job": "module_preview",
    "params": {"N": PREVIEW_N},
    "figure": "integrate.integrate_plot.plot_prior_stats",
}
_SCRIPT = "examples/gallery/90_other/integrate_priors.py"


class _Params(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _n(via_kwargs: bool) -> Any:
    return param(
        100000,
        "Number of prior models to generate. integrate-ui makes priors of at most 2,000,000 realizations; "
        "for more, use Copy as Python.",
        "Size and output",
        via_kwargs=via_kwargs,
        ge=1,
        le=MAX_N,
    )


def _output() -> Any:
    return param(
        None,
        f"{APP} The name of the new PRIOR file in the project folder, passed to the library as f_prior_h5. "
        "Letters, digits, - _ . only; .h5 is added when missing; _2, _3, ... is added when the name is taken. "
        "Empty: PRIOR_<generator>_N<N>.h5.",
        "Size and output",
        app=True,
        extra={"x-widget": "file", "x-file": {"role": "PRIOR", "direction": "out"}},
        max_length=120,
    )


def _compression(via_kwargs: bool = True) -> Any:
    return param(
        None,
        "HDF5 compression filter of the /M* datasets, forwarded to save_prior_model (not documented by the "
        "generator). Library default: gzip.",
        "Size and output",
        advanced=True,
        via_kwargs=via_kwargs,
    )


def _compression_opts() -> Any:
    return param(
        None,
        "gzip compression level, 1 to 9, forwarded to save_prior_model (not documented by the generator). "
        "Library default: 1.",
        "Size and output",
        advanced=True,
        via_kwargs=True,
        visible_if=("compression", ["gzip"]),
        ge=1,
        le=9,
    )


def _seed() -> Any:
    return param(
        None,
        f"{APP} The same seed and values give the same prior with this library version.",
        "Size and output",
        app=True,
        advanced=True,
        ge=0,
        le=MAX_SEED,
    )


class LayeredParams(_Params):
    lay_dist: Literal["uniform", "chi2"] = param(
        "uniform",
        "Distribution of the number of layers. Options are 'chi2' and 'uniform'.",
        "Layers",
    )
    NLAY_min: int = param(
        3,
        "Minimum number of layers.",
        "Layers",
        visible_if=("lay_dist", ["uniform"]),
        ge=1,
    )
    NLAY_max: int = param(
        6,
        "Maximum number of layers.",
        "Layers",
        visible_if=("lay_dist", ["uniform"]),
        ge=1,
    )
    NLAY_deg: float = param(
        6,
        "Degrees of freedom for chi-square distribution. Only applicable if lay_dist is 'chi2'.",
        "Layers",
        visible_if=("lay_dist", ["chi2"]),
        gt=0,
    )
    save_sparse: bool = param(
        True,
        "Whether to save the sparse representation (M2: depth-resistivity pairs) to the HDF5 file. Without it "
        "the number of layers is stored as /M2.",
        "Layers",
        advanced=True,
    )
    z_max: float = param(90, "Maximum depth in m.", "Depth grid", unit="m", gt=0)
    dz: float = param(1, "Depth discretization step.", "Depth grid", unit="m", advanced=True, gt=0)
    RHO_dist: Literal["log-uniform", "uniform", "normal", "lognormal"] = param(
        "log-uniform",
        "Distribution of resistivity within each layer. Options are 'log-uniform', 'uniform', 'normal', and "
        "'lognormal' (alias 'log-normal'; median RHO_mean, log-std RHO_std/RHO_mean).",
        "Resistivity",
    )
    RHO_min: float = param(0.1, "Minimum resistivity value." + CLIP, "Resistivity", unit=OHMM, gt=0)
    RHO_max: float = param(
        5000, "Maximum resistivity value." + CLIP, "Resistivity", unit=OHMM, gt=0
    )
    RHO_mean: float = param(
        100,
        "Mean resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'. For 'lognormal' it is "
        "the median.",
        "Resistivity",
        unit=OHMM,
        visible_if=("RHO_dist", ["normal", "lognormal"]),
        gt=0,
    )
    RHO_std: float = param(
        80,
        "Standard deviation of resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'. "
        "For 'lognormal' the log-standard deviation is RHO_std / RHO_mean.",
        "Resistivity",
        unit=OHMM,
        visible_if=("RHO_dist", ["normal", "lognormal"]),
        ge=0,
    )
    RHO_threshold: float = param(
        0.001,
        "Minimum physical resistivity threshold in Ohm·m." + THRESHOLD,
        "Resistivity",
        unit=OHMM,
        advanced=True,
        gt=0,
    )
    N: int = _n(False)
    output: str | None = _output()
    compression: Literal["gzip", "lzf"] | None = _compression()
    compression_opts: int | None = _compression_opts()
    seed: int | None = _seed()


# -- the smooth family: one model per function (B2), fields of the effective-parameter matrix (§4.4) --------------


def _nlayers(kw: bool) -> Any:
    return param(
        30,
        "Number of layers in the native geometric stack (L2 / L1). The library default 0 means 30.",
        "Layers",
        via_kwargs=kw,
        ge=1,
    )


def _p(kw: bool) -> Any:
    return param(
        2,
        "Power parameter for the geometric thickness increase (L2 / L1).",
        "Layers",
        via_kwargs=kw,
        advanced=True,
        gt=0,
    )


def _z1(kw: bool) -> Any:
    return param(
        0,
        "Top depth of the native layer stack.",
        "Depth grid",
        unit="m",
        via_kwargs=kw,
        advanced=True,
        ge=0,
    )


def _z_max(kw: bool) -> Any:
    return param(100, "Maximum depth value.", "Depth grid", unit="m", via_kwargs=kw, gt=0)


def _dz(kw: bool) -> Any:
    return param(
        1,
        "Thickness of the regular /M1 output grid.",
        "Depth grid",
        unit="m",
        via_kwargs=kw,
        advanced=True,
        gt=0,
    )


TOP_LAYER = " The top layer is drawn log-uniform on [RHO_min, RHO_max]."


def _rho_bound(default: float, which: str, kw: bool, extra: str = "") -> Any:
    return param(
        default,
        f"Hard resistivity clip bounds in Ohm.m ({which})." + CLIP + extra,
        "Resistivity",
        unit=OHMM,
        via_kwargs=kw,
        gt=0,
    )


def _rho_threshold(kw: bool) -> Any:
    return param(
        0.001,
        "Minimum physical resistivity threshold in Ohm.m applied before clipping." + THRESHOLD,
        "Resistivity",
        unit=OHMM,
        via_kwargs=kw,
        advanced=True,
        gt=0,
    )


class SmoothParams(_Params):
    nlayers: int = _nlayers(False)
    p: float = _p(False)
    z1: float = _z1(False)
    z_max: float = _z_max(False)
    dz: float = _dz(False)
    RHO_dist: Literal["lognormal", "log-uniform", "uniform"] = param(
        "lognormal",
        "Per-layer resistivity marginal. 'lognormal': the correlated Gaussian process in log space about "
        "log(RHO_ref); 'log-uniform' / 'uniform': the same correlation with a (log-)uniform marginal on "
        "[RHO_min, RHO_max] (Gaussian copula).",
        "Resistivity",
    )
    RHO_min: float = _rho_bound(1, "minimum", False)
    RHO_max: float = _rho_bound(300, "maximum", False)
    RHO_threshold: float = _rho_threshold(False)
    corr_length: float = param(
        15.0,
        "Vertical correlation length (m) of the native log-resistivity Gaussian process. <= 0 gives "
        "uncorrelated (i.i.d.) layers.",
        "Regularization",
        unit="m",
    )
    sigma_logrho: float = param(
        0.25,
        "Prior standard deviation of log-resistivity (natural log). Analogous to the Workbench BetaV vertical "
        "constraint strength.",
        "Regularization",
        unit=LN_OHMM,
        visible_if=("RHO_dist", ["lognormal"]),
        ge=0,
    )
    RHO_ref: float = param(
        100.0,
        "Reference resistivity used as the process mean (in log space) for the L2 prior with "
        "RHO_dist='lognormal'.",
        "Regularization",
        unit=OHMM,
        visible_if=("RHO_dist", ["lognormal"]),
        gt=0,
    )
    N: int = _n(False)
    output: str | None = _output()
    compression: Literal["gzip", "lzf"] | None = _compression()
    compression_opts: int | None = _compression_opts()
    seed: int | None = _seed()


class BlockyParams(_Params):
    nlayers: int = _nlayers(True)
    p: float = _p(True)
    z1: float = _z1(True)
    z_max: float = _z_max(True)
    dz: float = _dz(True)
    RHO_min: float = _rho_bound(1, "minimum", True, TOP_LAYER)
    RHO_max: float = _rho_bound(300, "maximum", True, TOP_LAYER)
    RHO_threshold: float = _rho_threshold(True)
    blocky_scale: float = param(
        0.25,
        "Laplace scale of the per-interface log-resistivity increment.",
        "Regularization",
        unit=LN_OHMM,
        via_kwargs=True,
        ge=0,
    )
    N: int = _n(True)
    output: str | None = _output()
    compression: Literal["gzip", "lzf"] | None = _compression()
    compression_opts: int | None = _compression_opts()
    seed: int | None = _seed()


class SharpParams(_Params):
    z1: float = _z1(True)
    z_max: float = _z_max(True)
    dz: float = _dz(True)
    RHO_dist: Literal["log-uniform", "uniform", "normal", "lognormal"] = param(
        "log-uniform",
        "Per-segment resistivity marginal of the inter-jump draws.",
        "Resistivity",
        via_kwargs=True,
    )
    RHO_min: float = _rho_bound(1, "minimum", True)
    RHO_max: float = _rho_bound(300, "maximum", True)
    RHO_mean: float = param(
        180,
        "Parameters for 'normal' / 'lognormal' inter-jump draws (MGS): the mean.",
        "Resistivity",
        unit=OHMM,
        via_kwargs=True,
        visible_if=("RHO_dist", ["normal", "lognormal"]),
        gt=0,
    )
    RHO_std: float = param(
        80,
        "Parameters for 'normal' / 'lognormal' inter-jump draws (MGS): the standard deviation.",
        "Resistivity",
        unit=OHMM,
        via_kwargs=True,
        visible_if=("RHO_dist", ["normal", "lognormal"]),
        ge=0,
    )
    RHO_threshold: float = _rho_threshold(True)
    n_jumps_mean: float = param(
        3.0,
        "Poisson mean number of sharp interfaces.",
        "Regularization",
        via_kwargs=True,
        ge=0,
    )
    N: int = _n(True)
    output: str | None = _output()
    compression: Literal["gzip", "lzf"] | None = _compression()
    compression_opts: int | None = _compression_opts()
    seed: int | None = _seed()


def _rule(kind: Literal["le", "lt"], a: str, b: str) -> ModuleRule:
    message = (
        f"{b} must be at least {a} ({{a}})."
        if kind == "le"
        else f"{b} must be greater than {a} ({{a}})."
    )
    return ModuleRule(id=f"{a}_{kind}_{b}", kind=kind, fields=[a, b], message=message)


RHO_RULE = _rule("lt", "RHO_min", "RHO_max")
DZ_RULE = _rule("lt", "dz", "z_max")
Z1_RULE = _rule("lt", "z1", "z_max")

# Inventory §7 (values exactly as there; never N, seed or output). `n` is the example's own N (None: not fixed).
LAYERED_PRESETS = (
    Preset(
        "getting-started",
        "Getting started (1 to 5 layers, wide rho)",
        "examples/gallery/10_getting_started/integrate_getting_started.py:154",
        2_000_000,
        {"lay_dist": "uniform", "NLAY_min": 1, "NLAY_max": 5, "RHO_min": 1, "RHO_max": 3000},
    ),
    Preset(
        "chi2-3-dof",
        "Chi2 layers, 3 dof",
        "examples/gallery/30_data/integrate_dual_data.py:48",
        25_000,
        {"lay_dist": "chi2", "NLAY_deg": 3, "RHO_min": 1, "RHO_max": 3000},
    ),
    Preset(
        "chi2-4-dof",
        "Chi2 layers, 4 dof",
        "examples/gallery/90_other/integrate_linear_logspace.py:74",
        200_000,
        {"lay_dist": "chi2", "NLAY_deg": 4, "RHO_min": 1, "RHO_max": 3000},
    ),
    Preset(
        "daugaard-generic",
        "Daugaard generic",
        "examples/gallery/85_rawmaterial/integrate_rawmaterial_daugaard.py:204",
        1_000_005,
        {"lay_dist": "uniform", "NLAY_min": 2, "NLAY_max": 6, "RHO_min": 5, "RHO_max": 1000},
    ),
    Preset(
        "esbjerg",
        "Esbjerg",
        "examples/gallery/90_other/integrate_esbjerg.py:51",
        50_000,
        {"lay_dist": "uniform", "NLAY_min": 1, "NLAY_max": 8, "RHO_min": 1, "RHO_max": 500},
    ),
    Preset(
        "fixed-8-layers",
        "Fixed 8 layers",
        "examples/gallery/45_forward/integrate_forward_backends_runtime.py:39",
        10_000,
        {"lay_dist": "uniform", "NLAY_min": 8, "NLAY_max": 8, "RHO_min": 1, "RHO_max": 3000},
    ),
    Preset(
        "fixed-5-layers",
        "Fixed 5 layers",
        "examples/gallery/45_forward/integrate_forward_effect_on_posterior.py:82",
        4_000_000,
        {"NLAY_min": 5, "NLAY_max": 5, "RHO_min": 1, "RHO_max": 1000},
    ),
    Preset(
        "synthetic-3-layer",
        "Synthetic 3-layer case",
        "examples/gallery/70_synthetic/integrate_synthetic_case.py:103",
        50_000,
        {
            "lay_dist": "uniform",
            "z_max": 60,
            "NLAY_min": 2,
            "NLAY_max": 3,
            "RHO_dist": "log-uniform",
            "RHO_min": 8,
            "RHO_max": 150,
        },
    ),
    Preset(
        "gaussian-noise",
        "Gaussian-noise case",
        "examples/gallery/40_noise/integrate_gaussian_noise.py:111",
        2_000_000,
        {
            "lay_dist": "uniform",
            "z_max": 60,
            "NLAY_min": 3,
            "NLAY_max": 3,
            "RHO_dist": "uniform",
            "RHO_min": 5,
            "RHO_max": 240,
        },
    ),
    Preset(
        "chi2-2-dof",
        "Chi2, 2 dof",
        "examples/integrate_compare_anemone_gaaem_aarhusinv.py:346",
        None,
        {"lay_dist": "chi2", "NLAY_deg": 2, "RHO_min": 1, "RHO_max": 3000},
    ),
    Preset(
        "kasper-noise",
        "Kasper noise",
        "examples/integrate_kasper_noise.py:154",
        None,
        {
            "lay_dist": "chi2",
            "NLAY_deg": 3,
            "RHO_min": 1,
            "RHO_max": 1000,
            "save_sparse": False,
        },
    ),
    Preset(
        "priors-uniform-log-uniform",
        "Uniform 3 to 6 layers, log-uniform",
        f"{_SCRIPT}:76",
        10_000,
        {
            "lay_dist": "uniform",
            "z_max": 90,
            "dz": 1,
            "NLAY_min": 3,
            "NLAY_max": 6,
            "RHO_dist": "log-uniform",
            "RHO_min": 1,
            "RHO_max": 500,
            "save_sparse": False,
        },
    ),
    Preset(
        "priors-chi2-uniform",
        "Chi2 layers (5 dof), uniform",
        f"{_SCRIPT}:93",
        10_000,
        {
            "lay_dist": "chi2",
            "z_max": 90,
            "dz": 1,
            "NLAY_min": 3,
            "NLAY_max": 8,
            "NLAY_deg": 5,
            "RHO_dist": "uniform",
            "RHO_min": 1,
            "RHO_max": 500,
        },
    ),
    Preset(
        "priors-uniform-normal",
        "Uniform 4 to 7 layers, normal",
        f"{_SCRIPT}:110",
        10_000,
        {
            "lay_dist": "uniform",
            "z_max": 90,
            "dz": 1,
            "NLAY_min": 4,
            "NLAY_max": 7,
            "RHO_dist": "normal",
            "RHO_mean": 100,
            "RHO_std": 50,
        },
    ),
)

SMOOTH_PRESETS = (
    Preset(
        "priors-smooth",
        "Smooth, corr_length 15 m",
        f"{_SCRIPT}:142",
        10_000,
        {
            "nlayers": 30,
            "z1": 0,
            "z_max": 90,
            "dz": 1,
            "corr_length": 15.0,
            "sigma_logrho": 0.25,
            "RHO_ref": 100.0,
            "RHO_min": 1,
            "RHO_max": 500,
        },
    ),
)
BLOCKY_PRESETS = (
    Preset(
        "priors-blocky",
        "Blocky, blocky_scale 0.3",
        f"{_SCRIPT}:159",
        10_000,
        {
            "nlayers": 30,
            "z1": 0,
            "z_max": 90,
            "dz": 1,
            "blocky_scale": 0.3,
            "RHO_min": 1,
            "RHO_max": 500,
        },
    ),
)
SHARP_PRESETS = (
    Preset(
        "priors-sharp",
        "Sharp, about 3 jumps, log-uniform",
        f"{_SCRIPT}:174",
        10_000,
        {
            "z1": 0,
            "z_max": 90,
            "dz": 1,
            "n_jumps_mean": 3.0,
            "RHO_dist": "log-uniform",
            "RHO_min": 1,
            "RHO_max": 500,
        },
    ),
)

DEFINITIONS = (
    Definition(
        id="prior_model_layered",
        function="prior_model_layered",
        description="Generate a prior model with layered structure.",
        model=LayeredParams,
        rules=(_rule("le", "NLAY_min", "NLAY_max"), RHO_RULE, DZ_RULE),
        presets=LAYERED_PRESETS,
        preview=PREVIEW,
    ),
    Definition(
        id="prior_model_smooth",
        function="prior_model_smooth",
        description="Generate a prior model with a vertical regularization prior, reproducing the Aarhus "
        "Workbench Smooth / Blocky / Sharp 1D model types as sample ensembles.",
        model=SmoothParams,
        rules=(RHO_RULE, Z1_RULE, DZ_RULE),
        presets=SMOOTH_PRESETS,
        preview=PREVIEW,
    ),
    Definition(
        id="prior_model_blocky",
        function="prior_model_blocky",
        description="Blocky (L1 vertical constraint) prior. See prior_model_smooth.",
        model=BlockyParams,
        rules=(RHO_RULE, Z1_RULE, DZ_RULE),
        presets=BLOCKY_PRESETS,
        preview=PREVIEW,
    ),
    Definition(
        id="prior_model_sharp",
        function="prior_model_sharp",
        description="Sharp / MGS (sparse vertical jumps) prior. See prior_model_smooth.",
        model=SharpParams,
        rules=(RHO_RULE, Z1_RULE, DZ_RULE),
        presets=SHARP_PRESETS,
        preview=PREVIEW,
    ),
)

# The short name in the default output name `PRIOR_<short>_N<N>.h5`.
SHORT_NAMES = {
    "prior_model_layered": "layered",
    "prior_model_smooth": "smooth",
    "prior_model_blocky": "blocky",
    "prior_model_sharp": "sharp",
}
