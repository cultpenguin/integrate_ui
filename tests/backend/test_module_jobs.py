"""Module runs and previews (ADR-0014): the write path, the call text, the seed, the switches.

Real library runs use small N (200 realizations, a 31-node grid; files of a few kB in pytest's temp folder, nothing
committed). The cancel, failure and race cases use a fake worker that behaves like the library at the staging path
(it deletes an existing file there first, as `save_prior_model(delete_if_exist=True)` does). The recorder fixture of
`test_explore_api` (no tmp path, library text or traceback in any response) is active.
"""

import hashlib
import json
import os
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
from integrate_ui.jobs import module_jobs
from integrate_ui.modules import cost
from integrate_ui.project.module_outputs import STAGING
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    no_secret_in_any_response,
)

MakeApp = Callable[..., FastAPI]
MakeClient = Callable[..., TestClient]
SMALL = {"N": 200, "z_max": 30, "seed": 12345}
NAME = "PRIOR_layered_N200.h5"
INVALID = {"detail": "invalid request"}
DISABLED = {"detail": "saving is disabled on this server"}
UNIX = hasattr(os, "geteuid")
JSON = {"content-type": "application/json"}


def tree(root: Path) -> dict[str, str]:
    """Every file below `root` (hidden folders included) with its SHA-256."""
    return {
        p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(root.rglob("*"))
        if p.is_file()
    }


def entries(root: Path) -> set[str]:
    return {p.relative_to(root).as_posix() for p in root.rglob("*")}


def models(path: Path) -> dict[str, bytes]:
    with h5py.File(path, "r") as handle:
        return {k: handle[k][...].tobytes() for k in handle if k.startswith("M")}


def wait(client: TestClient, job_id: str, timeout: float = 120.0) -> dict:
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


def run(
    client: TestClient, params: dict, output: str | None = None, module: str = "prior_model_layered"
):
    body: dict = {"kind": "module", "module": module, "params": params}
    if output is not None:
        body["output"] = output
    return client.post("/api/jobs", json=body)


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    path = tmp_path / "project"
    path.mkdir()
    (path / "notes.txt").write_text("a user file")
    return path


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path):
    """`opened(**app_kwargs)` -> (app, client) with `folder` open."""

    def make(**kwargs: object) -> tuple[FastAPI, TestClient]:
        app = make_app(**kwargs)
        client = make_client(app)
        assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
        return app, client

    return make


FAKE_HEAD = (
    "import json, os, sys, time\nimport numpy as np\nimport h5py\nfrom pathlib import Path\n"
    "d = Path(sys.argv[1])\nspec = json.loads((d / 'spec.json').read_text())\nout = Path(spec['out'])\n"
    "def write_prior():\n"
    "    if os.path.exists(out):\n"
    "        os.remove(out)  # the library's delete_if_exist\n"
    "    with h5py.File(out, 'w') as f:\n"
    "        f.create_dataset('M1', data=np.arange(12, dtype='f4').reshape(3, 4))\n"
    "        f.attrs['integrate_ui_provenance'] = json.dumps(\n"
    "            {'call': spec['python'], 'params': {'f_prior_h5': 'x'}})\n"
    "def meta():\n"
    "    (d / 'meta.json').write_text(json.dumps({'library_seconds': 0.1,\n"
    "        'file_bytes': out.stat().st_size, 'peak_memory_bytes': None, 'models': []}))\n"
)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Callable[[str], None]:
    def use(body: str) -> None:
        monkeypatch.setattr(
            module_jobs,
            "worker_argv",
            lambda private: [sys.executable, "-c", FAKE_HEAD + body, str(private)],
        )

    return use


# -- real runs --------------------------------------------------------------------------------------------


@pytest.mark.slow
def test_a_run_writes_one_prior_with_provenance_and_the_copied_python_reproduces_it(
    opened, folder: Path, tmp_path: Path
):
    _, client = opened()
    before = tree(folder)
    response = run(client, SMALL)
    assert response.status_code == 200, response.text
    status = wait(client, response.json()["id"])
    assert status["state"] == "done", status
    module = status["module"]
    assert module["output"] == module["requested_output"] == NAME
    assert status["module_result"]["path"] == NAME and not status["module_result"]["renamed"]
    assert status["kind"] == "module" and status["library_calls"] == [module["call_line"]]
    # one new file, nothing else touched, no staging folder left
    after = tree(folder)
    assert set(after) - set(before) == {NAME}
    assert {k: v for k, v in after.items() if k in before} == before
    assert not (folder / STAGING).exists()
    if UNIX:
        assert (folder / NAME).stat().st_mode & 0o777 == 0o644
    # the provenance attribute: its call IS the Copy-as-Python text of the job
    with h5py.File(folder / NAME, "r") as handle:
        record = json.loads(handle.attrs["integrate_ui_provenance"])
        assert handle["M1"].shape == (200, 31)
    assert record["schema"] == "integrate-ui-provenance/1"
    assert record["module"] == "prior_model_layered"
    assert record["call"] == module["python"]
    assert record["seed"] == 12345 == module["seed"]
    assert record["params"] == {**module["params"], "f_prior_h5": NAME}
    assert record["integrate_version"] and record["app_version"]
    assert record["started"].endswith("Z") and record["finished"] >= record["started"]
    assert module["python"].splitlines() == [
        "import numpy as np",
        "import integrate",
        "np.random.seed(12345)",
        module["call_line"],
    ]
    assert module["call_line"].startswith("integrate.prior_model_layered(lay_dist='uniform', ")
    assert module["call_line"].endswith(f"N=200, f_prior_h5='{NAME}')")
    # the same text, run as a plain script elsewhere, writes the same realizations (the call made = the text)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    env = {**os.environ, "MPLBACKEND": "Agg"}
    subprocess.run(
        [sys.executable, "-c", module["python"]], cwd=elsewhere, env=env, check=True, timeout=300
    )
    assert models(elsewhere / NAME) == models(folder / NAME)
    # it is a PRIOR for the file list
    names = {f["path"]: f["file_type"] for f in client.get("/api/project/h5-files").json()["files"]}
    assert names == {NAME: "PRIOR"}
    facts = status["module_result"]["models"]
    assert [m["key"] for m in facts] == ["M1", "M2", "M3"]
    assert facts[0]["name"] == "Resistivity" and facts[0]["values"] == 31
    assert (facts[0]["x_min"], facts[0]["x_max"]) == (0.0, 30.0)


@pytest.mark.slow
def test_the_same_seed_gives_the_same_prior_and_a_taken_name_gets_2(opened, folder: Path):
    _, client = opened()
    first = wait(client, run(client, SMALL).json()["id"])
    second_response = run(client, SMALL)
    assert second_response.json()["module"]["requested_output"] == NAME
    assert second_response.json()["module"]["call_line"].endswith(
        "f_prior_h5='PRIOR_layered_N200_2.h5')"
    )
    second = wait(client, second_response.json()["id"])
    other = wait(client, run(client, {**SMALL, "seed": 54321}, output="other").json()["id"])
    assert [s["state"] for s in (first, second, other)] == ["done"] * 3
    assert second["module_result"] == {**second["module_result"], "path": "PRIOR_layered_N200_2.h5"}
    assert second["module_result"]["renamed"] is True
    assert other["module_result"]["path"] == "other.h5"
    assert models(folder / NAME) == models(folder / "PRIOR_layered_N200_2.h5")
    assert models(folder / NAME)["M1"] != models(folder / "other.h5")["M1"]
    with h5py.File(folder / "PRIOR_layered_N200_2.h5", "r") as handle:
        record = json.loads(handle.attrs["integrate_ui_provenance"])
    assert record["call"] == second["module"]["python"]
    assert record["params"]["f_prior_h5"] == "PRIOR_layered_N200_2.h5"


@pytest.mark.slow
def test_a_preview_writes_nothing_into_the_project_and_shows_the_library_figure(
    opened, folder: Path
):
    _, client = opened(read_only=True)  # a preview works on a read-only project
    before = tree(folder)
    body = {"kind": "module_preview", "module": "prior_model_layered", "params": {**SMALL, "N": 5}}
    response = client.post("/api/jobs", json=body)
    assert response.status_code == 200, response.text
    status = wait(client, response.json()["id"])
    assert status["state"] == "done", status
    assert status["kind"] == "module_preview"
    assert status["module"]["n"] == 1000  # the preview's N, whatever the form says
    assert "f_prior_h5=<temp>" in status["module"]["call_line"]
    assert status["module"]["python"] is None
    result = status["preview_result"]
    assert result["n"] == 1000 and [m["key"] for m in result["models"]] == ["M1", "M2", "M3"]
    assert result["file_bytes"] > 0 and result["library_seconds"] > 0
    figure = client.get(f"/api/jobs/{status['id']}/preview-figure", params={"model": 1})
    assert figure.status_code == 200 and figure.content.startswith(b"\x89PNG")
    assert figure.headers["x-library-call"].startswith("integrate_plot.plot_prior_stats(")
    assert "im=1" in figure.headers["x-library-call"]
    # the same values and seed: the kept preview again (a cache), no new job
    again = client.post("/api/jobs", json=body).json()
    assert again["id"] == status["id"] and again["state"] == "done"
    assert tree(folder) == before and entries(folder) == {"notes.txt"}
    # a preview is not a run: no figure for a run, no run result for a preview
    assert client.get("/api/jobs/0123456789abcdef/preview-figure").status_code == 404


@pytest.mark.slow
def test_previews_of_the_smooth_family(opened, folder: Path):
    _, client = opened()
    ids = []
    for module in ("prior_model_smooth", "prior_model_blocky", "prior_model_sharp"):
        body = {"kind": "module_preview", "module": module, "params": {"z_max": 20, "seed": 3}}
        response = client.post("/api/jobs", json=body)
        assert response.status_code == 200, response.text
        ids.append(response.json()["id"])
    for job_id in ids:
        status = wait(client, job_id)
        assert status["state"] == "done", status
        assert status["preview_result"]["models"][0]["values"] == 21
    sharp = client.get(f"/api/jobs/{ids[2]}").json()["preview_result"]["models"]
    assert [m["width_varies"] for m in sharp] == [False, True, False]
    assert entries(folder) == {"notes.txt"}


@pytest.mark.slow
def test_layered_lognormal_and_blocky_runs_follow_the_pinned_library(opened, folder: Path):
    """Inventory §0 (pin db571a7): layered 'lognormal' runs (median RHO_mean, log-std RHO_std/RHO_mean); blocky
    has no RHO_ref and draws its top layer log-uniform on [RHO_min, RHO_max] (df8eda6: always RHO_ref)."""
    _, client = opened()
    params = {**SMALL, "RHO_dist": "lognormal", "RHO_mean": 100, "RHO_std": 50}
    layered = wait(client, run(client, params, output="lognormal").json()["id"])
    assert layered["state"] == "done", layered
    assert "RHO_dist='lognormal', " in layered["module"]["call_line"]
    assert "RHO_mean=100, RHO_std=50, " in layered["module"]["call_line"]
    with h5py.File(folder / "lognormal.h5", "r") as handle:
        rho = handle["M1"][...]
    assert rho.min() > 0.1 and rho.max() < 5000  # sigma 0.5: nothing piles up on the clip bounds
    assert 80 < np.median(rho) < 125 and 0.4 < np.log(rho).std() < 0.6
    blocky = wait(
        client, run(client, SMALL, output="blocky", module="prior_model_blocky").json()["id"]
    )
    assert blocky["state"] == "done", blocky
    assert "RHO_ref" not in blocky["module"]["call_line"]
    with h5py.File(folder / "blocky.h5", "r") as handle:
        top = handle["M1"][:, 0]
    assert top.min() >= 1 and top.max() <= 300
    assert len(np.unique(top)) > 100  # drawn per realization, not the constant RHO_ref = 100


# -- the write path with a fake worker ------------------------------------------------------------------------


def test_cancel_leaves_nothing(opened, folder: Path, fake):
    fake("write_prior()\ntime.sleep(60)\n")
    _, client = opened()
    before = tree(folder)
    job = run(client, SMALL).json()
    staging = folder / STAGING / job["id"]
    until(lambda: (staging / "out.h5").exists())
    cancelled = client.delete(f"/api/jobs/{job['id']}", headers=JSON)
    assert cancelled.status_code == 200 and cancelled.json()["state"] == "cancelled"
    until(lambda: not (folder / STAGING).exists())
    time.sleep(0.3)
    assert tree(folder) == before and entries(folder) == {"notes.txt"}


def test_a_library_failure_leaves_nothing_and_carries_the_message(opened, folder: Path, fake):
    fake(
        "write_prior()\n"
        "(d / 'error.json').write_text(json.dumps({'detail': 'ValueError: sigma < 0 in /home/x/f.h5'}))\n"
        "sys.exit(2)\n"
    )
    _, client = opened()
    before = tree(folder)
    status = wait(client, run(client, SMALL).json()["id"])
    assert (status["state"], status["error_code"]) == ("failed", "library_error")
    assert status["error_detail"] == "ValueError: sigma < 0 in <path>"
    assert status["module_result"] is None and status["module"]["output"] is None
    assert tree(folder) == before and entries(folder) == {"notes.txt"}


def test_a_worker_without_a_result_fails_and_leaves_nothing(opened, folder: Path, fake):
    fake("write_prior()\n")  # exit 0, but no meta.json
    _, client = opened()
    status = wait(client, run(client, SMALL).json()["id"])
    assert (status["state"], status["error_code"], status["error_detail"]) == (
        "failed",
        "library_error",
        None,
    )
    assert entries(folder) == {"notes.txt"}


def test_the_library_delete_cannot_reach_a_user_file(opened, folder: Path, fake):
    fake("write_prior()\nmeta()\n")
    (folder / NAME).write_bytes(b"the user's own prior")
    _, client = opened()
    response = run(client, SMALL)
    assert response.json()["module"]["call_line"].endswith("f_prior_h5='PRIOR_layered_N200_2.h5')")
    status = wait(client, response.json()["id"])
    assert status["state"] == "done", status
    assert (folder / NAME).read_bytes() == b"the user's own prior"
    assert status["module_result"]["path"] == "PRIOR_layered_N200_2.h5"
    assert status["module_result"]["renamed"] is True
    assert entries(folder) == {"notes.txt", NAME, "PRIOR_layered_N200_2.h5"}


def test_a_name_taken_during_the_run_gets_the_next_one_and_the_provenance_follows(
    opened, folder: Path, fake
):
    # another program creates the run's name while it runs: the server reserves the next one (never overwrites)
    fake(
        "write_prior()\nroot = out.parent.parent.parent\n"
        "(root / 'PRIOR_layered_N200.h5').write_bytes(b'appeared')\nmeta()\n"
    )
    _, client = opened()
    status = wait(client, run(client, SMALL).json()["id"])
    assert status["state"] == "done", status
    assert (folder / NAME).read_bytes() == b"appeared"
    assert status["module_result"]["path"] == "PRIOR_layered_N200_2.h5"
    assert status["module"]["output"] == "PRIOR_layered_N200_2.h5"
    with h5py.File(folder / "PRIOR_layered_N200_2.h5", "r") as handle:
        record = json.loads(handle.attrs["integrate_ui_provenance"])
    assert record["call"] == status["module"]["python"]
    assert record["params"]["f_prior_h5"] == "PRIOR_layered_N200_2.h5"
    assert "f_prior_h5='PRIOR_layered_N200_2.h5'" in status["module"]["python"]


def test_closing_the_project_stops_the_run_and_removes_its_staging(opened, folder: Path, fake):
    fake("write_prior()\ntime.sleep(60)\n")
    _, client = opened()
    job = run(client, SMALL).json()
    until(lambda: (folder / STAGING / job["id"] / "out.h5").exists())
    assert client.post("/api/project/close", json={}).status_code == 200
    until(lambda: not (folder / STAGING).exists())
    assert entries(folder) == {"notes.txt"}


def test_removing_a_finished_run_keeps_its_file(opened, folder: Path, fake):
    fake("write_prior()\nmeta()\n")
    _, client = opened()
    status = wait(client, run(client, SMALL, output="kept").json()["id"])
    assert status["state"] == "done"
    assert client.delete(f"/api/jobs/{status['id']}", headers=JSON).status_code == 200
    assert client.get(f"/api/jobs/{status['id']}").status_code == 404
    assert (folder / "kept.h5").is_file()


# -- switches and refusals ------------------------------------------------------------------------------------


def test_read_only_refuses_a_run_with_a_constant_403(opened, folder: Path):
    _, client = opened(read_only=True)
    response = run(client, SMALL)
    assert (response.status_code, response.json()) == (403, DISABLED)
    assert entries(folder) == {"notes.txt"}


def test_jobs_off_hides_module_jobs(opened, folder: Path):
    _, client = opened(enable_jobs=False)
    assert run(client, SMALL).status_code == 404
    assert (
        client.post(
            "/api/jobs/estimate", json={"kind": "module", "module": "prior_model_layered"}
        ).status_code
        == 404
    )
    assert entries(folder) == {"notes.txt"}


@pytest.mark.skipif(not UNIX or os.geteuid() == 0, reason="needs POSIX permissions, not root")
def test_an_unwritable_folder_refuses_a_run_with_a_constant_403(opened, folder: Path):
    _, client = opened()
    folder.chmod(0o555)
    try:
        response = run(client, SMALL)
    finally:
        folder.chmod(0o755)
    assert (response.status_code, response.json()) == (403, {"detail": "permission denied"})
    assert entries(folder) == {"notes.txt"}


@pytest.mark.skipif(not UNIX, reason="symlinks")
def test_a_staging_symlink_is_refused(opened, folder: Path, tmp_path: Path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (folder / STAGING).symlink_to(outside, target_is_directory=True)
    _, client = opened()
    response = run(client, SMALL)
    assert (response.status_code, response.json()) == (
        409,
        {"detail": "the staging folder cannot be used"},
    )
    assert list(outside.iterdir()) == []


def test_values_that_fail_the_spec_are_a_constant_422(opened, folder: Path):
    _, client = opened()
    for params in ({"foo": 1}, {"N": 2_000_001}, {"NLAY_min": 7}, {"RHO_dist": "log-normal"}):
        response = run(client, params)
        assert (response.status_code, response.json()) == (422, INVALID), params
    for output in ("../x", "a/b", ".hidden", "CON", "x" * 200):
        response = run(client, SMALL, output=output)
        assert (response.status_code, response.json()) == (422, INVALID), output
    unknown = client.post("/api/jobs", json={"kind": "module", "module": "prior_model_workbench"})
    assert (unknown.status_code, unknown.json()) == (404, {"detail": "not found"})
    extra = client.post(
        "/api/jobs", json={"kind": "module", "module": "prior_model_layered", "x": 1}
    )
    assert (extra.status_code, extra.json()) == (422, INVALID)
    assert entries(folder) == {"notes.txt"}


def test_a_run_needs_an_open_project(make_app: MakeApp, make_client: MakeClient):
    client = make_client(make_app())
    response = run(client, SMALL)
    assert (response.status_code, response.json()) == (404, {"detail": "no project is open"})


def test_the_estimate_and_a_refusal_for_disk(opened, folder: Path, monkeypatch: pytest.MonkeyPatch):
    _, client = opened()
    body = {"kind": "module", "module": "prior_model_layered", "params": {"N": 1_000_000}}
    estimate = client.post("/api/jobs/estimate", json=body)
    assert estimate.status_code == 200, estimate.text
    module = estimate.json()["module"]
    assert module["n"] == 1_000_000 and module["basis"] == "model"
    assert 0 < module["seconds_min"] < module["seconds_max"] and module["confirm"] is True
    assert module["file_bytes"] == int(1_000_000 * 180.0)
    assert module["free_disk_bytes"] > 0 and module["refused"] is None
    assert estimate.json()["seconds_max"] == module["seconds_max"]
    small = client.post("/api/jobs/estimate", json={**body, "params": {"N": 100}}).json()["module"]
    assert small["confirm"] is False
    monkeypatch.setattr(cost, "free_disk", lambda root: 1000)
    refused = client.post("/api/jobs/estimate", json=body).json()["module"]
    assert refused["refused"] == "disk"
    started = client.post("/api/jobs", json=body)
    assert (started.status_code, started.json()) == (409, {"detail": "not enough free disk space"})
    assert entries(folder) == {"notes.txt"}
    preview = client.post(
        "/api/jobs/estimate", json={"kind": "module_preview", "module": "prior_model_sharp"}
    )
    assert preview.status_code == 200 and preview.json()["module"]["n"] == 1000


def test_the_estimate_uses_a_matching_preview(opened, fake):
    fake("write_prior()\nmeta()\n")
    _, client = opened()
    params = {"z_max": 30, "seed": 1}
    preview = client.post(
        "/api/jobs",
        json={"kind": "module_preview", "module": "prior_model_layered", "params": params},
    ).json()
    done = wait(client, preview["id"])
    assert done["state"] == "done"
    size = done["preview_result"]["file_bytes"]
    body = {"kind": "module", "module": "prior_model_layered", "params": {**params, "N": 5000}}
    used = client.post("/api/jobs/estimate", json={**body, "preview": preview["id"]}).json()[
        "module"
    ]
    assert (used["basis"], used["preview_n"], used["file_bytes"]) == ("preview", 1000, size * 5)
    other = {**body, "params": {**params, "z_max": 40}, "preview": preview["id"]}
    assert client.post("/api/jobs/estimate", json=other).json()["module"]["basis"] == "model"


# -- validate and call --------------------------------------------------------------------------------------


def test_validate_and_call_routes(opened, folder: Path):
    _, client = opened()
    refused = client.post(
        "/api/modules/prior_model_layered/validate",
        json={"params": {"NLAY_min": 7, "foo": 1}, "output": "bad/name"},
    )
    assert refused.status_code == 200
    assert refused.json() == {
        "valid": False,
        "errors": [
            {"field": "foo", "message": "Unknown parameter."},
            {"field": "NLAY_max", "message": "NLAY_max must be at least NLAY_min (7)."},
            {"field": "output", "message": "Use a plain file name (letters, digits, - _ .)."},
        ],
        "output": None,
        "output_taken": False,
        "free_output": None,
    }
    (folder / "mine.h5").write_bytes(b"x")
    (folder / "mine_2.h5").write_bytes(b"x")
    body = {
        "params": {"lay_dist": "chi2", "NLAY_deg": 4, "RHO_max": 3000, "seed": 7},
        "output": "mine",
    }
    checked = client.post("/api/modules/prior_model_layered/validate", json=body).json()
    assert checked == {
        "valid": True,
        "errors": [],
        "output": "mine.h5",
        "output_taken": True,
        "free_output": "mine_3.h5",
    }
    call = client.post("/api/modules/prior_model_layered/call", json=body).json()
    assert call["params"]["NLAY_deg"] == 4 and "NLAY_min" not in call["params"]
    assert call["seed"] == 7
    assert call["call_line"] == (
        "integrate.prior_model_layered(lay_dist='chi2', NLAY_deg=4, save_sparse=True, z_max=90, dz=1, "
        "RHO_dist='log-uniform', RHO_min=0.1, RHO_max=3000, RHO_threshold=0.001, N=100000, "
        "f_prior_h5='mine_3.h5')"
    )
    assert call["python"] == "\n".join(
        ["import numpy as np", "import integrate", "np.random.seed(7)", call["call_line"]]
    )
    default = client.post(
        "/api/modules/prior_model_sharp/call", json={"params": {"N": 5000}}
    ).json()
    assert default["output"] == "PRIOR_sharp_N5000.h5" and default["seed"] is None
    assert "the seed is drawn when the run starts" in default["python"]
    assert client.post("/api/modules/nope/call", json={}).status_code == 404
    assert client.post("/api/modules/prior_model_sharp/call", json={"x": 1}).json() == INVALID


def test_validate_without_a_project(make_app: MakeApp, make_client: MakeClient):
    client = make_client(make_app(read_only=True))
    checked = client.post("/api/modules/prior_model_blocky/validate", json={"params": {}}).json()
    assert checked["valid"] and checked["output"] == "PRIOR_blocky_N100000.h5"
    assert checked["free_output"] is None


# -- staging leftovers and the file scan --------------------------------------------------------------------


@pytest.mark.skipif(not UNIX, reason="the owner process check is POSIX only")
def test_opening_a_project_removes_stale_staging_folders(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    staging = folder / STAGING
    gone = subprocess.Popen([sys.executable, "-c", "pass"])
    gone.wait()
    for name, pid in (("a" * 16, gone.pid), ("b" * 16, os.getppid()), ("c" * 16, None)):
        (staging / name).mkdir(parents=True)
        (staging / name / "out.h5").write_bytes(b"partial")
        if pid is not None:
            (staging / name / "owner.json").write_text(json.dumps({"pid": pid}))
    (staging / "not-a-job").mkdir()
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    assert sorted(p.name for p in staging.iterdir()) == ["bbbbbbbbbbbbbbbb", "not-a-job"]
    # read-only never cleans
    (staging / ("d" * 16)).mkdir()
    client = make_client(make_app(read_only=True))
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    assert (staging / ("d" * 16)).exists()


@pytest.mark.slow
def test_the_file_scan_ignores_the_staging_folder(opened, folder: Path):
    hidden = folder / STAGING / ("e" * 16)
    hidden.mkdir(parents=True)
    with h5py.File(hidden / "out.h5", "w") as handle:
        handle.create_dataset("M1", data=np.ones((2, 2)))
    with h5py.File(folder / "visible.h5", "w") as handle:
        handle.create_dataset("M1", data=np.ones((2, 2)))
    _, client = opened(read_only=True)
    files = client.get("/api/project/h5-files").json()["files"]
    assert [f["path"] for f in files] == ["visible.h5"]
