"""Spike S3: hand-written ModuleSpec fragments (throwaway, not product code).

Three real functions of the pinned library (docs/parity/UPSTREAM.md, SHA 0b5e6bf):
integrate.prior_model_layered, integrate.integrate_rejection, integrate_plot.plot_profile.
Names, defaults and help text were read from the library source text; nothing is imported from it.

The field vocabulary is plain JSON Schema (type, enum, minimum, exclusiveMinimum, default, title,
description) plus the `x-*` keywords built by `param()`. Cross-field rules cannot be written in JSON
Schema, so a ModuleSpec carries them as declarative `x-rules` data that BOTH the backend
(`check_rules`) and the UI evaluate.

Run: uv run python spikes/s3-forms/specs.py     (writes spikes/s3-forms/schemas/*.json)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, create_model

SCHEMAS = Path(__file__).parent / "schemas"


def param(
    default: Any,
    *,
    source: str,
    unit: str | None = None,
    advanced: bool = False,
    widget: str | None = None,
    file: dict[str, str] | None = None,
    h5: dict[str, str] | None = None,
    visible_if: dict[str, Any] | None = None,
    via_kwargs: bool = False,
    help: str | None = None,
    **constraints: Any,
) -> Any:
    """One ModuleSpec field: pydantic Field + the x-* vocabulary. `...` default means required."""
    extra: dict[str, Any] = {"x-source": source}
    if unit:
        extra["x-unit"] = unit
    if advanced:
        extra["x-advanced"] = True
    if widget:
        extra["x-widget"] = widget  # "file" | "h5key"
    if file:
        extra["x-file"] = file  # {"role": "DATA|PRIOR|POST", "direction": "in|out"}
    if h5:
        extra["x-h5"] = h5  # {"file_field": "<field holding the h5 path>", "pattern": "/M{i}"}
    if visible_if:
        extra["x-visible-if"] = visible_if  # {"field": "...", "in": [...]}
    if via_kwargs:
        extra["x-via-kwargs"] = True  # option only reachable through **kwargs in the library
    return Field(default, description=help, json_schema_extra=extra, **constraints)


# ---------------------------------------------------------------------------------------------
# Cross-field rules: data, not code. Kinds: "le" (a <= b), "lt" (a < b).
# ---------------------------------------------------------------------------------------------
class Rule(BaseModel):
    id: str
    kind: Literal["le", "lt"]
    fields: tuple[str, str]
    message: str


def check_rules(values: dict[str, Any], rules: list[Rule]) -> dict[str, list[str]]:
    """Backend evaluation of the same `x-rules` the UI evaluates. Returns {field: [messages]}."""
    errors: dict[str, list[str]] = {}
    for rule in rules:
        a, b = (values.get(f) for f in rule.fields)
        if a is None or b is None:
            continue
        ok = a <= b if rule.kind == "le" else a < b
        if not ok:
            errors.setdefault(rule.fields[1], []).append(rule.message)
    return errors


class ModuleSpec(BaseModel):
    """What the backend serves per module: the params schema, rules, and provenance."""

    id: str
    title: str
    source: str
    params_schema: dict[str, Any]
    rules: list[Rule]


def build(
    module_id: str, title: str, source: str, model: type[BaseModel], rules: list[Rule]
) -> dict[str, Any]:
    schema = model.model_json_schema()
    schema["title"] = title
    for name, prop in schema["properties"].items():
        prop["title"] = name  # library terminology: the label is the argument name
        # Vocabulary: no anyOf-with-null. A nullable field is its non-null type + "x-nullable".
        branches = prop.pop("anyOf", None)
        if branches is not None:
            non_null = [b for b in branches if b.get("type") != "null"]
            assert len(non_null) == 1, name
            prop.update(non_null[0])
            prop["x-nullable"] = True
        # Vocabulary: multi-choice = array of enum, uniqueItems (every renderer has a native widget).
        if prop.get("type") == "array" and "enum" in prop.get("items", {}):
            prop["uniqueItems"] = True
    schema["x-source"] = source
    schema["x-rules"] = [r.model_dump(mode="json") for r in rules]
    return schema


# ---------------------------------------------------------------------------------------------
# 1. integrate.prior_model_layered(...)
# ---------------------------------------------------------------------------------------------
S1 = "integrate.prior_model_layered"
PriorLayered = create_model(
    "PriorLayered",
    lay_dist=(
        Literal["uniform", "chi2"],
        param("uniform", source=f"{S1}(lay_dist)", help="Distribution of the number of layers."),
    ),
    dz=(float, param(1, source=f"{S1}(dz)", unit="m", gt=0, help="Depth discretization step.")),
    z_max=(float, param(90, source=f"{S1}(z_max)", unit="m", gt=0, help="Maximum depth.")),
    NLAY_min=(int, param(3, source=f"{S1}(NLAY_min)", ge=1, help="Minimum number of layers.")),
    NLAY_max=(int, param(6, source=f"{S1}(NLAY_max)", ge=1, help="Maximum number of layers.")),
    NLAY_deg=(
        int,
        param(
            6,
            source=f"{S1}(NLAY_deg)",
            ge=1,
            visible_if={"field": "lay_dist", "in": ["chi2"]},
            help="Degrees of freedom of the chi-square layer-count distribution.",
        ),
    ),
    RHO_dist=(
        Literal["log-uniform", "uniform", "normal", "lognormal"],
        param(
            "log-uniform",
            source=f"{S1}(RHO_dist)",
            help="Distribution of resistivity within each layer.",
        ),
    ),
    RHO_min=(
        float,
        param(0.1, source=f"{S1}(RHO_min)", unit="Ω·m", gt=0, help="Minimum resistivity."),
    ),
    RHO_max=(
        float,
        param(5000, source=f"{S1}(RHO_max)", unit="Ω·m", gt=0, help="Maximum resistivity."),
    ),
    RHO_mean=(
        float,
        param(
            100,
            source=f"{S1}(RHO_mean)",
            unit="Ω·m",
            gt=0,
            visible_if={"field": "RHO_dist", "in": ["normal", "lognormal"]},
            help="Mean resistivity (normal and lognormal only).",
        ),
    ),
    RHO_std=(
        float,
        param(
            80,
            source=f"{S1}(RHO_std)",
            unit="Ω·m",
            gt=0,
            visible_if={"field": "RHO_dist", "in": ["normal", "lognormal"]},
            help="Standard deviation of resistivity (normal and lognormal only).",
        ),
    ),
    N=(int, param(100000, source=f"{S1}(N)", gt=0, help="Number of prior models to generate.")),
    save_sparse=(
        bool,
        param(
            True,
            source=f"{S1}(save_sparse)",
            advanced=True,
            help="Also save the sparse (depth, resistivity) representation.",
        ),
    ),
    RHO_threshold=(
        float,
        param(
            0.001,
            source=f"{S1}(RHO_threshold)",
            unit="Ω·m",
            gt=0,
            advanced=True,
            help="Values below this are clamped to it.",
        ),
    ),
    f_prior_h5=(
        str,
        param(
            "",
            source=f"{S1}(f_prior_h5)",
            via_kwargs=True,
            advanced=True,
            widget="file",
            file={"role": "PRIOR", "direction": "out"},
            help="Output PRIOR.h5 path; empty = the library generates a name.",
        ),
    ),
    compression=(
        str | None,
        param(
            None,
            source=f"{S1}(compression)",
            via_kwargs=True,
            advanced=True,
            help="h5py compression filter, if any.",
        ),
    ),
)
PRIOR_RULES = [
    Rule(
        id="nlay-order",
        kind="le",
        fields=("NLAY_min", "NLAY_max"),
        message="NLAY_max must be at least NLAY_min (the library silently raises it).",
    ),
    Rule(
        id="rho-order",
        kind="lt",
        fields=("RHO_min", "RHO_max"),
        message="RHO_max must be greater than RHO_min.",
    ),
    Rule(id="dz-zmax", kind="lt", fields=("dz", "z_max"), message="z_max must be greater than dz."),
]

# ---------------------------------------------------------------------------------------------
# 2. integrate.integrate_rejection(...)  (callables progress_callback / console_progress are not
#    form fields; the job runner supplies them)
# ---------------------------------------------------------------------------------------------
S2 = "integrate.integrate_rejection"
Rejection = create_model(
    "Rejection",
    f_prior_h5=(
        str,
        param(
            ...,
            source=f"{S2}(f_prior_h5)",
            widget="file",
            file={"role": "PRIOR", "direction": "in"},
            help="PRIOR.h5 with prior models and data samples.",
        ),
    ),
    f_data_h5=(
        str,
        param(
            ...,
            source=f"{S2}(f_data_h5)",
            widget="file",
            file={"role": "DATA", "direction": "in"},
            help="DATA.h5 with the observed data.",
        ),
    ),
    f_post_h5=(
        str,
        param(
            "",
            source=f"{S2}(f_post_h5)",
            widget="file",
            file={"role": "POST", "direction": "out"},
            help="Output POST.h5; empty = derived from the prior file name.",
        ),
    ),
    N_use=(
        int,
        param(
            100000000000,
            source=f"{S2}(N_use)",
            gt=0,
            help="Maximum number of prior samples to use.",
        ),
    ),
    nr=(
        int,
        param(1000, source=f"{S2}(nr)", ge=1, help="Posterior samples retained per data point."),
    ),
    autoT=(
        Literal[1, 0],
        param(1, source=f"{S2}(autoT)", help="Automatic temperature estimation (1 on, 0 off)."),
    ),
    T_base=(
        float,
        param(
            1,
            source=f"{S2}(T_base)",
            gt=0,
            visible_if={"field": "autoT", "in": [0]},
            help="Base temperature when autoT is 0.",
        ),
    ),
    T_N_above=(
        int | None,
        param(
            None,
            source=f"{S2}(T_N_above)",
            ge=1,
            advanced=True,
            visible_if={"field": "autoT", "in": [1]},
            help="Top samples used to estimate the temperature (library default 10).",
        ),
    ),
    T_P_acc_level=(
        float | None,
        param(
            None,
            source=f"{S2}(T_P_acc_level)",
            gt=0,
            lt=1,
            advanced=True,
            visible_if={"field": "autoT", "in": [1]},
            help="Target acceptance probability (library default 0.2).",
        ),
    ),
    use_N_best=(
        int,
        param(
            0,
            source=f"{S2}(use_N_best)",
            ge=0,
            advanced=True,
            help="Use only the N best-fitting samples (0 = disabled).",
        ),
    ),
    id_use=(
        list[int],
        param(
            [], source=f"{S2}(id_use)", advanced=True, help="Data identifiers to use; empty = all."
        ),
    ),
    id_prior=(
        int | None,
        param(
            None,
            source=f"{S2}(id_prior)",
            advanced=True,
            ge=1,
            help="Override which prior dataset each observed dataset is compared against.",
        ),
    ),
    ip_range=(
        list[int],
        param(
            [],
            source=f"{S2}(ip_range)",
            advanced=True,
            help="Data point indices to invert; empty = all.",
        ),
    ),
    parallel=(
        bool,
        param(
            True,
            source=f"{S2}(parallel)",
            advanced=True,
            help="Use multiprocessing where the environment supports it.",
        ),
    ),
    Ncpu=(
        int,
        param(
            0, source=f"{S2}(Ncpu)", ge=0, advanced=True, help="CPU cores to use; 0 = automatic."
        ),
    ),
    Nchunks=(
        int,
        param(
            0,
            source=f"{S2}(Nchunks)",
            ge=0,
            advanced=True,
            help="Chunks for parallel processing; 0 = automatic.",
        ),
    ),
    backend=(
        Literal["numpy", "jax"] | None,
        param(
            None,
            source=f"{S2}(backend)",
            advanced=True,
            help="Computation backend; empty = REJECTION_BACKEND env, else numpy.",
        ),
    ),
    Nbatch=(
        int,
        param(
            64,
            source=f"{S2}(Nbatch)",
            via_kwargs=True,
            ge=1,
            advanced=True,
            visible_if={"field": "backend", "in": ["jax"]},
            help="Batch size for backend jax.",
        ),
    ),
    normalize_likelihood=(
        bool,
        param(
            True,
            source=f"{S2}(normalize_likelihood)",
            via_kwargs=True,
            advanced=True,
            help="Include the full Gaussian normalization constant.",
        ),
    ),
)
REJECTION_RULES: list[
    Rule
] = []  # the only rule is single-field (N_use > 0), carried by exclusiveMinimum

# ---------------------------------------------------------------------------------------------
# 3. integrate.integrate_plot.plot_profile(...)
# ---------------------------------------------------------------------------------------------
S3 = "integrate.integrate_plot.plot_profile"
PlotProfile = create_model(
    "PlotProfile",
    f_post_h5=(
        str,
        param(
            ...,
            source=f"{S3}(f_post_h5)",
            widget="file",
            file={"role": "POST", "direction": "in"},
            help="POST.h5 with posterior sampling results.",
        ),
    ),
    im=(
        int,
        param(
            0,
            source=f"{S3}(im)",
            ge=0,
            widget="h5key",
            h5={"file_field": "f_post_h5", "pattern": "/M{i}"},
            help="Model to plot (/M{i} of the prior); 0 = all models.",
        ),
    ),
    i1=(int, param(1, source=f"{S3}(i1)", ge=1, help="First data point (1-based).")),
    i2=(int, param(1000000000, source=f"{S3}(i2)", ge=1, help="Last data point (1-based).")),
    xaxis=(
        Literal["index", "id", "x", "y"],
        param("index", source=f"{S3}(xaxis)", help="What the profile x-axis shows."),
    ),
    panels=(
        list[Literal["value", "std", "stats", "mode", "entropy", "realization"]] | None,
        param(
            None,
            source=f"{S3}(panels)",
            advanced=True,
            help="Panels to show; empty = all (valid names depend on the model type).",
        ),
    ),
    ii=(
        list[int],
        param(
            [],
            source=f"{S3}(ii)",
            advanced=True,
            help="Explicit data point indices; overrides i1 and i2.",
        ),
    ),
    gap_threshold=(
        float | None,
        param(
            None,
            source=f"{S3}(gap_threshold)",
            unit="m",
            gt=0,
            advanced=True,
            help="Distance above which the section is made transparent.",
        ),
    ),
    alpha=(
        float | None,
        param(
            None,
            source=f"{S3}(alpha)",
            via_kwargs=True,
            ge=0,
            le=1,
            advanced=True,
            help="Uncertainty-based transparency of the main panel (0 to 1).",
        ),
    ),
    title=(
        str,
        param("", source=f"{S3}(title)", via_kwargs=True, advanced=True, help="Figure title."),
    ),
    seed=(
        int | None,
        param(
            None,
            source=f"{S3}(seed)",
            via_kwargs=True,
            advanced=True,
            help="Seed of the realization panel.",
        ),
    ),
    hardcopy=(
        bool,
        param(
            False,
            source=f"{S3}(hardcopy)",
            via_kwargs=True,
            advanced=True,
            help="Write a PNG instead of showing the figure.",
        ),
    ),
    f_png=(
        str,
        param(
            "",
            source=f"{S3}(f_png)",
            via_kwargs=True,
            advanced=True,
            widget="file",
            file={"role": "FIGURE", "direction": "out"},
            visible_if={"field": "hardcopy", "in": [True]},
            help="Output PNG file name.",
        ),
    ),
    bhole_max_dist=(
        float,
        param(
            200,
            source=f"{S3}(bhole_max_dist)",
            via_kwargs=True,
            unit="m",
            gt=0,
            advanced=True,
            help="Borehole overlay: maximum distance.",
        ),
    ),
    bhole_width=(
        int,
        param(
            10,
            source=f"{S3}(bhole_width)",
            via_kwargs=True,
            unit="px",
            ge=1,
            advanced=True,
            help="Borehole overlay: column width.",
        ),
    ),
)
PLOT_RULES = [
    Rule(id="i-order", kind="le", fields=("i1", "i2"), message="i2 must be at least i1."),
]

SPECS = {
    "prior_model_layered": build("prior", "Layered prior", S1, PriorLayered, PRIOR_RULES),
    "integrate_rejection": build("inversion", "Rejection sampling", S2, Rejection, REJECTION_RULES),
    "plot_profile": build("plot", "Plot profile", S3, PlotProfile, PLOT_RULES),
}


def main() -> None:
    SCHEMAS.mkdir(exist_ok=True)
    for name, schema in SPECS.items():
        (SCHEMAS / f"{name}.json").write_text(
            json.dumps(schema, indent=2, ensure_ascii=False) + "\n"
        )
        props = schema["properties"]
        print(
            f"{name}: {len(props)} fields, "
            f"{sum(1 for p in props.values() if p.get('x-advanced'))} advanced, "
            f"{sum(1 for p in props.values() if p.get('x-via-kwargs'))} via kwargs, "
            f"{len(schema['x-rules'])} rules"
        )
    # backend-side rule check demo
    bad = check_rules(
        {"NLAY_min": 5, "NLAY_max": 3, "RHO_min": 1, "RHO_max": 10, "dz": 1, "z_max": 90},
        PRIOR_RULES,
    )
    print("check_rules demo:", bad)
    # pydantic validation demo (single-field rule N_use > 0)
    try:
        Rejection(f_prior_h5="p.h5", f_data_h5="d.h5", N_use=0)
    except Exception as e:  # noqa: BLE001
        print("N_use=0 rejected:", str(e).splitlines()[1:3])


if __name__ == "__main__":
    main()
