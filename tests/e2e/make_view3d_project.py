"""Write a DATA / PRIOR / POST trio for the 3D tab's browser tests (owner: qa).

    uv run --no-sync python tests/e2e/make_view3d_project.py <project folder> [--perf NX NY NZ]
    uv run --no-sync python tests/e2e/make_view3d_project.py <project folder> --expect

`--expect` reads the POST the default run wrote and prints, as JSON, what a stride-1 build of `/M1` must show:
for LogStd and Std the extent and the p5 / p95 (`np.nanpercentile` over the cells with a finite value and a
finite uncertainty, view-3d §0) and `n_unc_missing`.

Default (e2e, a11y, visual; about 200 kB): 80 soundings on a jittered 10 x 8 grid with 50 m spacing at UTM-size
coordinates, five models with the POST statistics `integrate_posterior_stats` writes:

- `/M1` Resistivity, continuous on a log scale, 12 layers: Median, Mean, Std and LogStd. The soundings with
  `i % 9 == 4` are NaN below layer 8 (DOI). LogStd runs smoothly from about 0.03 to 0.6 decades; Std is the
  same spread in Ohm-m (about 0.6 to 1500, so max / min >= 100 and its slider is log-spaced, view-3d §3.1).
  `MISSING` cells have a finite value and a NaN LogStd and Std: `n_unc_missing` is 7 at every stride-1 build.
- `/M2` Lithology, discrete (3 classes), 6 layers: Mode, Entropy (0.05 to 0.95, no NaN) and P.
- `/M3` Chargeability, continuous, 4 layers: Median and Mean only (no uncertainty: the checkbox is disabled with
  its reason, view-3d §3.1).
- `/M4` Conductivity, continuous on a log scale, 4 layers: Median, LogStd and a Std that is NaN everywhere. A build
  reads LogStd; choosing Std in the rail makes the library refuse the second call (`ValueError: ... /M4/Std is NaN
  for all selected soundings`), so that build has no block and the job status has `uncertainty_note`.
- `/M5` Porosity, continuous, 4 layers: Median and a Std of 0.2 in every cell (the flat range: the range controls
  are disabled with their reason).

`--perf NX NY NZ` writes only `/M1` (Median, LogStd, Std) on a hexagonal NX x NY grid with NZ layers and a DOI,
the shape of viz-dev's `hexModel` in `src/web/src/viz/voronoi3d/testFixtures.ts` (NX = NY = 40, NZ = 64 there:
1600 columns, about 70 k finite layer cells). The server's suggested stride is 1 for every size up to
1.5 M layer cells (`VORONOI_DEFAULT_LAYER_CELLS`).

Writes with h5py only (no `integrate` import: AGENT.md rule 3). Deterministic.
"""

import json
import sys
from pathlib import Path

import h5py
import numpy as np

N_X, N_Y, SPACING = 10, 8, 50.0
N = N_X * N_Y
X0, Y0 = 550000.0, 6200000.0
Z1 = [0.0, 1.0, 2.5, 4.5, 7.0, 10.0, 14.0, 19.0, 25.0, 32.0, 40.0, 50.0]
Z2 = [0.0, 3.0, 8.0, 15.0, 25.0, 40.0]
Z3 = [0.0, 5.0, 12.0, 22.0]
CLASS_IDS = [1, 2, 3]
CLASS_NAMES = ["Sand", "Clay", "Till"]
CLASS_RGB = [[0.93, 0.79, 0.35], [0.36, 0.55, 0.75], [0.55, 0.35, 0.25]]
# (sounding, layer) with a finite value and no uncertainty (none of them below a DOI)
MISSING = [(0, 0), (3, 2), (17, 5), (22, 1), (41, 7), (58, 3), (79, 0)]


def write_data(root: Path, geometry: tuple[tuple[str, np.ndarray], ...], n: int) -> None:
    with h5py.File(root / "data.h5", "w") as f:
        for name, values in geometry:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["D1/d_obs"] = np.ones((n, 3))


def write_geometry(f: h5py.File, geometry: tuple[tuple[str, np.ndarray], ...], n: int) -> None:
    for name, values in geometry:
        f[name] = np.asarray(values, dtype="f8")[:, None]
    f["T"] = np.full(n, 1.5)
    f["EV"] = np.zeros(n)
    f.attrs["f5_prior"] = "prior.h5"
    f.attrs["f5_data"] = "data.h5"


def resistivity_prior(f: h5py.File, z: list[float] | np.ndarray) -> None:
    rng = np.random.default_rng(5)
    m1 = f.create_dataset("M1", data=10.0 ** (rng.random((50, len(z))) * 3))
    m1.attrs["name"] = "Resistivity"
    m1.attrs["is_discrete"] = 0
    m1.attrs["x"] = np.asarray(z, dtype=float)
    m1.attrs["z"] = np.asarray(z, dtype=float)
    m1.attrs["clim"] = np.array([1.0, 1000.0])


def main(root: Path) -> None:
    i = np.arange(N)
    col, row = i % N_X, i // N_X
    x = X0 + SPACING * col + 9.0 * np.sin(1.3 * i + 0.4)
    y = Y0 + SPACING * row + 7.0 * np.cos(0.7 * i + 1.1)
    elevation = 40.0 + 8.0 * np.sin(col / 3.0) - 0.04 * (y - Y0)
    geometry = (("UTMX", x), ("UTMY", y), ("ELEVATION", elevation), ("LINE", 1.0 + row))
    write_data(root, geometry, N)
    with h5py.File(root / "prior.h5", "w") as f:
        resistivity_prior(f, Z1)
        m2 = f.create_dataset("M2", data=1.0 + np.arange(50 * len(Z2)).reshape(50, len(Z2)) % 3)
        m2.attrs["name"] = "Lithology"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = np.array(Z2)
        m2.attrs["z"] = np.array(Z2)
        m2.attrs["class_id"] = np.array(CLASS_IDS)
        m2.attrs["class_name"] = np.array([c.encode() for c in CLASS_NAMES])
        m2.attrs["clim"] = np.array([min(CLASS_IDS), max(CLASS_IDS)], dtype=float)
        m2.attrs["cmap"] = np.array(CLASS_RGB).T
        m3 = f.create_dataset("M3", data=1.0 + np.arange(50 * len(Z3)).reshape(50, len(Z3)) % 7)
        m3.attrs["name"] = "Chargeability"
        m3.attrs["is_discrete"] = 0
        m3.attrs["x"] = np.array(Z3)
        m3.attrs["z"] = np.array(Z3)
        for key, name in (("M4", "Conductivity"), ("M5", "Porosity")):
            m = f.create_dataset(key, data=1.0 + np.arange(50 * len(Z3)).reshape(50, len(Z3)) % 5)
            m.attrs["name"] = name
            m.attrs["is_discrete"] = 0
            m.attrs["x"] = np.array(Z3)
            m.attrs["z"] = np.array(Z3)

    k1 = np.arange(len(Z1))[None, :].astype(float)
    fi = i[:, None].astype(float)
    log_median = 1.5 + 0.9 * np.sin(fi / 7.0 + k1 / 3.0) * np.cos(col[:, None] / 4.0)
    median = 10.0**log_median
    median[i % 9 == 4, 8:] = np.nan
    # smooth, grows with depth: about 0.03 at the top to 0.6 decades at the bottom
    logstd = 0.03 + 0.5 * (k1 / (len(Z1) - 1)) ** 1.5 + 0.07 * (1 + np.sin(fi / 5.0 + k1 / 2.0))
    logstd = np.broadcast_to(logstd, median.shape).copy()
    std = median * (10.0**logstd - 1.0)
    for s, k in MISSING:
        assert np.isfinite(median[s, k]), (s, k)
        logstd[s, k] = np.nan
        std[s, k] = np.nan
    logstd[~np.isfinite(median)] = np.nan
    std[~np.isfinite(median)] = np.nan

    k2 = np.arange(len(Z2))[None, :]
    mode = (1 + (i[:, None] // 6 + k2) % 3).astype(float)
    entropy = 0.5 + 0.45 * np.sin(fi / 6.0 + k2 / 1.7) * np.cos(row[:, None] / 3.0)
    with h5py.File(root / "post.h5", "w") as f:
        write_geometry(f, geometry, N)
        f["M1/Median"] = median
        f["M1/Mean"] = median * 1.08
        f["M1/Std"] = std
        f["M1/LogStd"] = logstd
        f["M2/Mode"] = mode
        f["M2/Entropy"] = entropy
        f["M2/P"] = np.stack([np.where(mode == c, 0.8, 0.1) for c in CLASS_IDS], axis=1)
        charge = 2.0 + np.sin(fi / 8.0 + np.arange(len(Z3))[None, :])
        f["M3/Median"] = charge
        f["M3/Mean"] = charge * 1.05
        f["M4/Median"] = charge * 10.0
        f["M4/LogStd"] = 0.1 + 0.05 * charge
        f["M4/Std"] = np.full(charge.shape, np.nan)
        f["M5/Median"] = charge / 10.0
        f["M5/Std"] = np.full(charge.shape, 0.2)


def perf(root: Path, nx: int, ny: int, nz: int) -> None:
    """viz-dev's `hexModel(nx, ny, nz, 50, { uncertainty: "LogStd" })`, written as files for the real pipeline."""
    r = 50.0
    w = np.sqrt(3.0) * r
    j, i = np.divmod(np.arange(nx * ny), nx)
    cx = i * w + np.where(j % 2 == 1, w / 2, 0.0)
    cy = j * 1.5 * r
    n = nx * ny
    z = np.array([k * 2 + 0.02 * k * k for k in range(nz)])
    elevation = 20 * np.sin(cx / 900) * np.cos(cy / 700) + 5 * np.sin(cx / 130)
    geometry = (
        ("UTMX", X0 + cx),
        ("UTMY", Y0 + cy),
        ("ELEVATION", 40.0 + elevation),
        ("LINE", 1.0 + j),
    )
    write_data(root, geometry, n)
    with h5py.File(root / "prior.h5", "w") as f:
        resistivity_prior(f, z)
    k = np.arange(nz)[None, :].astype(float)
    doi = np.floor(nz * (0.7 + 0.25 * np.sin(cx / 400 + cy / 300)))[:, None]
    values = 50 + 40 * np.sin(cx[:, None] / 600 + k / 9) * np.cos(cy[:, None] / 500 - k / 13)
    values = np.where(k >= doi, np.nan, values)
    rng = np.random.default_rng(12345)
    t = 0.5 + 0.5 * np.sin(cx[:, None] / 700 - cy[:, None] / 900 + k / 7) * np.cos(k / 11)
    logstd = 0.02 + 0.58 * t + (k / nz) * 0.1
    logstd[rng.random(logstd.shape) < 0.02] = np.nan
    logstd[~np.isfinite(values)] = np.nan
    with h5py.File(root / "post.h5", "w") as f:
        write_geometry(f, geometry, n)
        f["M1/Median"] = values
        f["M1/LogStd"] = logstd
        f["M1/Std"] = values * (10.0**logstd - 1.0)


def expect(root: Path) -> None:
    out: dict[str, object] = {}
    with h5py.File(root / "post.h5", "r") as f:
        value = f["M1/Median"][()]
        for stat in ("LogStd", "Std"):
            sigma = f[f"M1/{stat}"][()]
            both = np.isfinite(value) & np.isfinite(sigma)
            cells = sigma[both]
            out[stat] = {
                "range": [float(cells.min()), float(cells.max())],
                "percentiles": [float(np.percentile(cells, 5)), float(np.percentile(cells, 95))],
            }
        out["n_unc_missing"] = int(np.sum(np.isfinite(value) & ~np.isfinite(f["M1/LogStd"][()])))
    print(json.dumps(out))


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    if len(sys.argv) == 3 and sys.argv[2] == "--expect":
        expect(folder)
    elif len(sys.argv) == 6 and sys.argv[2] == "--perf":
        perf(folder, int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]))
    elif len(sys.argv) == 2:
        main(folder)
    else:
        sys.exit(__doc__)
