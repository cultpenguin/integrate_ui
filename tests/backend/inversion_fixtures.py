"""Tiny DATA and PRIOR files for the rejection sampler tests (generated with h5py in pytest's temp folder, never
committed; a few tens of kB).

PRIOR: `N` realizations of a 3-layer resistivity model `/M1` (12 depth cells, continuous, log-uniform 10..1000 Ω·m),
the layer count `/M2` (discrete, classes 1..3) and forward-modelled data computed from `/M1` with a made-up linear
"physics" (`/D1`: 6 values, `/D2`: 1 value). DATA: `NDP` soundings on 2 lines, observed data = the forward data of
chosen prior realizations plus 5 % noise, `gaussian` with `d_std` (or a 3-D / 2-D `Cd`, `cd=`).
"""

import json
from pathlib import Path

import h5py
import numpy as np

N = 3000
NDP = 24
NZ = 12
G1 = 6


def _forward(m: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    logm = np.log10(m)
    kernel = np.exp(-np.outer(np.arange(1, G1 + 1), np.arange(NZ)) / 4.0)
    kernel /= kernel.sum(axis=1, keepdims=True)
    d1 = 10 ** (logm @ kernel.T)  # (n, G1), positive
    d2 = logm[:, :3].mean(axis=1, keepdims=True)  # (n, 1)
    return d1, d2


def make_prior(
    path: Path, n: int = N, seed: int = 1, forward: bool = True, fast: bool = False
) -> Path:
    """`fast`: independent cells instead of layers (for a large PRIOR, built in well under a second)."""
    rng = np.random.default_rng(seed)
    layers = rng.integers(1, 4, n)
    if fast:
        m = 10 ** rng.uniform(1, 3, (n, NZ))
    else:
        m = np.empty((n, NZ))
        for i in range(n):
            cuts = np.sort(rng.choice(np.arange(1, NZ), layers[i] - 1, replace=False))
            values = 10 ** rng.uniform(1, 3, layers[i])
            m[i] = np.repeat(values, np.diff(np.r_[0, cuts, NZ]))
    with h5py.File(path, "w") as f:
        m1 = f.create_dataset("M1", data=m.astype("f4"))
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0
        m1.attrs["x"] = np.arange(NZ, dtype=float) * 5.0
        m2 = f.create_dataset("M2", data=layers[:, None].astype("f4"))
        m2.attrs["name"] = "Number of layers"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = np.array([0.0])
        m2.attrs["class_id"] = np.array([1, 2, 3])
        m2.attrs["class_name"] = np.array(["one", "two", "three"], dtype=h5py.string_dtype())
        if forward:
            d1, d2 = _forward(m)
            f["D1"] = d1
            f["D2"] = d2
    return path


def make_data(
    path: Path,
    prior: Path,
    ndp: int = NDP,
    cd: str | None = None,
    seed: int = 2,
    d2_values: int = 1,
) -> Path:
    """Observed data of `ndp` prior realizations of `prior` + 5 % noise. `cd`: None (d_std), `"3d"`, `"2d"`."""
    rng = np.random.default_rng(seed)
    with h5py.File(prior, "r") as f:
        step = max(1, min(7, f["M1"].shape[0] // ndp))
        m = f["M1"][: ndp * step : step].astype(float)
    d1, d2 = _forward(m)
    std1 = 0.05 * d1
    with h5py.File(path, "w") as f:
        f["UTMX"] = 500000.0 + 25.0 * np.arange(ndp)
        f["UTMY"] = 6200000.0 + 100.0 * (np.arange(ndp) >= ndp // 2)
        f["LINE"] = 1.0 + (np.arange(ndp) >= ndp // 2)
        f["ELEVATION"] = np.full(ndp, 20.0)
        f["D1/d_obs"] = d1 + rng.normal(size=d1.shape) * std1
        if cd is None:
            f["D1/d_std"] = std1
        elif cd == "3d":
            f["D1/Cd"] = np.array([np.diag(s**2) for s in std1])
        else:
            f["D1/Cd"] = np.diag(np.median(std1, axis=0) ** 2)
        f["D1"].attrs["noise_model"] = "gaussian"
        f["D1"].attrs["name"] = "TDEM"
        f["D2/d_obs"] = np.repeat(d2, d2_values, axis=1) + rng.normal(size=(ndp, d2_values)) * 0.05
        f["D2/d_std"] = np.full((ndp, d2_values), 0.05)
        f["D2"].attrs["noise_model"] = "gaussian"
        f["D2"].attrs["name"] = "Mean log-resistivity"
    return path


# -- a POST of a subset run, written directly (no sampler run): for the Decision jobs and the 3D view -------------

SUB_NX, SUB_NY = 7, 6  # soundings on a slightly sheared grid, 50 m apart
SUB_N = SUB_NX * SUB_NY
SUB_NP = 4  # realizations per sounding


def sub_id(ix: int, iy: int) -> int:
    return iy * SUB_NX + ix


# inverted, P = 1 for `SUB_QUERY`: a block of 6 interior soundings
SUB_HIGH = [sub_id(ix, iy) for iy in (2, 3, 4) for ix in (1, 2)]
# NOT inverted: the two columns next to the block (their /i_use rows would give P = 1 if they counted)
SUB_NOT_INVERTED = [sub_id(ix, iy) for iy in range(SUB_NY) for ix in (3, 4)]
SUB_INVERTED = [i for i in range(SUB_N) if i not in SUB_NOT_INVERTED]
SUB_SEED = sub_id(2, 3)
# resistivity > 100 Ohm m for at least 55 m of 0-60 m: true for a HIGH realization, false for a LOW one
SUB_QUERY = {
    "constraints": [
        {
            "im": 1,
            "value_comparison": ">",
            "value_threshold": 100.0,
            "thickness_comparison": ">=",
            "thickness_threshold": 55.0,
            "depth_min": 0.0,
            "depth_max": 60.0,
        }
    ]
}
# the thickness above 100 Ohm m in 0-60 m: 60 m in a HIGH realization, 0 in a LOW one
SUB_METRIC = {
    "im": 1,
    "value_comparison": ">",
    "value_threshold": 100.0,
    "thickness_mode": "cumulative",
    "depth_min": 0.0,
    "depth_max": 60.0,
}


def _runs(indices: list[int]) -> list[list[int]]:
    runs: list[list[int]] = []
    for i in sorted(indices):
        if runs and runs[-1][1] == i:
            runs[-1][1] = i + 1
        else:
            runs.append([i, i + 1])
    return runs


def make_subset_trio(root: Path, record: bool = True) -> Path:
    """`PRIOR.h5`, `DATA.h5` and `POST_sub.h5` in `root`: a POST as a subset run of the rejection sampler leaves it.

    Every sounding has `/i_use` rows and posterior statistics (`M1/Median`, `Mean`, `Std`), but only `SUB_INVERTED`
    were inverted: `/T` and `/EV` are NaN for `SUB_NOT_INVERTED`, whose `/i_use` rows are prior realizations above
    100 Ohm m everywhere (they would count as P = 1 for `SUB_QUERY`). `SUB_HIGH` (inverted) has such realizations
    too; the other inverted soundings have realizations below 100 Ohm m. `record`: the integrate-ui provenance
    names the subset (`run.soundings.runs`); else only the non-finite `/T` tells (the fallback).
    """
    prior = make_prior(root / "PRIOR.h5", n=400, seed=3)
    with h5py.File(prior, "r") as f:
        m1 = f["M1"][:].astype(float)
    high = np.flatnonzero(m1.min(axis=1) > 100.0)[:SUB_NP]
    low = np.flatnonzero(m1.max(axis=1) < 100.0)[:SUB_NP]
    assert high.size == low.size == SUB_NP
    i = np.arange(SUB_N)
    ix, iy = i % SUB_NX, i // SUB_NX
    x = 550000.0 + 50.0 * ix + 4.0 * iy
    y = 6200000.0 + 50.0 * iy + 3.0 * ix
    vectors = (("UTMX", x), ("UTMY", y), ("ELEVATION", 30.0 + 0.5 * i), ("LINE", 1.0 + iy))
    with h5py.File(root / "DATA.h5", "w") as f:
        for name, values in vectors:
            f[name] = np.asarray(values, dtype="f8")
        f["D1/d_obs"] = np.ones((SUB_N, G1))
        f["D1/d_std"] = np.full((SUB_N, G1), 0.1)
        f["D1"].attrs["noise_model"] = "gaussian"
    i_use = np.tile(low, (SUB_N, 1))
    i_use[SUB_HIGH + SUB_NOT_INVERTED] = high
    inverted = np.zeros(SUB_N, dtype=bool)
    inverted[SUB_INVERTED] = True
    models = m1[i_use]  # (N, NP, NZ)
    path = root / "POST_sub.h5"
    with h5py.File(path, "w") as f:
        for name, values in vectors:
            f[name] = np.asarray(values, dtype="f8")
        f["i_use"] = i_use.astype("i8")
        f["T"] = np.where(inverted, 1.0, np.nan)
        f["EV"] = np.where(inverted, -1.0, np.nan)
        f["M1/Median"] = np.median(models, axis=1)
        f["M1/Mean"] = models.mean(axis=1)
        f["M1/Std"] = models.std(axis=1)
        f.attrs["f5_prior"] = "PRIOR.h5"
        f.attrs["f5_data"] = "DATA.h5"
        if record:
            soundings = {"n_total": SUB_N, "n": len(SUB_INVERTED), "runs": _runs(SUB_INVERTED)}
            f.attrs["integrate_ui_provenance"] = json.dumps({"run": {"soundings": soundings}})
    return path
