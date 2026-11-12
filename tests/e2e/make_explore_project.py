"""Write a small DATA / PRIOR / POST trio into a project folder for the Explore e2e tests (owner: qa).

    uv run --no-sync python tests/e2e/make_explore_project.py <project folder>

60 soundings on one survey line (`LINE` = 1) at UTM-size coordinates, a continuous `/M1` (10 layers) and a
discrete `/M2` (3 classes) with their POST statistics: the shape `tests/golden/explore_profile` uses, much smaller
(about 50 kB). Writes with h5py only (no `integrate` import: AGENT.md rule 3).
"""

import sys
from pathlib import Path

import h5py
import numpy as np

N = 60
Z1 = [0.0, 1.0, 2.5, 4.5, 7.0, 10.0, 14.0, 19.0, 25.0, 32.0]
Z2 = [0.0, 3.0, 8.0, 15.0, 25.0, 40.0]
CLASS_IDS = [1, 2, 3]
CLASS_NAMES = ["Sand", "Clay", "Till"]
CLASS_RGB = [[0.93, 0.79, 0.35], [0.36, 0.55, 0.75], [0.55, 0.35, 0.25]]


def main(root: Path) -> None:
    i = np.arange(N, dtype=float)
    x = 550000.0 + 12.0 * i
    y = 6200000.0 + 5.0 * i + 8.0 * np.sin(i / 4.0)
    elevation = 40.0 + 6.0 * np.sin(i / 9.0)
    geometry = (("UTMX", x), ("UTMY", y), ("ELEVATION", elevation), ("LINE", np.ones(N)))
    with h5py.File(root / "data.h5", "w") as f:
        for name, values in geometry:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["D1/d_obs"] = np.ones((N, 3))
    rng = np.random.default_rng(5)
    with h5py.File(root / "prior.h5", "w") as f:
        m1 = f.create_dataset("M1", data=10.0 ** (1 + 2 * rng.random((50, len(Z1)))))
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0
        m1.attrs["x"] = np.array(Z1)
        m1.attrs["z"] = np.array(Z1)
        m2 = f.create_dataset("M2", data=1.0 + np.arange(50 * len(Z2)).reshape(50, len(Z2)) % 3)
        m2.attrs["name"] = "Lithology"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = np.array(Z2)
        m2.attrs["z"] = np.array(Z2)
        m2.attrs["class_id"] = np.array(CLASS_IDS)
        m2.attrs["class_name"] = np.array([c.encode() for c in CLASS_NAMES])
        m2.attrs["clim"] = np.array([min(CLASS_IDS), max(CLASS_IDS)], dtype=float)
        m2.attrs["cmap"] = np.array(CLASS_RGB).T
    hm = 10.0 ** (1.5 + np.sin(i[:, None] / 7.0 + np.arange(len(Z1))[None, :] / 3.0))
    mode = (1 + (np.arange(N)[:, None] // 6 + np.arange(len(Z2))[None, :]) % 3).astype(float)
    with h5py.File(root / "post.h5", "w") as f:
        for name, values in geometry:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["T"] = np.full(N, 1.5)
        f["EV"] = np.zeros(N)
        f["M1/HarmonicMean"] = hm
        f["M1/Mean"] = hm * 1.08
        f["M1/Median"] = hm * 0.97
        f["M1/Std"] = np.full(hm.shape, 0.2)
        f["M2/Mode"] = mode
        f["M2/Entropy"] = np.full(mode.shape, 0.4)
        f["M2/P"] = np.stack([np.where(mode == c, 0.8, 0.1) for c in CLASS_IDS], axis=1)
        f.attrs["f5_prior"] = "prior.h5"
        f.attrs["f5_data"] = "data.h5"


if __name__ == "__main__":
    main(Path(sys.argv[1]))
