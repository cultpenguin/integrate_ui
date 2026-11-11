"""The generic prior `ModuleSpec`s against the parity inventory (`docs/parity/modules/prior-generic.md`) and the
ADR-0006 vocabulary; the shared rule vectors; the spec routes. No library run here.
"""

import json
from collections import Counter
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.modules import get_module, module_ids
from integrate_ui.modules.spec import check_params, format_number

VECTORS = Path(__file__).with_name("module_rule_vectors.json")
GENERATORS = [
    "prior_model_layered",
    "prior_model_smooth",
    "prior_model_blocky",
    "prior_model_sharp",
]
OHMM = "Ω·m"

# (type, default, range, unit, visible-if, advanced, via kwargs) per field, from inventory §4 and §6, design §2
LAYERED = {
    "lay_dist": ("string", "uniform", {}, None, None, False, False),
    "NLAY_min": ("integer", 3, {"minimum": 1}, None, ("lay_dist", ["uniform"]), False, False),
    "NLAY_max": ("integer", 6, {"minimum": 1}, None, ("lay_dist", ["uniform"]), False, False),
    "NLAY_deg": ("number", 6, {"exclusiveMinimum": 0}, None, ("lay_dist", ["chi2"]), False, False),
    "save_sparse": ("boolean", True, {}, None, None, True, False),
    "z_max": ("number", 90, {"exclusiveMinimum": 0}, "m", None, False, False),
    "dz": ("number", 1, {"exclusiveMinimum": 0}, "m", None, True, False),
    "RHO_dist": ("string", "log-uniform", {}, None, None, False, False),
    "RHO_min": ("number", 0.1, {"exclusiveMinimum": 0}, OHMM, None, False, False),
    "RHO_max": ("number", 5000, {"exclusiveMinimum": 0}, OHMM, None, False, False),
    "RHO_mean": (
        "number",
        100,
        {"exclusiveMinimum": 0},
        OHMM,
        ("RHO_dist", ["normal", "lognormal"]),
        False,
        False,
    ),
    "RHO_std": (
        "number",
        80,
        {"minimum": 0},
        OHMM,
        ("RHO_dist", ["normal", "lognormal"]),
        False,
        False,
    ),
    "RHO_threshold": ("number", 0.001, {"exclusiveMinimum": 0}, OHMM, None, True, False),
    "N": ("integer", 100000, {"minimum": 1, "maximum": 2_000_000}, None, None, False, False),
}
SMOOTH_COMMON = {
    "nlayers": ("integer", 30, {"minimum": 1}, None, None, False),
    "p": ("number", 2, {"exclusiveMinimum": 0}, None, None, True),
    "z1": ("number", 0, {"minimum": 0}, "m", None, True),
    "z_max": ("number", 100, {"exclusiveMinimum": 0}, "m", None, False),
    "dz": ("number", 1, {"exclusiveMinimum": 0}, "m", None, True),
    "RHO_min": ("number", 1, {"exclusiveMinimum": 0}, OHMM, None, False),
    "RHO_max": ("number", 300, {"exclusiveMinimum": 0}, OHMM, None, False),
    "RHO_threshold": ("number", 0.001, {"exclusiveMinimum": 0}, OHMM, None, True),
    "N": ("integer", 100000, {"minimum": 1, "maximum": 2_000_000}, None, None, False),
}
SMOOTH = {
    **SMOOTH_COMMON,
    "RHO_dist": ("string", "lognormal", {}, None, None, False),
    "corr_length": ("number", 15.0, {}, "m", None, False),
    "sigma_logrho": ("number", 0.25, {"minimum": 0}, "ln(Ω·m)", ("RHO_dist", ["lognormal"]), False),
    "RHO_ref": ("number", 100.0, {"exclusiveMinimum": 0}, OHMM, ("RHO_dist", ["lognormal"]), False),
}
BLOCKY = {
    **SMOOTH_COMMON,
    "blocky_scale": ("number", 0.25, {"minimum": 0}, "ln(Ω·m)", None, False),
}  # no RHO_ref and no RHO_dist: L1 reads neither (inventory C10)
SHARP = {
    **{k: v for k, v in SMOOTH_COMMON.items() if k not in ("nlayers", "p")},
    "RHO_dist": ("string", "log-uniform", {}, None, None, False),
    "RHO_mean": (
        "number",
        180,
        {"exclusiveMinimum": 0},
        OHMM,
        ("RHO_dist", ["normal", "lognormal"]),
        False,
    ),
    "RHO_std": ("number", 80, {"minimum": 0}, OHMM, ("RHO_dist", ["normal", "lognormal"]), False),
    "n_jumps_mean": ("number", 3.0, {"minimum": 0}, None, None, False),
}
ENUMS = {
    ("prior_model_layered", "lay_dist"): ["uniform", "chi2"],
    # the docstrings' spelling 'lognormal' only (the alias 'log-normal' is not offered); L2 rejects 'normal'
    ("prior_model_layered", "RHO_dist"): ["log-uniform", "uniform", "normal", "lognormal"],
    ("prior_model_smooth", "RHO_dist"): ["lognormal", "log-uniform", "uniform"],
    ("prior_model_sharp", "RHO_dist"): ["log-uniform", "uniform", "normal", "lognormal"],
}
APP_AND_KWARGS = {"output", "compression", "compression_opts", "seed"}
GROUP_ORDER = ["Layers", "Depth grid", "Resistivity", "Regularization", "Size and output"]


def _expected(module: str) -> dict[str, tuple]:
    if module == "prior_model_layered":
        return {k: (*v[:6], v[6]) for k, v in LAYERED.items()}
    table = {"prior_model_smooth": SMOOTH, "prior_model_blocky": BLOCKY, "prior_model_sharp": SHARP}
    wrapper = module != "prior_model_smooth"  # blocky and sharp take **kwargs only
    return {k: (*v, wrapper) for k, v in table[module].items()}


@pytest.mark.parametrize("module", GENERATORS)
def test_the_spec_follows_the_inventory(module: str):
    _, spec = get_module(module)
    schema = spec.params_schema
    props = schema["properties"]
    expected = _expected(module)
    assert set(props) == set(expected) | APP_AND_KWARGS
    for name, (kind, default, ranges, unit, visible_if, advanced, kw) in expected.items():
        prop = props[name]
        assert prop["type"] == kind, name
        assert prop["default"] == default and type(prop["default"]) is type(default), name
        for key in ("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"):
            assert prop.get(key) == ranges.get(key), (name, key)
        assert prop.get("x-unit") == unit, name
        assert prop.get("x-visible-if") == (
            None if visible_if is None else {"field": visible_if[0], "in": visible_if[1]}
        ), name
        assert prop.get("x-advanced", False) is advanced, name
        assert prop.get("x-via-kwargs", False) is kw, name
        assert prop["title"] == name
        assert prop["x-source"] == f"integrate.{module}({name})"
        assert prop["description"] and "\n" not in prop["description"]
        assert "anyOf" not in prop and "x-nullable" not in prop
    for (owner, name), values in ENUMS.items():
        if owner == module:
            assert props[name]["enum"] == values
    # the kwargs-only options and the app fields
    assert props["compression"]["enum"] == ["gzip", "lzf"]
    assert props["compression"]["x-nullable"] and props["compression"]["x-via-kwargs"]
    assert props["compression_opts"]["x-visible-if"] == {"field": "compression", "in": ["gzip"]}
    assert (props["compression_opts"]["minimum"], props["compression_opts"]["maximum"]) == (1, 9)
    for name in ("seed", "output"):
        assert props[name]["x-app"] and props[name]["x-nullable"] and "x-source" not in props[name]
        assert props[name]["description"].startswith("Set by integrate-ui, not a library argument.")
    assert (props["seed"]["minimum"], props["seed"]["maximum"]) == (0, 2**32 - 1)
    assert props["seed"]["x-advanced"] and props["seed"]["type"] == "integer"
    assert props["output"]["x-widget"] == "file"
    assert props["output"]["x-file"] == {"role": "PRIOR", "direction": "out"}
    # never in the form
    for name in ("showInfo", "progress_callback", "regularization", "f_prior_h5"):
        assert name not in props
    # groups in the design's order, each group's fields together
    groups = [p["x-group"] for p in props.values()]
    order = [g for i, g in enumerate(groups) if i == 0 or groups[i - 1] != g]
    assert order == [g for g in GROUP_ORDER if g in groups]
    # root vocabulary: one place for the rules (ADR-0006 amendment)
    assert "x-rules" not in schema and schema["additionalProperties"] is False
    assert schema["x-source"] == spec.source == f"integrate.{module}"
    assert schema["x-preview"] == {
        "job": "module_preview",
        "params": {"N": 1000},
        "figure": "integrate.integrate_plot.plot_prior_stats",
    }
    assert "required" not in schema
    assert spec.output_role == "PRIOR" and spec.group == "prior"


def test_rules_per_generator():
    def rules(module: str) -> set[tuple[str, str, str]]:
        return {(r.kind, *r.fields) for r in get_module(module)[1].rules}

    common = {("lt", "RHO_min", "RHO_max"), ("lt", "dz", "z_max")}
    assert rules("prior_model_layered") == common | {("le", "NLAY_min", "NLAY_max")}
    for module in GENERATORS[1:]:
        assert rules(module) == common | {("lt", "z1", "z_max")}


def test_only_the_four_offered_generators_and_the_rejection_sampler():
    # workbench and workbench_direct are left out (ADR-0014); integrate_rejection (ADR-0015) comes last
    assert module_ids() == [*GENERATORS, "integrate_rejection"]


@pytest.mark.parametrize("module", GENERATORS)
def test_presets_are_valid_and_never_set_n_seed_or_output(module: str):
    _, spec = get_module(module)
    presets = spec.params_schema["x-presets"]
    assert presets
    for preset in presets:
        assert not {"N", "seed", "output"} & set(preset["values"])
        assert preset["from"].startswith("examples/") and ":" in preset["from"]
        assert check_params(spec, preset["values"]).errors == []
    assert len({p["id"] for p in presets}) == len(presets)
    if module == "prior_model_layered":
        assert len(presets) == 14  # 11 example presets + integrate_priors.py lines 76, 93, 110
        assert all("Merge" not in p["title"] for p in presets)
        esbjerg = next(p for p in presets if p["id"] == "esbjerg")
        assert esbjerg["from"] == "examples/gallery/90_other/integrate_esbjerg.py:51"
        assert esbjerg["values"]["NLAY_max"] == 8 and esbjerg["n"] == 50_000


def test_the_changes_of_the_db571a7_pin():
    """Inventory §0.2: layered offers 'lognormal', blocky has no RHO_ref, the integrate_priors.py lines moved."""
    props = {m: get_module(m)[1].params_schema["properties"] for m in GENERATORS}
    assert "lognormal" in props["prior_model_layered"]["RHO_dist"]["enum"]
    assert "alias 'log-normal'" in props["prior_model_layered"]["RHO_dist"]["description"]
    for module in GENERATORS:
        assert "log-normal" not in props[module].get("RHO_dist", {}).get("enum", [])
    assert "normal" not in props["prior_model_smooth"]["RHO_dist"]["enum"]
    assert "RHO_ref" not in props["prior_model_blocky"]
    assert props["prior_model_smooth"]["RHO_ref"]["description"].endswith(
        "for the L2 prior with RHO_dist='lognormal'."
    )
    for name in ("RHO_min", "RHO_max"):
        hint = "The top layer is drawn log-uniform on [RHO_min, RHO_max]."
        assert props["prior_model_blocky"][name]["description"].endswith(hint)
        assert hint not in props["prior_model_smooth"][name]["description"]
    _, blocky = get_module("prior_model_blocky")
    assert check_params(blocky, {"RHO_ref": 100.0}).errors[0].message == "Unknown parameter."
    sources = {
        p["id"]: p["from"]
        for m in GENERATORS
        for p in get_module(m)[1].params_schema["x-presets"]
        if p["from"].startswith("examples/gallery/90_other/integrate_priors.py")
    }
    script = "examples/gallery/90_other/integrate_priors.py"
    assert sources == {
        "priors-uniform-log-uniform": f"{script}:76",
        "priors-chi2-uniform": f"{script}:93",
        "priors-uniform-normal": f"{script}:110",
        "priors-smooth": f"{script}:142",
        "priors-blocky": f"{script}:159",
        "priors-sharp": f"{script}:174",
    }


def test_the_shared_rule_vectors():
    document = json.loads(VECTORS.read_text())
    assert len(document["vectors"]) >= 30
    for vector in document["vectors"]:
        _, spec = get_module(vector["module"])
        check = check_params(spec, vector["values"])
        assert check.sent == vector["sent"], vector["name"]
        assert list(check.sent) == list(vector["sent"]), vector["name"]  # schema order
        got = Counter((e.field, e.message) for e in check.errors)
        want = Counter((e["field"], e["message"]) for e in vector["errors"])
        assert got == want, vector["name"]


def test_number_format_of_messages():
    assert format_number(2_000_000) == "2,000,000"
    assert format_number(4294967295) == "4,294,967,295"
    assert format_number(100.0) == "100"
    assert format_number(0.001) == "0.001"
    assert format_number(1000.5) == "1,000.5"


# -- routes -----------------------------------------------------------------------------------------------


@pytest.fixture
def client(make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]) -> TestClient:
    return make_client(make_app())


def test_list_and_get_the_specs(client: TestClient):
    listed = client.get("/api/modules")
    assert listed.status_code == 200 and listed.headers["cache-control"] == "no-store"
    listed_ids = [m["id"] for m in listed.json()["modules"]]
    assert listed_ids == [*GENERATORS, "integrate_rejection"]
    assert [m["group"] for m in listed.json()["modules"]] == ["prior"] * 4 + ["inversion"]
    for module in listed_ids:
        response = client.get(f"/api/modules/{module}")
        assert response.status_code == 200
        assert response.json() == json.loads(get_module(module)[1].model_dump_json())
    assert client.get("/api/modules/prior_model_workbench").json() == {"detail": "not found"}
    assert client.get("/api/modules/prior_model_workbench").status_code == 404
    assert client.get("/api/modules/Bad-Id").status_code == 422


def test_the_spec_schema_is_in_the_contract(client: TestClient):
    schemas = client.get("/api/openapi.json").json()["components"]["schemas"]
    for name in ("ModuleSpec", "ModuleRule", "ModuleList", "ModuleValidation", "ModuleCallText"):
        assert name in schemas
    kinds = schemas["JobStatus"]["properties"]["kind"]["enum"]
    assert {"module", "module_preview"} <= set(kinds)
