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
