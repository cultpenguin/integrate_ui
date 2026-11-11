"""Tiny DATA and PRIOR files for the rejection sampler tests (generated with h5py in pytest's temp folder, never
committed; a few tens of kB).

PRIOR: `N` realizations of a 3-layer resistivity model `/M1` (12 depth cells, continuous, log-uniform 10..1000 Ω·m),
the layer count `/M2` (discrete, classes 1..3) and forward-modelled data computed from `/M1` with a made-up linear
"physics" (`/D1`: 6 values, `/D2`: 1 value). DATA: `NDP` soundings on 2 lines, observed data = the forward data of
chosen prior realizations plus 5 % noise, `gaussian` with `d_std` (or a 3-D / 2-D `Cd`, `cd=`).
"""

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
