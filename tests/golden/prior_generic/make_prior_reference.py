"""Golden reference of the generic prior module (ADR-0014 "Known limits"; prior-generic.md §4, §5).

For each of the four offered generators, one small case (N = 200, a 31-node depth grid, a fixed seed; layered twice:
chi2 layers, and the log-normal resistivity marginal) goes through the app's own route `POST /api/modules/{id}/call` (`create_app` + `TestClient`, a temporary project opened as the web
app opens it). The route answers the Copy-as-Python text; that text is run **as a plain script** in a fresh
interpreter in an empty temporary folder, and the `/M*` datasets of the file it writes are fingerprinted:

- `shape`, `dtype`, `sha256` of the raw bytes;
- `head`: the first two realizations, values (NaN as null);
- `sum` (float64, NaN ignored) and `nan_count`.

Nothing of the library's output is committed but these fingerprints (a few kB). Run from the project root:

    uv run python tests/golden/prior_generic/make_prior_reference.py

and review the diff of `prior_reference.json` before committing it (README.md).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
from importlib.metadata import version
from pathlib import Path
from typing import Any

import h5py
import numpy as np

HERE = Path(__file__).resolve().parent
REFERENCE = HERE / "prior_reference.json"

# One case per offered generator (prior-generic.md §2), layered twice. Layered takes the chi2 branch here, and its
# log-normal RHO_dist (db571a7): the backend test of the write path (tests/backend/test_module_jobs.py) already runs
# the uniform branch.
CASES: list[dict[str, Any]] = [
    {
        "module": "prior_model_layered",
        "params": {
            "lay_dist": "chi2",
            "NLAY_deg": 4,
            "RHO_max": 3000,
            "z_max": 30,
            "N": 200,
            "seed": 2718,
        },
        "output": "PRIOR_golden_layered.h5",
    },
    {
        # The log-normal resistivity marginal works since db571a7 (median RHO_mean, log-std RHO_std / RHO_mean).
        "module": "prior_model_layered",
        "params": {
            "RHO_dist": "lognormal",
            "RHO_mean": 100,
            "RHO_std": 80,
            "z_max": 30,
            "N": 200,
            "seed": 14142,
        },
        "output": "PRIOR_golden_layered_lognormal.h5",
    },
    {
        "module": "prior_model_smooth",
        "params": {"z_max": 30, "N": 200, "seed": 31415},
        "output": "PRIOR_golden_smooth.h5",
    },
    {
        "module": "prior_model_blocky",
        "params": {"z_max": 30, "N": 200, "seed": 27182},
        "output": "PRIOR_golden_blocky.h5",
    },
    {
        "module": "prior_model_sharp",
        "params": {"z_max": 30, "N": 200, "seed": 16180},
        "output": "PRIOR_golden_sharp.h5",
    },
]

SCRIPT_TIMEOUT = 300


def script_env() -> dict[str, str]:
    return {**os.environ, "MPLBACKEND": "Agg", "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"}


def run_script(python: str, folder: Path) -> None:
    """The Copy-as-Python text as a plain script (`python -c`), in `folder`."""
    subprocess.run(
        [sys.executable, "-c", python],
        cwd=folder,
        env=script_env(),
        check=True,
        timeout=SCRIPT_TIMEOUT,
        capture_output=True,
    )


def model_bytes(path: Path) -> dict[str, bytes]:
    """The raw bytes of every `/M*` dataset."""
    with h5py.File(path, "r") as handle:
        return {k: handle[k][...].tobytes() for k in sorted(handle) if k.startswith("M")}


def _plain(values: np.ndarray) -> list[float | int | None]:
    out: list[float | int | None] = []
    for v in values.ravel().tolist():
        out.append(None if isinstance(v, float) and math.isnan(v) else v)
    return out


def fingerprint(path: Path) -> dict[str, Any]:
    out: dict[str, Any] = {}
    with h5py.File(path, "r") as handle:
        for key in sorted(handle):
            if not key.startswith("M"):
                continue
            data = handle[key][...]
            as_float = data.astype(np.float64)
            out[key] = {
                "shape": list(data.shape),
                "dtype": str(data.dtype),
                "sha256": hashlib.sha256(data.tobytes()).hexdigest(),
                "head": _plain(data[:2]),
                "sum": float(np.nansum(as_float)),
                "nan_count": int(np.isnan(as_float).sum()),
            }
    return out


def call_texts() -> list[dict[str, Any]]:
    """The call route's answer for every case (a temporary empty project is open)."""
    from fastapi.testclient import TestClient
    from integrate_ui.api.app import create_app

    with tempfile.TemporaryDirectory() as tmp:
        project = Path(tmp) / "project"
        project.mkdir()
        with TestClient(create_app(), base_url="http://localhost") as client:
            opened = client.post("/api/project/open", json={"path": str(project)})
            opened.raise_for_status()
            answers = []
            for case in CASES:
                body = {"params": case["params"], "output": case["output"]}
                response = client.post(f"/api/modules/{case['module']}/call", json=body)
                response.raise_for_status()
                answer = response.json()
                if not answer["valid"]:
                    raise SystemExit(
                        f"{case['module']}: the spec refuses the case: {answer['errors']}"
                    )
                answers.append(answer)
            return answers


def build_reference() -> dict[str, Any]:
    cases = []
    for case, answer in zip(CASES, call_texts(), strict=True):
        with tempfile.TemporaryDirectory() as tmp:
            run_script(answer["python"], Path(tmp))
            models = fingerprint(Path(tmp) / case["output"])
        cases.append(
            {**case, "call_line": answer["call_line"], "python": answer["python"], "models": models}
        )
    return {
        "meta": {
            "generator": "tests/golden/prior_generic/make_prior_reference.py",
            "integrate_module_version": version("integrate_module"),
            "numpy_version": np.__version__,
            "note": "fingerprints of the /M* datasets written by the Copy-as-Python text run as a plain script",
        },
        "cases": cases,
    }


def dumps(reference: dict[str, Any]) -> str:
    return json.dumps(reference, indent=1, allow_nan=False) + "\n"


if __name__ == "__main__":
    REFERENCE.write_text(dumps(build_reference()), encoding="utf-8")
    print(f"wrote {REFERENCE}")
