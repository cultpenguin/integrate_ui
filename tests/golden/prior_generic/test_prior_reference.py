"""The generic prior golden (ADR-0014 "Known limits"): a seed reproduces the `/M*` datasets, and the Copy-as-Python
text is the call that the app makes, for each of the four offered generators.

`tests/backend/test_module_jobs.py` already proves, for `prior_model_layered` with `lay_dist='uniform'`, that two runs
with one seed give equal `/M*` bytes and that the job's text run as a script reproduces the file. This golden adds what
that test cannot see:

- `prior_reference.json` pins the `/M*` fingerprints of one small case per generator at the pinned library version, so
  a library change that moves the draws (a new random generator, a changed draw order) fails at the next pin bump,
  even though two runs on the new version would still agree with each other;
- the smooth, blocky and sharp generators (and layered's chi2 branch and log-normal marginal) through the same two paths, script and job.

Regenerate after review: `uv run python tests/golden/prior_generic/make_prior_reference.py` (README.md).
"""

from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any

import h5py
import make_prior_reference as ref
import pytest
from fastapi.testclient import TestClient
from integrate_ui.api.app import create_app

# The fingerprints hold float32 values: equal to 1e-6 relative (a different SIMD path or BLAS may move the last bit;
# a changed draw moves them by orders more). The bytes are compared exactly only within one machine.
REL = 1e-6
IDS = [case["module"] for case in ref.CASES]
CASE_IDS = [Path(case["output"]).stem.removeprefix("PRIOR_golden_") for case in ref.CASES]


@pytest.fixture(scope="module")
def committed() -> dict[str, Any]:
    return json.loads(ref.REFERENCE.read_text(encoding="utf-8"))


def _close(a: float | None, b: float | None) -> bool:
    if a is None or b is None:
        return a is b
    return math.isclose(a, b, rel_tol=REL, abs_tol=1e-30)


def fingerprint_diff(expected: dict[str, Any], actual: dict[str, Any]) -> list[str]:
    """Differences beyond the tolerance; the SHA-256 is not compared here (machine-dependent last bits)."""
    out: list[str] = []
    if expected.keys() != actual.keys():
        return [f"datasets {sorted(expected)} != {sorted(actual)}"]
    for key, e in expected.items():
        a = actual[key]
        for exact in ("shape", "dtype", "nan_count"):
            if e[exact] != a[exact]:
                out.append(f"{key}.{exact}: {e[exact]!r} != {a[exact]!r}")
        if len(e["head"]) != len(a["head"]):
            out.append(f"{key}.head: length {len(e['head'])} != {len(a['head'])}")
        else:
            bad = [i for i, (x, y) in enumerate(zip(e["head"], a["head"])) if not _close(x, y)]
            if bad:
                i = bad[0]
                out.append(
                    f"{key}.head: {len(bad)} values differ, first [{i}] {e['head'][i]!r} != {a['head'][i]!r}"
                )
        if not _close(e["sum"], a["sum"]):
            out.append(f"{key}.sum: {e['sum']!r} != {a['sum']!r}")
    return out


def test_reference_is_small_and_valid_json():
    raw = ref.REFERENCE.read_bytes()
    assert len(raw) <= 64 * 1024
    data = json.loads(raw, parse_constant=lambda c: pytest.fail(f"non-standard JSON constant {c}"))
    assert [c["module"] for c in data["cases"]] == IDS


def test_the_call_route_still_gives_the_committed_python(committed):
    """The Copy-as-Python text of each case (imports, `np.random.seed`, the call with every argument sent) is unchanged:
    a backend change of the text changes what is stored in every file's provenance."""
    fresh = ref.call_texts()
    for case, answer in zip(committed["cases"], fresh, strict=True):
        assert answer["python"] == case["python"], case["module"]
        assert answer["call_line"] == case["call_line"], case["module"]
        assert answer["python"].splitlines()[:3] == [
            "import numpy as np",
            "import integrate",
            f"np.random.seed({case['params']['seed']})",
        ]


@pytest.mark.slow
@pytest.mark.parametrize("index", range(len(ref.CASES)), ids=CASE_IDS)
def test_the_python_text_as_a_plain_script_reproduces_the_reference(
    committed, index: int, tmp_path: Path
):
    case = committed["cases"][index]
    ref.run_script(case["python"], tmp_path)
    diff = fingerprint_diff(case["models"], ref.fingerprint(tmp_path / case["output"]))
    assert not diff, (
        f"{case['module']}: the seed no longer reproduces the committed /M* "
        "(a library change in its random draws? regenerate only after review):\n" + "\n".join(diff)
    )


def _wait(client: TestClient, job_id: str, timeout: float = 300.0) -> dict[str, Any]:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        status = client.get(f"/api/jobs/{job_id}").json()
        if status["state"] in ("done", "failed", "cancelled"):
            return status
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


@pytest.mark.slow
def test_a_job_run_and_its_python_text_write_the_same_bytes_and_a_rerun_of_the_seed_too(
    committed, tmp_path: Path
):
    """Through the app (the worker, the staging write path) for every generator: the file's `/M*` bytes equal those of
    the stored Copy-as-Python text run as a script, a second job with the same seed writes the same bytes at `_2`, and
    the fingerprints match the reference."""
    project = tmp_path / "project"
    project.mkdir()
    with TestClient(create_app(), base_url="http://localhost") as client:
        assert client.post("/api/project/open", json={"path": str(project)}).status_code == 200
        for case in committed["cases"]:
            body = {
                "kind": "module",
                "module": case["module"],
                "params": case["params"],
                "output": case["output"],
            }
            first = _wait(client, client.post("/api/jobs", json=body).json()["id"])
            again = _wait(client, client.post("/api/jobs", json=body).json()["id"])
            assert (first["state"], again["state"]) == ("done", "done"), (first, again)
            written = project / first["module_result"]["path"]
            rerun = project / again["module_result"]["path"]
            assert rerun.name == case["output"].replace(".h5", "_2.h5")
            assert first["module"]["python"] == case["python"]
            with h5py.File(written, "r") as handle:
                record = json.loads(handle.attrs["integrate_ui_provenance"])
            assert record["call"] == case["python"] and record["seed"] == case["params"]["seed"]

            script = tmp_path / Path(case["output"]).stem
            script.mkdir()
            ref.run_script(record["call"], script)
            from_job = ref.model_bytes(written)
            assert from_job == ref.model_bytes(script / case["output"]), case["module"]
            assert from_job == ref.model_bytes(rerun), case["module"]
            assert not fingerprint_diff(case["models"], ref.fingerprint(written)), case["module"]
