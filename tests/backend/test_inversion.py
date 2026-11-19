"""The rejection sampler module (ADR-0015): spec vs the parity inventory, the cross-file facts, the call text, the
preview, the run (one POST that opens in Explore, `_sub{n}` naming, provenance == Copy as Python, seed
repeatability of the repeatable mode), backend resolution, cancel (no file, no staging, no shared memory).

Real library runs use the tiny synthetic DATA and PRIOR of `inversion_fixtures.py` (tens of kB in pytest's temp
folder; nothing committed). The recorder fixture of `test_explore_api` (no tmp path, library text or traceback in
any response) is active.
"""

import hashlib
import json
import os
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import module_worker
from integrate_ui.jobs import module_jobs
from integrate_ui.modules import get_module, inversion_rejection
from integrate_ui.modules.inversion_rejection import (
    CORRELATION_NOTE,
    JAX_IMPORT,
    Soundings,
    default_output,
    preview_soundings,
    resolve_backend,
    start_method,
)
from integrate_ui.modules.spec import check_params
from integrate_ui.project.module_outputs import STAGING
from inversion_fixtures import NDP, make_data, make_prior
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    no_secret_in_any_response,
)

MakeApp = Callable[..., FastAPI]
MakeClient = Callable[..., TestClient]
JSON = {"content-type": "application/json"}
INVALID = {"detail": "invalid request"}
UNIX = hasattr(os, "geteuid")
FILES = {"f_data_h5": "DATA.h5", "f_prior_h5": "PRIOR.h5"}
SMALL = {**FILES, "nr": 50, "seed": 4242}
NAME = "POST_PRIOR_Nu3000_aT1.h5"
INVENTORY = Path(__file__).parents[2] / "docs/parity/modules/inversion-rejection.md"


def tree(root: Path) -> dict[str, str]:
    return {
        p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(root.rglob("*"))
        if p.is_file() and not p.is_symlink()
    }


def entries(root: Path) -> set[str]:
    return {p.relative_to(root).as_posix() for p in root.rglob("*")}


def wait(client: TestClient, job_id: str, timeout: float = 180.0) -> dict:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        status = client.get(f"/api/jobs/{job_id}").json()
        if status["state"] in ("done", "failed", "cancelled"):
            return status
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


def until(condition: Callable[[], bool], timeout: float = 30.0) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if condition():
            return
        time.sleep(0.05)
    raise AssertionError("condition not met")


def run(client: TestClient, params: dict, output: str | None = None):
    body: dict = {"kind": "module", "module": "integrate_rejection", "params": params}
    if output is not None:
        body["output"] = output
    return client.post("/api/jobs", json=body)


def preview(client: TestClient, params: dict, focus: int | None = None):
    body: dict = {"kind": "module_preview", "module": "integrate_rejection", "params": params}
    if focus is not None:
        body["focus"] = focus
    return client.post("/api/jobs", json=body)


@pytest.fixture
def numpy_backend(monkeypatch: pytest.MonkeyPatch) -> None:
    """jax "not installed" for the server (the worker gets `backend='numpy'` explicitly)."""
    monkeypatch.setattr(inversion_rejection, "jax_installed", lambda: False)


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    path = tmp_path / "project"
    path.mkdir()
    make_prior(path / "PRIOR.h5")
    make_data(path / "DATA.h5", path / "PRIOR.h5")
    make_prior(path / "PRIOR_noD.h5", n=200, forward=False)
    (path / "notes.txt").write_text("a user file")
    return path


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path):
    def make(**kwargs: object) -> tuple[FastAPI, TestClient]:
        app = make_app(**kwargs)
        client = make_client(app)
        assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
        return app, client

    return make


# -- the spec ----------------------------------------------------------------------------------------------

# (type, default, range, visible-if, advanced, via kwargs, app) per field: inventory §4.1, §4.2, §6; ADR-0015
FIELDS = {
    "f_data_h5": ("string", None, {}, None, False, False, False),
    "f_prior_h5": ("string", None, {}, None, False, False, False),
    "id_use": ("array", None, {}, None, False, False, False),
    "ip_range": ("array", None, {}, None, False, False, False),
    "N_use": ("integer", None, {"minimum": 1}, None, False, False, False),
    "nr": ("integer", 1000, {"minimum": 1}, None, False, False, False),
    "per_type_T": ("boolean", False, {}, None, False, False, True),
    "autoT": ("integer", 1, {}, ("per_type_T", [False]), False, False, False),
    "T_base": ("number", 1, {"exclusiveMinimum": 0}, ("autoT", [0]), False, False, False),
    "autoT_types": ("array", None, {}, ("per_type_T", [True]), False, False, False),
    "T_base_types": ("array", None, {}, ("per_type_T", [True]), False, False, False),
    "T_N_above": ("integer", None, {"minimum": 1}, None, True, False, False),
    "T_P_acc_level": (
        "number",
        None,
        {"exclusiveMinimum": 0, "exclusiveMaximum": 1},
        None,
        True,
        False,
        False,
    ),
    "repeatable": ("boolean", False, {}, None, True, False, True),
    "Ncpu": (
        "integer",
        None,
        {"minimum": 1, "maximum": 256},
        ("repeatable", [False]),
        True,
        False,
        False,
    ),
    "dtype": ("string", None, {}, None, True, True, False),
    "use_N_best": ("integer", 0, {"minimum": 0}, None, True, False, False),
    "Nbatch": ("integer", None, {"minimum": 1}, None, True, True, False),
    "normalize_likelihood": ("boolean", True, {}, None, True, True, False),
    "computeKL": ("boolean", False, {}, None, True, True, False),
    "seed": ("integer", None, {"minimum": 0, "maximum": 2**32 - 1}, None, True, False, True),
    "output": ("string", None, {}, None, False, False, True),
}
NEVER = (
    "progress_callback",
    "console_progress",
    "showInfo",
    "updatePostStat",
    "post_dir",
    "Nchunks",
    "parallel",
    "backend",
    "id_prior",
    "f_post_h5",
    "useRandomData",
    "usePrior",
    "Nproc",
    "N_cpu",
    "N_chunks",
)


def test_the_spec_follows_the_inventory_and_adr_0015():
    _, spec = get_module("integrate_rejection")
    schema = spec.params_schema
    props = schema["properties"]
    assert list(props) == list(FIELDS)
    for name, (kind, default, ranges, visible, advanced, kw, app) in FIELDS.items():
        prop = props[name]
        assert prop["type"] == kind, name
        assert prop.get("default") == default, name
        for key in ("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"):
            assert prop.get(key) == ranges.get(key), (name, key)
        assert prop.get("x-visible-if") == (
            None if visible is None else {"field": visible[0], "in": visible[1]}
        ), name
        assert prop.get("x-advanced", False) is advanced, name
        assert prop.get("x-via-kwargs", False) is kw, name
        assert prop.get("x-app", False) is app, name
        argument = {"autoT_types": "autoT", "T_base_types": "T_base"}.get(name, name)
        assert prop.get("x-source") == (
            None if app else f"integrate.integrate_rejection({argument})"
        )
        assert prop["description"] and "\n" not in prop["description"]
    for name in NEVER:
        assert name not in props
    # the vocabulary of the ADR-0006 amendment 2026-11-11
    assert props["id_use"]["x-widget"] == "data_types" and props["id_use"]["uniqueItems"] is True
    assert props["id_use"]["items"] == {"type": "integer", "minimum": 1, "maximum": 999}
    assert (
        props["ip_range"]["x-widget"] == "soundings" and props["ip_range"]["items"]["minimum"] == 0
    )
    for name, argument in (("autoT_types", "autoT"), ("T_base_types", "T_base")):
        assert props[name]["x-per-type"] == {"source": "data_types", "field": "id_use"}
        assert props[name]["x-argument"] == argument and props[name]["x-nullable"]
    assert props["autoT"]["enum"] == [1, 0] and props["autoT_types"]["items"]["enum"] == [1, 0]
    assert props["T_base_types"]["items"] == {"type": "number", "exclusiveMinimum": 0}
    assert props["f_data_h5"]["x-file"] == {"role": "DATA", "direction": "in"}
    assert props["f_prior_h5"]["x-file"] == {"role": "PRIOR", "direction": "in"}
    assert props["output"]["x-file"] == {"role": "POST", "direction": "out"}
    assert props["dtype"]["enum"] == ["float64", "float32"]
    assert schema["required"] == ["f_data_h5", "f_prior_h5"]
    assert schema["x-source"] == spec.source == "integrate.integrate_rejection"
    assert schema["x-preview"]["params"] == {"soundings": 5}
    assert schema["x-preview"]["figures"] == [
        "integrate.integrate_plot.plot_data_prior_post",
        "integrate.integrate_plot.plot_post_stats",
    ]
    assert spec.group == "inversion" and spec.output_role == "POST"
    assert [(r.kind, *r.fields) for r in spec.rules] == [("lt", "T_N_above", "N_use")]
    assert spec.description == "Perform probabilistic inversion using rejection sampling."
    groups = [p["x-group"] for p in props.values()]
    order = [g for i, g in enumerate(groups) if i == 0 or groups[i - 1] != g]
    assert order == [
        "Inputs",
        "Data types",
        "Soundings",
        "Sampling",
        "Temperature",
        "Compute",
        "Output",
    ]
    # every library argument named in the spec is in the inventory's signature or kwargs tables
    text = INVENTORY.read_text()
    for name in inversion_rejection.LIBRARY_ARGUMENTS:
        assert f"| `{name}`" in text, name  # a table row of section 4.1 or 4.2


def test_presets_are_valid_and_never_set_files_types_soundings_seed_or_output():
    _, spec = get_module("integrate_rejection")
    presets = spec.params_schema["x-presets"]
    assert [p["id"] for p in presets] == [
        "getting-started",
        "workflow",
        "raw-material",
        "dual-data",
        "synthetic",
        "esbjerg",
    ]
    for preset in presets:
        assert not {"f_data_h5", "f_prior_h5", "id_use", "ip_range", "seed", "output"} & set(
            preset["values"]
        )
        assert preset["from"].startswith("examples/gallery/") and ":" in preset["from"]
        assert check_params(spec, {**FILES, **preset["values"]}).errors == []


def test_temperature_visibility_chains_and_per_type_lists():
    _, spec = get_module("integrate_rejection")
    one = check_params(spec, {**FILES, "autoT": 0, "T_base": 9})
    assert one.sent["autoT"] == 0 and one.sent["T_base"] == 9
    assert "autoT_types" in one.hidden and "T_base_types" in one.hidden
    # the switch hides autoT and, through it, T_base, even with autoT 0 left in the values
    per_type = check_params(
        spec,
        {
            **FILES,
            "per_type_T": True,
            "autoT": 0,
            "T_base": 9,
            "id_use": [1, 2],
            "autoT_types": [1, 0],
            "T_base_types": [1, 9],
        },
    )
    assert per_type.errors == []
    assert "autoT" not in per_type.sent and "T_base" not in per_type.sent
    assert per_type.sent["autoT_types"] == [1, 0] and per_type.sent["T_base_types"] == [1, 9]
    wrong = check_params(
        spec,
        {**FILES, "per_type_T": True, "id_use": [1, 2], "autoT_types": [1], "T_base_types": [0]},
    )
    assert {(e.field, e.message) for e in wrong.errors} == {
        ("autoT_types", "One value per data type in use (2)."),
        ("T_base_types", "Value 1: Must be greater than 0."),
    }
    arrays = check_params(
        spec, {**FILES, "id_use": [], "ip_range": [3, 3], "N_use": 5, "T_N_above": 5}
    )
    assert {(e.field, e.message) for e in arrays.errors} == {
        ("id_use", "Choose at least one."),
        ("ip_range", "Each value only once."),
        ("N_use", "N_use must be greater than T_N_above (5)."),
    }
    assert check_params(spec, {**FILES, "id_use": "1"}).errors[0].message == "Enter a list."
    assert check_params(spec, {**FILES, "ip_range": [1.5]}).errors[0].message == (
        "Value 1: Enter a whole number."
    )


def test_the_shared_vectors_of_the_inversion_spec():
    from collections import Counter

    document = json.loads(
        (Path(__file__).parent / "module_rule_vectors_inversion.json").read_text()
    )
    assert len(document["vectors"]) >= 10
    _, spec = get_module("integrate_rejection")
    for vector in document["vectors"]:
        assert vector["module"] == "integrate_rejection"
        check = check_params(spec, vector["values"])
        assert check.sent == vector["sent"], vector["name"]
        assert list(check.sent) == list(vector["sent"]), vector["name"]
        got = Counter((e.field, e.message) for e in check.errors)
        want = Counter((e["field"], e["message"]) for e in vector["errors"])
        assert got == want, vector["name"]


def test_soundings_text_names_and_preview_choice():
    s = Soundings([0, 1, 2, 5, 9, 10])
    assert repr(s) == "np.r_[0:3, 5, 9:11]" and s.runs() == [(0, 3), (5, 6), (9, 11)]
    assert s.short() == repr(s) and Soundings([4, 5]).short() == "np.r_[4:6]"
    assert Soundings(range(0, 200, 2)).short() == "np.r_[0, …] (100 soundings)"
    assert eval(repr(s), {"np": np}).tolist() == list(s)
    assert default_output("PRIOR.h5", 3000, 1, None) == "POST_PRIOR_Nu3000_aT1.h5"
    assert default_output("sub/PRIOR x.h5", 10, [1, 0], 12) == "POST_PRIOR_x_Nu10_aT1-0_sub12.h5"
    assert len(default_output("P" * 300 + ".h5", 1, 1, None)) <= 120
    assert preview_soundings(range(100), None) == [0, 25, 50, 74, 99]
    assert preview_soundings(range(100), 60) == [0, 25, 60, 74, 99]
    assert preview_soundings([3, 7, 9], 8) == [3, 7, 9]  # focus outside the subset: ignored
    assert preview_soundings(list(range(10, 20)), 13) == [10, 13, 14, 17, 19]


def test_backend_resolution_ignores_the_environment(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("REJECTION_BACKEND", "jax")
    monkeypatch.setattr(inversion_rejection, "jax_installed", lambda: False)
    assert resolve_backend() == "numpy"
    monkeypatch.setattr(inversion_rejection, "jax_installed", lambda: True)
    monkeypatch.setenv("REJECTION_BACKEND", "numpy")
    assert resolve_backend() == "jax"
    import importlib.util

    monkeypatch.undo()
    real = importlib.util.find_spec
    monkeypatch.setattr(
        importlib.util, "find_spec", lambda name, *a: None if name == "jax" else real(name, *a)
    )
    assert inversion_rejection.jax_installed() is False and resolve_backend() == "numpy"


# -- the cross-file facts -----------------------------------------------------------------------------------


def test_inputs_of_a_matching_pair(opened, folder: Path, numpy_backend):
    _, client = opened(read_only=True)
    response = client.get("/api/inversion/inputs", params={"data": "DATA.h5", "prior": "PRIOR.h5"})
    assert response.status_code == 200, response.text
    facts = response.json()
    assert response.headers["cache-control"] == "no-store"
    assert (facts["data"], facts["prior"], facts["n_soundings"], facts["prior_n"]) == (
        "DATA.h5",
        "PRIOR.h5",
        NDP,
        3000,
    )
    assert facts["forward"] == "ok" and facts["default_id_use"] == [1, 2]
    assert facts["prior_data_keys"] == ["D1", "D2"] and facts["prior_models"] == ["M1", "M2"]
    d1, d2 = facts["data_types"]
    assert d1 == {
        "id": 1,
        "key": "D1",
        "name": "TDEM",
        "noise_model": "gaussian",
        "noise": "d_std",
        "noise_text": "gaussian, d_std per value",
        "d_std_unused": False,
        "n_values": 6,
        "n_soundings_used": None,
        "id_prior": 1,
        "prior_key": "D1",
        "prior_values": 6,
        "usable": True,
        "reason": None,
    }
    assert (d2["n_values"], d2["prior_values"], d2["usable"]) == (1, 1, True)
    assert facts["prior_data_bytes"] == 3000 * 7 * 8
    assert facts["backend"] == "numpy" and facts["jax_installed"] is False
    assert facts["default_ncpu"] == min(os.cpu_count() or 1, 8) and facts["preview_soundings"] == 5


def test_inputs_without_forward_data_and_with_mismatches(opened, folder: Path):
    make_data(folder / "DATA_wide.h5", folder / "PRIOR.h5", d2_values=2, cd="3d")
    make_data(folder / "DATA_2d.h5", folder / "PRIOR.h5", cd="2d")
    with h5py.File(folder / "DATA_wide.h5", "a") as f:
        f["D3/d_obs"] = np.ones((NDP, 2))
        f["D3"].attrs["noise_model"] = "laplace"
        f["D4/d_obs"] = np.ones((NDP, 2))  # no noise_model
        f["D5/d_obs"] = np.ones((NDP, 2))
        f["D5"].attrs["noise_model"] = "gaussian"  # neither d_std nor Cd
    _, client = opened(read_only=True)
    no_forward = client.get(
        "/api/inversion/inputs", params={"data": "DATA.h5", "prior": "PRIOR_noD.h5"}
    ).json()
    assert no_forward["forward"] == "no_forward_data" and no_forward["prior_data_keys"] == []
    assert no_forward["default_id_use"] == [] and no_forward["prior_n"] == 200
    assert [t["reason"] for t in no_forward["data_types"]] == [
        "PRIOR has no /D1.",
        "PRIOR has no /D2.",
    ]
    alone = client.get("/api/inversion/inputs", params={"data": "DATA.h5"}).json()
    assert alone["forward"] == "no_prior" and alone["prior"] is None
    wide = client.get(
        "/api/inversion/inputs", params={"data": "DATA_wide.h5", "prior": "PRIOR.h5"}
    ).json()
    reasons = {t["key"]: (t["noise"], t["usable"], t["reason"]) for t in wide["data_types"]}
    assert reasons == {
        "D1": ("Cd_per_sounding", True, None),
        "D2": ("d_std", False, "PRIOR /D2 has 1 values, DATA /D2 has 2."),
        "D3": ("none", False, "Unknown noise_model: the library would skip this type silently."),
        "D4": (
            "none",
            False,
            "No noise_model attribute: the library would skip this type silently.",
        ),
        "D5": (
            "none",
            False,
            "Gaussian noise without d_std or Cd: the library cannot use this type.",
        ),
    }
    assert wide["default_id_use"] == [1] and wide["forward"] == "ok"
    shared = client.get("/api/inversion/inputs", params={"data": "DATA_2d.h5", "prior": "PRIOR.h5"})
    assert shared.json()["data_types"][0]["noise_text"] == "gaussian, Cd shared"
    # a PRIOR is not a DATA file; a missing file is the constant 404
    not_data = client.get("/api/inversion/inputs", params={"data": "PRIOR.h5"})
    assert (not_data.status_code, not_data.json()) == (
        409,
        {"detail": "not a data file with the needed arrays"},
    )
    missing = client.get("/api/inversion/inputs", params={"data": "nope.h5"})
    assert (missing.status_code, missing.json()) == (404, {"detail": "not found"})


# -- validate / call ----------------------------------------------------------------------------------------


def test_the_call_text_one_temperature_parallel_numpy(opened, folder: Path, numpy_backend):
    _, client = opened()
    call = client.post("/api/modules/integrate_rejection/call", json={"params": SMALL}).json()
    assert call["valid"], call
    ncpu = min(os.cpu_count() or 1, 8)
    assert call["output"] == NAME and call["free_output"] == NAME and not call["output_taken"]
    assert call["call_line"] == (
        "integrate.integrate_rejection(f_prior_h5='PRIOR.h5', f_data_h5='DATA.h5', id_use=[1, 2], "
        f"N_use=3000, nr=50, autoT=1, use_N_best=0, normalize_likelihood=True, computeKL=False, "
        f"backend='numpy', parallel=True, Ncpu={ncpu}, Nchunks={ncpu}, f_post_h5='{NAME}')"
    )
    assert call["python"].splitlines() == [
        "import numpy as np",
        "import integrate",
        "np.random.seed(4242)",
        call["call_line"],
    ]
    assert call["backend"] == "numpy" and call["n_soundings"] == NDP
    assert call["repeatable"] is (
        start_method() == "fork"
    )  # Linux: fork, same Ncpu; Windows: spawn
    assert call["notes"] == ([CORRELATION_NOTE] if ncpu > 1 else [])


def test_the_call_text_per_type_subset_repeatable_and_jax(
    opened, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    _, client = opened()
    monkeypatch.setattr(inversion_rejection, "jax_installed", lambda: False)
    params = {
        **SMALL,
        "per_type_T": True,
        "autoT_types": [1, 0],
        "T_base_types": [1, 9],
        "ip_range": [7, 3, 4, 5, 20],
        "repeatable": True,
        "N_use": 100_000,
        "T_N_above": 50,
        "dtype": "float32",
    }
    call = client.post("/api/modules/integrate_rejection/call", json={"params": params}).json()
    assert call["valid"], call
    assert call["output"] == "POST_PRIOR_Nu3000_aT1-0_sub5.h5"  # the effective N_use
    line = call["python"].splitlines()[-1]
    assert line == (
        "integrate.integrate_rejection(f_prior_h5='PRIOR.h5', f_data_h5='DATA.h5', id_use=[1, 2], "
        "ip_range=np.r_[3:6, 7, 20], N_use=3000, nr=50, autoT=[1, 0], T_base=[1.0, 9.0], T_N_above=50, "
        "use_N_best=0, dtype='float32', normalize_likelihood=True, computeKL=False, backend='numpy', "
        "parallel=False, f_post_h5='POST_PRIOR_Nu3000_aT1-0_sub5.h5')"
    )
    assert call["notes"] == [] and call["repeatable"] is True and call["n_soundings"] == 5
    assert call["params"]["ip_range"] == [3, 4, 5, 7, 20]
    # jax: imported before the seed, no parallel/Ncpu/Nchunks
    monkeypatch.setattr(inversion_rejection, "jax_installed", lambda: True)
    jax = client.post("/api/modules/integrate_rejection/call", json={"params": SMALL}).json()
    assert jax["python"].splitlines()[:4] == [
        "import numpy as np",
        "import integrate",
        JAX_IMPORT,
        "np.random.seed(4242)",
    ]
    assert "backend='jax'" in jax["call_line"] and "parallel" not in jax["call_line"]
    assert jax["backend"] == "jax" and jax["repeatable"] is True


def test_cross_file_errors_are_field_errors(opened, folder: Path, numpy_backend):
    make_data(folder / "DATA_wide.h5", folder / "PRIOR.h5", d2_values=2)
    _, client = opened()

    def errors(params: dict) -> set[tuple[str, str]]:
        checked = client.post("/api/modules/integrate_rejection/validate", json={"params": params})
        assert checked.status_code == 200
        body = checked.json()
        assert body["valid"] is (not body["errors"])
        return {(e["field"], e["message"]) for e in body["errors"]}

    assert errors(SMALL) == set()
    assert errors({**SMALL, "f_prior_h5": "PRIOR_noD.h5"}) == {
        ("f_prior_h5", "This PRIOR has no forward-modelled data.")
    }
    assert errors({**SMALL, "f_data_h5": "DATA_wide.h5", "id_use": [1, 2, 7]}) == {
        ("id_use", "/D2 cannot be used: PRIOR /D2 has 1 values, DATA /D2 has 2."),
        ("id_use", "The DATA file has no /D7."),
    }
    assert errors({**SMALL, "ip_range": [0, NDP]}) == {
        ("ip_range", f"Sounding {NDP} is not in the DATA file ({NDP} soundings).")
    }
    assert errors({**SMALL, "T_N_above": 3000}) == {
        ("T_N_above", "Must be smaller than the realizations used (3,000).")
    }
    assert errors({**SMALL, "per_type_T": True, "autoT_types": [1]}) == {
        ("autoT_types", "One value per data type in use (2).")
    }
    assert errors({**SMALL, "f_data_h5": "nope.h5", "f_prior_h5": "../x.h5"}) == {
        ("f_data_h5", "No such file in the project."),
        ("f_prior_h5", "No such file in the project."),
    }
    assert errors({**SMALL, "f_data_h5": "PRIOR.h5"}) == {
        ("f_data_h5", "Not a DATA file: it has no observed data /D{i}/d_obs.")
    }
    assert errors({"nr": 5}) == {("f_data_h5", "Required."), ("f_prior_h5", "Required.")}
    # a job with such values is the constant 422, nothing written
    assert (run(client, {**SMALL, "T_N_above": 3000}).json()) == INVALID
    assert STAGING not in entries(folder)


def test_validate_without_a_project(make_app: MakeApp, make_client: MakeClient):
    client = make_client(make_app())
    body = client.post("/api/modules/integrate_rejection/validate", json={"params": SMALL}).json()
    assert body["valid"] is False and {e["message"] for e in body["errors"]} == {
        "Open a project first."
    }
    started = run(client, SMALL)
    assert (started.status_code, started.json()) == (404, {"detail": "no project is open"})


def test_read_only_refuses_a_run(opened, folder: Path):
    _, client = opened(read_only=True)
    response = run(client, SMALL)
    assert (response.status_code, response.json()) == (
        403,
        {"detail": "saving is disabled on this server"},
    )


def test_the_estimate_from_the_model(opened, folder: Path, numpy_backend):
    _, client = opened()
    body = {"kind": "module", "module": "integrate_rejection", "params": SMALL}
    module = client.post("/api/jobs/estimate", json=body).json()["module"]
    assert (module["n"], module["unit"], module["backend"], module["basis"]) == (
        NDP,
        "soundings",
        "numpy",
        "model",
    )
    assert 0 < module["seconds_min"] < module["seconds_max"] and module["confirm"] is False
    assert module["file_bytes"] >= NDP * 50 * 8 and module["memory_bytes"] > 0
    assert module["repeatable"] is (start_method() == "fork") and module["ncpu"] == min(
        os.cpu_count() or 1, 8
    )
    preview_estimate = client.post(
        "/api/jobs/estimate", json={**body, "kind": "module_preview"}
    ).json()["module"]
    assert preview_estimate["n"] == 5


# -- real runs ----------------------------------------------------------------------------------------------


@pytest.mark.slow
def test_a_preview_writes_nothing_and_shows_the_library_figures(
    opened, folder: Path, numpy_backend
):
    _, client = opened(read_only=True)  # a preview works on a read-only project
    before = tree(folder)
    response = preview(client, {**SMALL, "ip_range": list(range(4, 20))}, focus=9)
    assert response.status_code == 200, response.text
    status = wait(client, response.json()["id"])
    assert status["state"] == "done", status
    module = status["module"]
    assert (
        module["soundings"] == [4, 9, 12, 15, 19] and module["n"] == 5 and module["n_total"] == NDP
    )
    assert module["python"] is None and "f_post_h5=<temp>" in module["call_line"]
    assert "ip_range=np.r_[4, 9, 12, 15, 19]" in module["call_line"]
    assert "parallel=False" in module["call_line"] and "Ncpu" not in module["call_line"]
    result = status["preview_result"]
    assert [row["index"] for row in result["soundings"]] == [4, 9, 12, 15, 19]
    for row in result["soundings"]:
        assert row["T"] >= 1 and np.isfinite(row["EV"]) and row["CHI2"] > 0
        assert 1 <= row["N_UNIQUE"] <= 50 and row["line"] in (1.0, 2.0)
    assert result["post_models"] == [1, 2] and result["id_use"] == [1, 2]
    assert set(result["phase_seconds"]) >= {"initializing", "sampling", "completed"}
    assert result["backend"] == "numpy" and result["file_bytes"] > 0
    fit = client.get(
        f"/api/jobs/{status['id']}/preview-figure", params={"figure": "data_fit", "sounding": 9}
    )
    assert fit.status_code == 200 and fit.content.startswith(b"\x89PNG")
    assert fit.headers["x-library-call"].startswith(
        "integrate_plot.plot_data_prior_post(f_post_h5=<file>, i_plot=9, id=1, hardcopy=False)"
    )
    stats = client.get(
        f"/api/jobs/{status['id']}/preview-figure",
        params={"figure": "post_stats", "sounding": 9, "model": 2},
    )
    assert stats.status_code == 200 and stats.content.startswith(b"\x89PNG")
    assert (
        "plot_post_stats(f_post_h5=<file>, i_plot=9, im=2, hardcopy=False)"
        in stats.headers["x-library-call"]
    )
    other = client.get(
        f"/api/jobs/{status['id']}/preview-figure", params={"figure": "data_fit", "sounding": 5}
    )
    assert other.status_code == 409  # not a sounding of the preview
    # the same values and seed: the kept preview again
    again = preview(client, {**SMALL, "ip_range": list(range(4, 20))}, focus=9).json()
    assert again["id"] == status["id"]
    # the run's estimate from this preview (same inputs, N_use, nr, backend; soundings and cores aside)
    body = {"kind": "module", "module": "integrate_rejection", "preview": status["id"]}
    used = client.post("/api/jobs/estimate", json={**body, "params": SMALL}).json()["module"]
    assert (used["basis"], used["preview_n"], used["n"]) == ("preview", 5, NDP)
    assert used["file_bytes"] == result["file_bytes"] and used["seconds_min"] > 0
    other = client.post("/api/jobs/estimate", json={**body, "params": {**SMALL, "nr": 60}}).json()
    assert other["module"]["basis"] == "model"
    assert tree(folder) == before


@pytest.mark.slow
def test_a_run_writes_one_post_that_opens_in_explore(opened, folder: Path, numpy_backend, tmp_path):
    _, client = opened()
    before = tree(folder)
    params = {**SMALL, "repeatable": True}
    response = run(client, params)
    assert response.status_code == 200, response.text
    status = wait(client, response.json()["id"])
    assert status["state"] == "done", status
    module, result = status["module"], status["module_result"]
    assert module["output"] == module["requested_output"] == NAME == result["path"]
    assert (result["n_soundings"], result["n_inverted"], result["nr"]) == (NDP, NDP, 50)
    assert module["backend"] == "numpy" and module["parallel"] is False and module["repeatable"]
    after = tree(folder)
    assert set(after) - set(before) == {NAME}
    assert {k: v for k, v in after.items() if k in before} == before
    assert STAGING not in entries(folder)
    with h5py.File(folder / NAME, "r") as f:
        record = json.loads(f.attrs["integrate_ui_provenance"])
        assert f.attrs["f5_prior"] == "PRIOR.h5" and f.attrs["f5_data"] == "DATA.h5"
        assert f["i_use"].shape == (NDP, 50) and "M1" in f and "UTMX" in f
        i_use = f["i_use"][:]
    assert record["call"] == module["python"]
    assert record["module"] == "integrate_rejection" and record["seed"] == 4242
    assert record["params"] == {**module["params"], "f_post_h5": NAME}
    run_facts = record["run"]
    assert run_facts["backend"] == "numpy" and run_facts["parallel"] is False
    assert (run_facts["Ncpu"], run_facts["Nchunks"], run_facts["repeatable"]) == (None, None, True)
    assert run_facts["soundings"] == {"n_total": NDP, "n": NDP, "runs": None}
    assert run_facts["inputs"]["f_data_h5"]["name"] == "DATA.h5"
    assert run_facts["inputs"]["f_prior_h5"]["bytes"] == (folder / "PRIOR.h5").stat().st_size
    # it is a POST for the file list and opens in the existing explore routes
    names = {f["path"]: f["file_type"] for f in client.get("/api/project/h5-files").json()["files"]}
    assert names[NAME] == "POST"
    summary = client.get("/api/project/explore/summary", params={"path": NAME}).json()
    assert summary["n_soundings"] == NDP and summary["f5_prior_found"]
    assert summary["n_not_inverted"] == 0 and summary["inverted_source"] == "provenance"
    sounding = client.get(
        "/api/project/explore/sounding", params={"path": NAME, "index": 3, "nr": 10}
    )
    assert sounding.status_code == 200
    meta = json.loads(sounding.headers["x-array-meta"])
    assert "inverted" not in meta and meta["nr_returned"] == 10 and meta["T"] >= 1
    # the Copy-as-Python text, run as a plain script in a copy of the project, gives the same samples
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    for name in ("DATA.h5", "PRIOR.h5"):
        (elsewhere / name).write_bytes((folder / name).read_bytes())
    env = {k: v for k, v in os.environ.items() if k != "REJECTION_BACKEND"}
    subprocess.run(
        [sys.executable, "-c", module["python"]],
        cwd=elsewhere,
        env={**env, "MPLBACKEND": "Agg"},
        check=True,
        timeout=300,
        capture_output=True,
    )
    with h5py.File(elsewhere / NAME, "r") as f:
        assert np.array_equal(f["i_use"][:], i_use)
    # the repeatable mode: the same seed again gives the same samples, at `_2`
    second = wait(client, run(client, params).json()["id"])
    assert second["module_result"]["path"] == "POST_PRIOR_Nu3000_aT1_2.h5"
    assert second["module_result"]["renamed"] is True
    with h5py.File(folder / "POST_PRIOR_Nu3000_aT1_2.h5", "r") as f:
        assert np.array_equal(f["i_use"][:], i_use)
        record2 = json.loads(f.attrs["integrate_ui_provenance"])
    assert record2["call"] == second["module"]["python"]
    assert "f_post_h5='POST_PRIOR_Nu3000_aT1_2.h5'" in record2["call"]


@pytest.mark.slow
def test_a_subset_run_and_not_inverted_soundings(
    opened, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("REJECTION_BACKEND", "jax")  # never read: the call passes backend='numpy'
    monkeypatch.setattr(inversion_rejection, "jax_installed", lambda: False)
    _, client = opened()
    chosen = [2, 3, 4, 5, 11, 12]
    status = wait(client, run(client, {**SMALL, "ip_range": chosen, "Ncpu": 2}).json()["id"])
    assert status["state"] == "done", status
    name = "POST_PRIOR_Nu3000_aT1_sub6.h5"
    assert status["module_result"]["path"] == name
    assert status["module_result"]["n_inverted"] == 6
    module = status["module"]
    assert (module["parallel"], module["ncpu"], module["nchunks"]) == (True, 2, 2)
    assert module["notes"] == [CORRELATION_NOTE]
    with h5py.File(folder / name, "r") as f:
        record = json.loads(f.attrs["integrate_ui_provenance"])
        t = f["T"][:]
    assert record["run"]["backend"] == "numpy" and "backend='numpy'" in record["call"]
    assert record["run"]["soundings"]["runs"] == [[2, 6], [11, 13]]
    assert record["run"]["notes"] == [CORRELATION_NOTE]
    assert np.isfinite(t[chosen]).all() and not np.isfinite(np.delete(t, chosen)).any()
    summary = client.get("/api/project/explore/summary", params={"path": name}).json()
    assert summary["n_not_inverted"] == NDP - 6
    assert summary["not_inverted"] == [[0, 2], [6, 11], [13, NDP]]
    assert summary["inverted_source"] == "provenance"
    for route, extra in (("explore/sounding", {}), ("data/sounding", {"data": 1})):
        out = client.get(
            f"/api/project/{route}", params={"path": name, "index": 0, "nr": 10, **extra}
        )
        assert out.status_code == 200, out.text
        meta = json.loads(out.headers["x-array-meta"])
        assert meta["inverted"] is False and meta["nr_returned"] == 0
        assert {b["name"] for b in meta["blocks"]}.isdisjoint({"d_pred", "models"})
        inside = client.get(
            f"/api/project/{route}", params={"path": name, "index": 3, "nr": 10, **extra}
        )
        assert "inverted" not in json.loads(inside.headers["x-array-meta"])
    data_summary = client.get("/api/project/data/summary", params={"path": name}).json()
    assert data_summary["n_not_inverted"] == NDP - 6
    assert data_summary["inverted_source"] == "provenance"


@pytest.mark.slow
def test_cancel_of_a_real_parallel_run_leaves_no_file_staging_or_shared_memory(
    opened, folder: Path, numpy_backend
):
    big = folder / "big"
    big.mkdir()
    make_prior(big / "PRIOR.h5", n=150_000, fast=True)
    make_data(big / "DATA.h5", big / "PRIOR.h5", ndp=3000)
    app, client = opened()
    before = tree(folder)
    params = {"f_data_h5": "big/DATA.h5", "f_prior_h5": "big/PRIOR.h5", "nr": 20, "Ncpu": 2}
    job = run(client, params).json()
    assert job["state"] in ("queued", "running"), job
    jobs: module_jobs.ModuleJobs = app.state.module_jobs
    private = jobs._jobs[job["id"]].private
    until(lambda: (private / module_worker.SHM).exists(), timeout=60)
    names = (private / module_worker.SHM).read_text().split()
    assert names
    cancelled = client.delete(f"/api/jobs/{job['id']}", headers=JSON)
    assert cancelled.status_code == 200 and cancelled.json()["state"] == "cancelled"
    until(lambda: STAGING not in entries(folder), timeout=30)
    until(lambda: jobs._jobs[job["id"]].process.poll() is not None, timeout=30)
    time.sleep(0.3)
    for name in names:
        assert not Path("/dev/shm", name).exists(), name
    assert tree(folder) == before


@pytest.mark.skipif(not UNIX, reason="POSIX signals and /dev/shm")
def test_a_worker_that_ignores_the_polite_stop_is_killed_and_its_segments_unlinked(
    opened, folder: Path, monkeypatch: pytest.MonkeyPatch, numpy_backend
):
    monkeypatch.setattr(module_jobs, "STOP_GRACE", 1.0)
    body = (
        "import signal, sys, time\n"
        "from pathlib import Path\n"
        "from integrate_ui.adapter import module_worker\n"
        "d = Path(sys.argv[1])\n"
        "module_worker.record_shared_memory(d)\n"
        "from multiprocessing import shared_memory\n"
        "segment = shared_memory.SharedMemory(create=True, size=4096)\n"
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
        "Path('out-started').write_text('x')\n"
        "time.sleep(60)\n"
    )
    monkeypatch.setattr(
        module_jobs, "worker_argv", lambda private: [sys.executable, "-c", body, str(private)]
    )
    app, client = opened()
    job = run(client, SMALL).json()
    staging = folder / STAGING / job["id"]
    until(lambda: (staging / "work" / "out-started").exists())
    jobs: module_jobs.ModuleJobs = app.state.module_jobs
    private = jobs._jobs[job["id"]].private
    until(lambda: (private / module_worker.SHM).exists())
    (name,) = (private / module_worker.SHM).read_text().split()
    assert Path("/dev/shm", name).exists() or sys.platform != "linux"
    started = time.monotonic()
    assert client.delete(f"/api/jobs/{job['id']}", headers=JSON).json()["state"] == "cancelled"
    until(lambda: STAGING not in entries(folder), timeout=20)
    assert time.monotonic() - started >= 0.9  # the polite stop was ignored: killed after the grace
    assert not Path("/dev/shm", name).exists()
    assert entries(folder) == {"DATA.h5", "PRIOR.h5", "PRIOR_noD.h5", "notes.txt"}


def test_a_worker_that_obeys_the_polite_stop_runs_its_finally(
    opened, folder: Path, monkeypatch: pytest.MonkeyPatch, numpy_backend
):
    body = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "from integrate_ui.adapter import module_worker\n"
        "module_worker.install_stop_handler()\n"
        "try:\n"
        "    Path('out-started').write_text('x')\n"
        "    time.sleep(60)\n"
        "except KeyboardInterrupt:\n"
        "    Path(sys.argv[1], 'stopped-politely').write_text('x')\n"
        "    sys.exit(module_worker.EXIT_STOPPED)\n"
    )
    monkeypatch.setattr(
        module_jobs, "worker_argv", lambda private: [sys.executable, "-c", body, str(private)]
    )
    app, client = opened()
    job = run(client, SMALL).json()
    until(lambda: (folder / STAGING / job["id"] / "work" / "out-started").exists())
    private = app.state.module_jobs._jobs[job["id"]].private
    client.delete(f"/api/jobs/{job['id']}", headers=JSON)
    until(lambda: STAGING not in entries(folder), timeout=20)
    if UNIX:
        assert (private / "stopped-politely").exists()
    assert client.get(f"/api/jobs/{job['id']}").json()["state"] == "cancelled"


def test_the_worker_signal_handler_only_raises_in_the_main_process():
    script = (
        "import os, signal, sys, time\n"
        "from integrate_ui.adapter import module_worker\n"
        "module_worker.install_stop_handler()\n"
        "pid = os.fork()\n"
        "if pid == 0:\n"
        "    time.sleep(30)\n"
        "    os._exit(0)\n"
        "time.sleep(0.5)  # a signal that arrives before the child's interpreter is ready is dropped\n"
        "os.kill(pid, signal.SIGTERM)\n"
        "_, status = os.waitpid(pid, 0)\n"
        "assert os.WIFSIGNALED(status) and os.WTERMSIG(status) == signal.SIGTERM, status\n"
        "try:\n"
        "    os.kill(os.getpid(), signal.SIGTERM)\n"
        "    time.sleep(5)\n"
        "except KeyboardInterrupt:\n"
        "    print('main stopped')\n"
    )
    if not UNIX:
        pytest.skip("fork")
    done = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=True
    )
    assert done.stdout.strip() == "main stopped"
    assert signal.SIGTERM  # (imported for the script's sake)


@pytest.mark.slow
@pytest.mark.skipif(not inversion_rejection.jax_installed(), reason="jax is not installed")
def test_jax_runs_import_jax_first_report_progress_and_repeat_with_the_seed(opened, folder: Path):
    _, client = opened()
    done = wait(client, preview(client, SMALL).json()["id"])
    assert done["state"] == "done", done
    assert done["preview_result"]["backend"] == "jax"
    assert done["preview_result"]["device"] in ("cpu", "gpu")
    # the jax backend reports with 2 arguments: phase `sampling`
    assert "sampling" in done["preview_result"]["phase_seconds"]
    statuses = [wait(client, run(client, SMALL).json()["id"]) for _ in range(2)]
    assert [s["state"] for s in statuses] == ["done", "done"], statuses
    paths = [folder / s["module_result"]["path"] for s in statuses]
    assert [p.name for p in paths] == [NAME, "POST_PRIOR_Nu3000_aT1_2.h5"]
    with h5py.File(paths[0], "r") as a, h5py.File(paths[1], "r") as b:
        assert np.array_equal(a["i_use"][:], b["i_use"][:])
        record = json.loads(a.attrs["integrate_ui_provenance"])
    assert record["run"]["backend"] == "jax" and record["run"]["jax_version"]
    assert record["run"]["parallel"] is None and record["run"]["Ncpu"] is None
    assert record["call"].splitlines()[2] == JAX_IMPORT
    assert "backend='jax'" in record["call"]
