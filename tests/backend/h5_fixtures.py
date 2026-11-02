"""Builders for the tiny HDF5 files the HTTP tests of the inspector use (generated with h5py, never committed)."""

from pathlib import Path

import h5py
import numpy as np

SIGNATURE = b"\x89HDF\r\n\x1a\n"
OUTSIDE_SECRET = "distinctive_outside_secret_xyzzy"


def make_data(path: Path) -> Path:
    with h5py.File(path, "w") as f:
        for name in ("UTMX", "UTMY", "ELEVATION", "LINE"):
            f[name] = np.arange(5, dtype="f8")
        f["D1/d_obs"] = np.ones((5, 3))
        f["D1"].attrs["noise_model"] = "gaussian"
        f.attrs["title"] = "demo"
    return path


def make_prior(path: Path) -> Path:
    with h5py.File(path, "w") as f:
        m1 = f.create_dataset("M1", data=np.ones((10, 5)))
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0
        m1.attrs["x"] = np.array([0.0, 10.0, 20.0, 30.0, 40.0, 50.0])
        m2 = f.create_dataset("M2", data=np.ones((10, 3)))
        m2.attrs["name"] = "Lithology"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = np.array([0.0, 5.0, 10.0, 15.0])
        m2.attrs["class_id"] = np.array([1, 2])
        m2.attrs["class_name"] = np.array(["Sand", "Clay"], dtype=h5py.string_dtype())
        f["D1"] = np.ones((10, 4))
    return path


def make_post(path: Path) -> Path:
    with h5py.File(path, "w") as f:
        f["i_use"] = np.zeros((4, 2), dtype="i4")
        f["T"] = np.zeros(4)
        f["EV"] = np.zeros(4)
    return path


def make_unknown(path: Path) -> Path:
    with h5py.File(path, "w") as f:
        f["something"] = np.arange(3)
    return path


def make_empty(path: Path) -> Path:
    with h5py.File(path, "w"):
        pass
    return path


def make_many(path: Path, count: int) -> Path:
    with h5py.File(path, "w") as f:
        for i in range(count):
            f.create_dataset(f"d{i:05d}", data=0)
    return path


def make_external_link(path: Path, target: Path) -> Path:
    """A file whose entry `ext` is an HDF5 external link to a dataset named `OUTSIDE_SECRET` in `target`."""
    with h5py.File(target, "w") as f:
        f[OUTSIDE_SECRET] = np.arange(3)
    with h5py.File(path, "w") as f:
        f["real"] = np.zeros(2)
        f["ext"] = h5py.ExternalLink(str(target), "/" + OUTSIDE_SECRET)
    return path


VORONOI_N, VORONOI_L = 12, 6
VORONOI_DEPTHS = np.array([0.0, 5.0, 10.0, 20.0, 30.0, 45.0])  # the PRIOR's `x` of M1: layer tops


def voronoi_median() -> np.ndarray:
    """`M1/Median` of `make_voronoi_trio`: 10 + i + 5 l, NaN below layer 3 of sounding 3, sounding 7 all NaN."""
    i = np.arange(VORONOI_N)
    median = 10.0 + i[:, None] + 5.0 * np.arange(VORONOI_L)[None, :]
    median[3, 4:] = np.nan
    median[7, :] = np.nan
    return median


def make_voronoi_trio(
    root: Path, *, data: str = "data.h5", duplicate_xy: bool = False, all_nan: bool = False
) -> None:
    """POST + DATA + PRIOR for the 3D Voronoi job: 12 soundings on a sheared 4 x 3 grid at UTM-size coordinates.

    `post.h5` names `prior.h5` and `data` (`f5_prior`, `f5_data`); M1 is continuous (Median, Mean, Std; 6 layers,
    PRIOR clim [5, 500]), M2 discrete (Mode, Entropy, P; 3 layers, classes 1..3). `duplicate_xy` puts sounding 1
    on sounding 0 (the library keeps the first sounding per location); `all_nan` makes `M1/Median` NaN everywhere
    (the library refuses).
    """
    i = np.arange(VORONOI_N)
    x = 550000.0 + 50 * (i % 4) + 3.0 * (i // 4)
    y = 6200000.0 + 50 * (i // 4) + 2.0 * (i % 4)
    if duplicate_xy:
        x[1], y[1] = x[0], y[0]
    elevation = 30.0 + i
    line = 1.0 + i // 4
    median = voronoi_median()
    if all_nan:
        median[:] = np.nan
    vectors = (("UTMX", x), ("UTMY", y), ("ELEVATION", elevation), ("LINE", line))
    with h5py.File(root / "data.h5", "w") as f:
        for name, values in vectors:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["D1/d_obs"] = np.ones((VORONOI_N, 3))
    with h5py.File(root / "post.h5", "w") as f:
        for name, values in vectors:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["i_use"] = np.zeros((VORONOI_N, 4), dtype="i8")
        f["T"] = np.ones(VORONOI_N)
        f["EV"] = np.zeros(VORONOI_N)
        f["M1/Median"] = median
        f["M1/Mean"] = median + 1.0
        f["M1/Std"] = 0.1 + 0.01 * median
        f["M2/Mode"] = (1 + (i[:, None] + np.arange(3)) % 3).astype("f8")
        f["M2/Entropy"] = np.full((VORONOI_N, 3), 0.5)
        f["M2/P"] = np.full((VORONOI_N, 3, 3), 1 / 3)
        f.attrs["f5_prior"] = "prior.h5"
        f.attrs["f5_data"] = data
    with h5py.File(root / "prior.h5", "w") as f:
        m1 = f.create_dataset("M1", data=np.ones((20, VORONOI_L)))
        m1.attrs["x"] = VORONOI_DEPTHS
        m1.attrs["is_discrete"] = 0
        m1.attrs["clim"] = np.array([5.0, 500.0])
        m2 = f.create_dataset("M2", data=np.ones((20, 3)))
        m2.attrs["x"] = np.array([0.0, 10.0, 20.0])
        m2.attrs["is_discrete"] = 1
        m2.attrs["class_id"] = np.array([1, 2, 3])
        m2.attrs["class_name"] = np.array(["a", "b", "c"], dtype=h5py.string_dtype())
