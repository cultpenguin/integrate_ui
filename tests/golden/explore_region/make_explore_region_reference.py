"""Golden reference for the Explore Region panel's "Posterior with depth" (docs/design/explore-region.md §8;
AGENT.md rule 2).

Run from the project root:

    uv run python tests/golden/explore_region/make_explore_region_reference.py

It writes `explore_region_reference.json` next to this file. `test_explore_region_reference.py` (pytest) compares
the route with the library and with a numpy reference of design §4; `explore_region.golden.test.ts` (vitest,
`tests/golden/vitest.config.mjs`) sends the stored wire bytes through the browser's parser and drawing code and
compares what is drawn with the same numbers.

No library figure aggregates several soundings (§8), so two checks:

1. One-sounding degenerate case against the Tier-1 figure `ig.plot_post_stats(f_post_h5, i_plot=i, im=k)`: for a
   region of the one sounding `i`, `value_pct[1]` with `stat='Median'` equals the figure's blue `Median` line (and
   with `stat='Mean'` its red `Mean` line), and the discrete `p_mean` equals the middle panel's `P_class` lines
   (computed by the library from the realizations; tolerance 1/n_accepted). The figure's x limits, x scale and
   colormap are read back too.
2. Numpy reference of every block of §4 (`np.nanpercentile`, `np.nanmean`, `np.argmax`, the documented seeded
   subsamples) on the library-written POST, for a set of regions, the fallback of the statistic and of the
   uncertainty, and the outside set.

The project, in a temporary folder, is written by the library: DATA.h5 (`ig.save_data_gaussian`), PRIOR.h5
(`ig.save_prior_model` M1 continuous resistivity with `clim` / `cmap`, M2 discrete lithology with `class_id`,
`class_name`, `clim`, `cmap`; `ig.save_prior_data` D1), POST.h5 (`ig.integrate_rejection`, then
`ig.integrate_posterior_stats(ip_range=...)`: the soundings left out of `ip_range` are NaN in every statistic, as
the library writes them). One labelled edit: the six M1 statistics are set to NaN below 31 m in every 13th sounding
(a depth-of-investigation blank, so that the per-layer counts differ). The fallback cases use copies of POST.h5
with statistics deleted (older files without `HarmonicMean`, files without `LogStd` / `Std`).
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import importlib.metadata
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import warnings
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from unittest import mock

import h5py
import numpy as np

os.environ.setdefault("MPLBACKEND", "Agg")  # before the library imports pyplot

HERE = Path(__file__).resolve().parent
REFERENCE = HERE / "explore_region_reference.json"
COMMAND = "uv run python tests/golden/explore_region/make_explore_region_reference.py"
URL = "/api/project/explore/region"

N_LINES, PER_LINE = 6, 70
N = N_LINES * PER_LINE
Z = [0.0, 2.0, 4.0, 6.5, 9.0, 12.0, 16.0, 20.0, 25.0, 31.0, 38.0, 46.0]  # M1 / M2 layer tops [m]
L = len(Z)
G = 10  # data numbers of D1
N_PRIOR = 5000
NR = 40  # realizations the inversion keeps per sounding (n_accepted)
CLIM = [1.0, 2000.0]  # PRIOR /M1 clim
CLASS_IDS = [1, 2, 3]
CLASS_NAMES = ["Clay", "Sand", "Gravel"]
CLASS_RGB = [[0.36, 0.55, 0.75], [0.93, 0.79, 0.35], [0.55, 0.35, 0.25]]
THRESHOLDS = (30.0, 300.0)  # Clay below 30 ohm-m, Gravel above 300
SKIPPED_EVERY, SKIPPED_AT = (
    17,
    3,
)  # sounding j with j % 17 == 3 is left out of ip_range: NaN statistics
DOI_EVERY, DOI_AT, DOI_FROM = 13, 6, 9  # j % 13 == 6: M1 statistics NaN from layer 9 (31 m) down
SEED = 20261110
# The rejection backend, explicit: the library otherwise reads `REJECTION_BACKEND` from the environment (the jax
# backend gives other draws, and importing jax draws from numpy's global random state; tests/golden/conftest.py)
BACKEND = "numpy"
QUANT = [5.0, 50.0, 95.0]
REGION_CURVES = 200  # design §4: k <= 200
STATS_ELEMENTS = 20_000_000  # design §4: the cap on n_selected x width
VALUE_STATS = ("HarmonicMean", "Median", "Mean", "LogMean")
FALLBACK = ("Median", "Mean", "LogMean")  # design §1

# Regions (file indices). A lasso holds runs along flight lines; a few scattered soundings too.
SMALL = sorted({*range(75, 101), *range(150, 166), *range(290, 301), 7, 212, 403})
BIG = sorted(
    {*range(20, 110), *range(150, 230), *range(300, 360), 3, 137, 263, 415}
)  # > 200: curves capped
ONE = 222  # line 3: the Tier-1 sounding (not skipped, not blanked)
ONE_BLANKED = 214  # 214 % 13 == 6: blanked below 31 m


def _check_fixture() -> None:
    assert ONE % SKIPPED_EVERY != SKIPPED_AT and ONE % DOI_EVERY != DOI_AT
    assert ONE_BLANKED % DOI_EVERY == DOI_AT and ONE_BLANKED % SKIPPED_EVERY != SKIPPED_AT
    assert len(BIG) > REGION_CURVES and N - len(BIG) > 0
    small = np.asarray(SMALL)
    assert np.any(small % SKIPPED_EVERY == SKIPPED_AT) and np.any(small % DOI_EVERY == DOI_AT)


# Cases: (name, file, request without `path` / `soundings`, region, rows cap or None, committed to the JSON).
# The cap replaces `REGION_STATS_ELEMENTS` by `cap x width` for that request (the route's subsample paths without a
# 20M-value file); the formula under test is the same.
CASES: list[tuple[str, str, dict[str, Any], list[int], int | None, bool]] = [
    ("m1_region", "POST.h5", {"model": 1}, SMALL, None, True),
    ("m2_region", "POST.h5", {"model": 2}, SMALL, None, True),
    ("m1_one_median", "POST.h5", {"model": 1, "stat": "Median"}, [ONE], None, True),
    ("m2_one", "POST.h5", {"model": 2}, [ONE], None, True),
    ("m1_fallback_median", "POST_noHM.h5", {"model": 1}, SMALL, None, True),
    ("m1_one_mean", "POST.h5", {"model": 1, "stat": "Mean"}, [ONE], None, False),
    ("m1_one_blanked", "POST.h5", {"model": 1, "stat": "Median"}, [ONE_BLANKED], None, False),
    ("m1_big", "POST.h5", {"model": 1, "stat": "HarmonicMean"}, BIG, None, False),
    ("m1_big_seed", "POST.h5", {"model": 1, "stat": "LogMean", "seed": 12345}, BIG, None, False),
    ("m1_capped", "POST.h5", {"model": 1, "stat": "Mean", "seed": 777}, BIG, 60, False),
    ("m1_no_compare", "POST.h5", {"model": 1, "compare": False}, SMALL, None, False),
    ("m2_big", "POST.h5", {"model": 2}, BIG, None, False),
    ("m2_capped", "POST.h5", {"model": 2, "seed": 4242}, BIG, 50, False),
    ("m2_no_compare", "POST.h5", {"model": 2, "compare": False}, SMALL, None, False),
    ("m1_fallback_mean", "POST_noHM_Median.h5", {"model": 1}, SMALL, None, False),
    ("m1_fallback_logmean", "POST_noHM_Median_Mean.h5", {"model": 1}, SMALL, None, False),
    (
        "m1_asked_mean_gets_median",
        "POST_noMean.h5",
        {"model": 1, "stat": "Mean"},
        SMALL,
        None,
        False,
    ),
    ("m1_unc_std", "POST_noLogStd.h5", {"model": 1}, SMALL, None, False),
    ("m1_unc_none", "POST_noUnc.h5", {"model": 1}, SMALL, None, False),
    ("m2_no_entropy", "POST_noEntropy.h5", {"model": 2}, SMALL, None, False),
]
# POST copies: file -> (model, statistics deleted)
VARIANTS = {
    "POST_noHM.h5": (1, ("HarmonicMean",)),
    "POST_noHM_Median.h5": (1, ("HarmonicMean", "Median")),
    "POST_noHM_Median_Mean.h5": (1, ("HarmonicMean", "Median", "Mean")),
    "POST_noMean.h5": (1, ("Mean",)),
    "POST_noLogStd.h5": (1, ("LogStd",)),
    "POST_noUnc.h5": (1, ("LogStd", "Std")),
    "POST_noEntropy.h5": (2, ("Entropy",)),
    "POST_noValueStats.h5": (1, VALUE_STATS),
}
TIER1 = [  # (case, model, figure line read back)
    ("m1_one_median", 1, "Median"),
    ("m1_one_mean", 1, "Mean"),
    ("m1_one_blanked", 1, "Median"),
    ("m2_one", 2, "P_class"),
]


# -- the synthetic project ----------------------------------------------------------------------------------


def layout() -> dict[str, np.ndarray]:
    """Geometry and the true log10 resistivity of every sounding (file order)."""
    k = np.repeat(np.arange(N_LINES), PER_LINE).astype(float)
    j = np.tile(np.arange(PER_LINE), N_LINES).astype(float)
    top = 1.0 + 0.9 * np.sin(j / 11.0 + k) + 0.3 * k / N_LINES
    bottom = 2.4 - 0.8 * np.cos(j / 9.0 - 0.7 * k)
    depth = 8.0 + 14.0 * (0.5 + 0.5 * np.sin(j / 17.0 + 0.4 * k))
    return {
        "UTMX": 520000.0 + 30.0 * j + 2.0 * np.sin(k),
        "UTMY": 6150000.0 + 250.0 * k + 3.0 * np.cos(j / 4.0),
        "LINE": 201.0 + k,
        "ELEVATION": 12.0 + 4.0 * np.sin(j / 13.0) + 0.5 * k,
        "log_rho": _profile(top, bottom, depth),
    }


def _profile(top: np.ndarray, bottom: np.ndarray, depth: np.ndarray) -> np.ndarray:
    """`[n, L]` log10 resistivity: `top` above `depth`, `bottom` below, a 3 m smooth transition."""
    z = np.asarray(Z)[None, :]
    s = 1.0 / (1.0 + np.exp(-(z - depth[:, None]) / 3.0))
    return (1.0 - s) * top[:, None] + s * bottom[:, None]


def prior_models() -> tuple[np.ndarray, np.ndarray]:
    """`(M1 [N_PRIOR, L] resistivity, M2 [N_PRIOR, L] lithology class id)`; M2 is M1 classified."""
    rng = np.random.default_rng(11)
    log_rho = _profile(
        rng.uniform(0.2, 3.2, N_PRIOR),
        rng.uniform(0.2, 3.2, N_PRIOR),
        rng.uniform(2.0, 40.0, N_PRIOR),
    )
    rho = 10.0**log_rho
    lith = np.where(rho < THRESHOLDS[0], 1, np.where(rho < THRESHOLDS[1], 2, 3)).astype(np.int64)
    return rho, lith


def forward(log_rho: np.ndarray) -> np.ndarray:
    """Toy data `[n, G]`: depth-weighted averages of log10 resistivity, deeper with the data number."""
    z = np.asarray(Z)
    centres = np.linspace(1.0, 40.0, G)
    kernel = np.exp(-0.5 * ((z[None, :] - centres[:, None]) / (4.0 + 0.4 * centres[:, None])) ** 2)
    kernel /= kernel.sum(axis=1, keepdims=True)
    return 10.0 ** (-2.0 - 0.5 * (log_rho @ kernel.T) - 0.15 * np.arange(G)[None, :])


def _skipped() -> np.ndarray:
    return np.arange(N) % SKIPPED_EVERY == SKIPPED_AT


def _blanked() -> np.ndarray:
    return np.arange(N) % DOI_EVERY == DOI_AT


def write_project(root: Path) -> None:
    """DATA, PRIOR and POST (plus the fallback copies) in `root`, written by the library (cwd: relative names)."""
    import integrate as ig

    geo = layout()
    rng = np.random.default_rng(7)
    d_true = forward(geo["log_rho"])
    d_obs = d_true * (1.0 + 0.04 * rng.standard_normal(d_true.shape))
    d_std = 0.04 * np.abs(d_true)
    rho, lith = prior_models()
    import integrate.integrate_plot as plot

    geus = np.asarray(plot.get_colormap_and_limits("resistivity")[0].colors)[:, :3]
    with (
        contextlib.chdir(root),
        contextlib.redirect_stdout(io.StringIO()),
        contextlib.redirect_stderr(io.StringIO()),  # the progress bars of integrate_posterior_stats
        warnings.catch_warnings(),
    ):
        warnings.simplefilter("ignore")
        geometry = {name: geo[name] for name in ("UTMX", "UTMY", "LINE", "ELEVATION")}
        ig.save_data_gaussian(
            d_obs, D_std=d_std, id=1, f_data_h5="DATA.h5", label="dB/dt", unit="V/Am^4",
            showInfo=-1, **geometry,
        )  # fmt: skip
        ig.save_prior_model(
            "PRIOR.h5", rho, im=1, name="Resistivity", x=np.asarray(Z), clim=np.asarray(CLIM),
            cmap=geus.T, is_discrete=0, showInfo=-1,
        )  # fmt: skip
        ig.save_prior_model(
            "PRIOR.h5", lith, im=2, name="Lithology", x=np.asarray(Z), is_discrete=1,
            class_id=np.asarray(CLASS_IDS), class_name=np.asarray([c.encode() for c in CLASS_NAMES]),
            clim=np.asarray([min(CLASS_IDS), max(CLASS_IDS)], dtype=float),
            cmap=np.asarray(CLASS_RGB).T, showInfo=-1,
        )  # fmt: skip
        ig.save_prior_data("PRIOR.h5", forward(np.log10(rho)), id=1, showInfo=-1)
        np.random.seed(SEED)
        ig.integrate_rejection(
            "PRIOR.h5", "DATA.h5", f_post_h5="POST.h5", id_use=[1], nr=NR, parallel=False, backend=BACKEND,
            updatePostStat=False, showInfo=-1, console_progress=False,
        )  # fmt: skip
        np.random.seed(SEED + 1)
        ig.integrate_posterior_stats(
            "POST.h5", ip_range=np.flatnonzero(~_skipped()), Ncpu=1, showInfo=0
        )
    with h5py.File(
        root / "POST.h5", "a"
    ) as f:  # the labelled edit: a depth-of-investigation blank in M1
        blank = _blanked()
        for name in ("Mean", "Median", "Std", "LogStd", "LogMean", "HarmonicMean"):
            values = f[f"M1/{name}"][()]
            values[blank, DOI_FROM:] = np.nan
            f[f"M1/{name}"][...] = values
    for name, (model, drop) in VARIANTS.items():
        shutil.copyfile(root / "POST.h5", root / name)
        with h5py.File(root / name, "a") as f:
            for stat in drop:
                del f[f"M{model}/{stat}"]


def manifest(root: Path) -> None:
    (root / "integrate_project.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "name": "explore region golden",
                "created": datetime(2026, 11, 10, tzinfo=UTC).isoformat(timespec="seconds"),
                "app_version": "0",
                "files": {},
            }
        )
    )


# -- the route ------------------------------------------------------------------------------------------------


def client_for(root: Path) -> Any:
    from fastapi.testclient import TestClient
    from integrate_ui.api.app import create_app

    client = TestClient(
        create_app(None, enable_jobs=False, read_only=True), base_url="http://localhost"
    )
    response = client.post("/api/project/open", json={"path": str(root)})
    if response.status_code != 200:
        raise AssertionError(f"open: {response.status_code} {response.text}")
    return client


@contextlib.contextmanager
def stats_cap(rows: int | None, width: int):
    """`REGION_STATS_ELEMENTS` = `rows x width` (None: unchanged)."""
    if rows is None:
        yield
        return
    from integrate_ui.adapter import data_arrays

    with mock.patch.object(data_arrays, "REGION_STATS_ELEMENTS", rows * width):
        yield


def post(client: Any, body: dict[str, Any]) -> Any:
    return client.post(URL, json=body)


def call(client: Any, body: dict[str, Any]) -> tuple[str, bytes]:
    """`(X-Array-Meta, body)` of one request."""
    response = post(client, body)
    if response.status_code != 200:
        raise AssertionError(f"{body}: {response.status_code} {response.text}")
    return response.headers["x-array-meta"], response.content


def decode(header: str, body: bytes) -> dict[str, Any]:
    """The blocks by name (`meta.blocks`), float64 copies of the float32 wire."""
    meta = json.loads(header)
    flat = np.frombuffer(body, dtype="<f4").astype(np.float64)
    total = sum(int(np.prod(b["shape"])) for b in meta["blocks"])
    if flat.size != total:
        raise AssertionError(f"body of {flat.size} floats, the blocks hold {total}")
    out: dict[str, Any] = {"meta": meta}
    for block in meta["blocks"]:
        size = int(np.prod(block["shape"]))
        out[block["name"]] = flat[block["offset"] : block["offset"] + size].reshape(block["shape"])
    return out


# -- the numpy reference (design §4, the documented formulas) ---------------------------------------------------


def documented_seed(path: str, model: int, unique: np.ndarray) -> int:
    """`region_seed`: the first 6 bytes of SHA-256(`"{path}\\0{model}\\0"` + sorted distinct int64 LE)."""
    digest = hashlib.sha256(f"{path}\0{model}\0".encode())
    digest.update(np.asarray(unique, dtype="<i8").tobytes())
    return int.from_bytes(digest.digest()[:6], "big")


def inside_subsample(seed: int, unique: np.ndarray, count: int) -> np.ndarray:
    """`unique[sort(default_rng(seed).choice(unique.size, count, replace=False))]`, all when count >= size."""
    if count >= unique.size:
        return unique
    return unique[np.sort(np.random.default_rng(seed).choice(unique.size, count, replace=False))]


def outside_subsample(seed: int, unique: np.ndarray, n: int, count: int) -> np.ndarray:
    """Design / task formula: `complement[sort(default_rng([seed, 1]).choice(complement.size, count,
    replace=False))]`, all of the complement when count >= its size. Built with the complement (the adapter
    computes it from ranks)."""
    complement = np.setdiff1d(np.arange(n, dtype=np.int64), unique)
    if count >= complement.size:
        return complement
    picks = np.random.default_rng([seed, 1]).choice(complement.size, count, replace=False)
    return complement[np.sort(picks)]


def _pct(rows: np.ndarray) -> np.ndarray:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # an all-NaN layer is NaN
        return np.nanpercentile(np.asarray(rows, dtype=np.float64), QUANT, axis=0)


class _Rows:
    """Stored rows of one POST file: each dataset read whole once (as stored), rows made float64, non-finite NaN."""

    def __init__(self, f: h5py.File) -> None:
        self.f = f
        self.cache: dict[str, np.ndarray] = {}

    def __call__(self, key: str, rows: np.ndarray) -> np.ndarray:
        if key not in self.cache:
            self.cache[key] = self.f[key][()]
        values = np.asarray(self.cache[key][rows], dtype=np.float64)
        values[~np.isfinite(values)] = np.nan
        return values


def reference(
    post: Path,
    model: int,
    stat: str | None,
    unique: np.ndarray,
    seed: int,
    cap: int | None,
    compare: bool,
) -> dict[str, Any]:
    """Every block of design §4 computed here with numpy from the stored per-sounding arrays."""
    with h5py.File(post, "r") as f:
        _rows = _Rows(f)
        group = f[f"M{model}"]
        stats = set(group.keys())
        n = int(f["T"].shape[0]) if "T" in f else int(f["i_use"].shape[0])
        discrete = "P" in stats
        if discrete:
            used, fell_back = "P", False
            unc = "Entropy" if "Entropy" in stats else None
            n_classes, layers = group["P"].shape[1:]
            width = n_classes * layers
        else:
            wanted = stat or "HarmonicMean"
            chain = list(dict.fromkeys((wanted, *FALLBACK, *VALUE_STATS)))
            present = [s for s in chain if s in stats]
            if not present:
                return {"error": 409}
            used, fell_back = present[0], present[0] != wanted
            unc = next((s for s in ("LogStd", "Std") if s in stats), None)
            layers = group[used].shape[1]
            width = layers
        cap_rows = max(1, (cap * width if cap is not None else STATS_ELEMENTS) // width)
        inside = inside_subsample(seed, unique, cap_rows)
        n_outside = n - unique.size if compare else 0
        outside = (
            outside_subsample(seed, unique, n, cap_rows) if n_outside else np.zeros(0, np.int64)
        )
        out: dict[str, Any] = {
            "stat": used,
            "stat_fallback": fell_back,
            "unc_source": unc,
            "seed": seed,
            "n_selected": int(unique.size),
            "n_stats": int(inside.size),
            "stats_subsampled": bool(inside.size < unique.size),
            "n_outside": int(n_outside),
            "n_outside_stats": int(outside.size),
            "outside_subsampled": bool(outside.size < n_outside),
            "inside": inside,
            "outside": outside,
        }
        ids = np.asarray(CLASS_IDS, dtype=np.float64)
        if discrete:
            for rows, prefix, mode in ((inside, "", "region_mode"), (outside, "out_", "out_mode")):
                if not rows.size:
                    continue
                p = _rows(f"M{model}/P", rows)
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", RuntimeWarning)
                    mean = np.nanmean(p, axis=0)
                empty = np.isnan(mean).all(axis=0)
                region_mode = ids[np.argmax(np.where(np.isnan(mean), -np.inf, mean), axis=0)]
                region_mode[empty] = np.nan
                out[f"{prefix}p_mean"] = mean
                out[mode] = region_mode
                out[f"{prefix}n_valid"] = np.isfinite(p).any(axis=1).sum(axis=0).astype(np.float64)
                if unc is not None:
                    out[f"{prefix}unc_pct"] = _pct(_rows(f"M{model}/{unc}", rows))
            out["n_curves"] = 0
        else:
            values = _rows(f"M{model}/{used}", inside)
            out["value_pct"] = _pct(values)
            out["n_valid"] = np.isfinite(values).sum(axis=0).astype(np.float64)
            chosen = inside_subsample(seed, inside, REGION_CURVES)
            out["curve_index"] = chosen.astype(np.float64)
            out["curves"] = _rows(f"M{model}/{used}", chosen)
            out["n_curves"] = int(chosen.size)
            if unc is not None:
                out["unc_pct"] = _pct(_rows(f"M{model}/{unc}", inside))
            if outside.size:
                rows = _rows(f"M{model}/{used}", outside)
                out["out_value_pct"] = _pct(rows)
                out["out_n_valid"] = np.isfinite(rows).sum(axis=0).astype(np.float64)
                if unc is not None:
                    out["out_unc_pct"] = _pct(_rows(f"M{model}/{unc}", outside))
    return out


BLOCKS_CONTINUOUS = ("value_pct", "n_valid", "curves", "curve_index", "unc_pct", "out_value_pct", "out_n_valid", "out_unc_pct")  # fmt: skip
BLOCKS_DISCRETE = ("p_mean", "region_mode", "n_valid", "unc_pct", "out_p_mean", "out_mode", "out_n_valid", "out_unc_pct")  # fmt: skip


# -- the Tier-1 figure ------------------------------------------------------------------------------------------


def library_figure(root: Path, post: str, i_plot: int, model: int) -> dict[str, Any]:
    """`ig.plot_post_stats(post, i_plot=i, im=k, hardcopy=False)` read back: the middle panel's lines (continuous:
    `Mean`, `Median`, their depths, x limits and scale; discrete: one `P_class` line per class and its colour),
    the realization panel's colormap and norm."""
    import integrate as ig
    import matplotlib.pyplot as plt
    from matplotlib.colors import LogNorm, to_hex

    plt.close("all")
    with (
        contextlib.chdir(root),
        contextlib.redirect_stdout(io.StringIO()),
        warnings.catch_warnings(),
    ):
        warnings.filterwarnings(
            "ignore", message="FigureCanvasAgg is non-interactive", category=UserWarning
        )
        ig.plot_post_stats(post, i_plot=i_plot, im=model, hardcopy=False)
    fig = plt.gcf()
    middle = fig.axes[1]
    lines = {line.get_label(): line for line in middle.get_lines()}
    meshes = [c for c in fig.axes[2].collections if c.get_array() is not None]
    if len(meshes) != 1:
        raise AssertionError(f"{post} #{i_plot} M{model}: {len(meshes)} realization meshes")
    mesh = meshes[0]
    cmap, norm = mesh.cmap, mesh.norm
    out: dict[str, Any] = {
        "call": f"ig.plot_post_stats('{post}', i_plot={i_plot}, im={model}, hardcopy=False)",
        "xlim": [float(v) for v in middle.get_xlim()],
        "xscale": middle.get_xscale(),
        "norm": {
            "vmin": float(norm.vmin),
            "vmax": float(norm.vmax),
            "log": isinstance(norm, LogNorm),
        },
        "lut": [to_hex(c) for c in cmap(np.linspace(0.0, 1.0, 256))],
    }
    if model == 1:
        out["z"] = np.asarray(lines["Median"].get_ydata(), dtype=np.float64)
        out["Median"] = np.asarray(lines["Median"].get_xdata(), dtype=np.float64)
        out["Mean"] = np.asarray(lines["Mean"].get_xdata(), dtype=np.float64)
    else:
        out["z"] = np.asarray(lines[CLASS_NAMES[0]].get_ydata(), dtype=np.float64)
        out["P_class"] = np.asarray(
            [lines[name].get_xdata() for name in CLASS_NAMES], dtype=np.float64
        )  # [C, L], class order of class_id
        out["class_colours"] = [to_hex(lines[name].get_color()) for name in CLASS_NAMES]
    plt.close(fig)
    return out


def library_scale_without_colour_attrs(root: Path) -> dict[str, Any]:
    """The x limits / scale of `plot_post_stats` and the route's clim / log for a PRIOR /M1 without `clim` and
    `cmap` (as `prior_model_layered` writes it): a library inconsistency the golden records (README)."""
    import integrate.integrate_plot as plot

    other = root / "bare"
    other.mkdir()
    for name in ("DATA.h5", "PRIOR.h5", "POST.h5"):
        shutil.copyfile(root / name, other / name)
    with h5py.File(other / "PRIOR.h5", "a") as f:
        del f["M1"].attrs["clim"]
        del f["M1"].attrs["cmap"]
    manifest(other)
    figure = library_figure(other, "POST.h5", ONE, 1)
    client = client_for(other)
    meta = json.loads(call(client, {"path": "POST.h5", "model": 1, "soundings": [ONE]})[0])
    client.close()
    clim, cmap = plot.h5_get_clim_cmap(str(other / "PRIOR.h5"), "/M1")
    return {
        "figure_xlim": figure["xlim"],
        "figure_norm": figure["norm"],
        "h5_get_clim_cmap": {"clim": [float(v) for v in clim], "cmap": str(cmap)},
        "route": {"clim": meta["clim"], "log": meta["log"], "colour_source": meta["colour_source"]},
    }


def pooled_frequency(root: Path, rows: np.ndarray) -> np.ndarray:
    """`[C, L]` the share of each class among all accepted realizations (PRIOR /M2 rows of `i_use`) of the soundings
    `rows` that have statistics (those left out of `ip_range` have none)."""
    rows = rows[~_skipped()[rows]]
    with h5py.File(root / "POST.h5", "r") as f:
        i_use = f["i_use"][()][rows]
    with h5py.File(root / "PRIOR.h5", "r") as f:
        m2 = f["M2"][()]
    pooled = m2[i_use.ravel()]  # [rows x n_accepted, L]
    return np.asarray([np.mean(pooled == c, axis=0) for c in CLASS_IDS], dtype=np.float64)


# -- the reference ----------------------------------------------------------------------------------------------


@dataclass
class Case:
    name: str
    file: str
    request: dict[str, Any]  # as sent first (soundings permuted)
    unique: np.ndarray
    cap: int | None
    committed: bool
    raw: tuple[str, bytes]
    again: tuple[str, bytes]  # the same region in another order, with duplicates
    decoded: dict[str, Any]
    expected: dict[str, Any]


@dataclass
class Build:
    reference: dict[str, Any]
    cases: dict[str, Case]
    figures: dict[str, dict[str, Any]]
    errors: dict[str, tuple[int, Any]]  # name -> (status, json body)
    bare_colours: dict[str, Any]
    n_accepted: int
    stored_one: dict[str, np.ndarray] = field(
        default_factory=dict
    )  # M1 statistics rows of ONE, M2 P of ONE
    # case -> [C, L] class frequency of the accepted realizations (PRIOR /M2 rows of i_use) pooled over the
    # statistics' soundings that have statistics (design §0 B)
    pooled: dict[str, np.ndarray] = field(default_factory=dict)


def _floats(values: Any) -> Any:
    """Nested lists, NaN as None (strict JSON)."""
    a = np.asarray(values, dtype=np.float64)
    if a.ndim == 0:
        v = float(a)
        return v if np.isfinite(v) else None
    return [_floats(v) for v in a]


def _wire(raw: tuple[str, bytes]) -> dict[str, str]:
    return {"header": raw[0], "body_b64": base64.b64encode(raw[1]).decode("ascii")}


def _again(indices: list[int]) -> list[int]:
    rng = np.random.default_rng(5)
    return [int(i) for i in rng.permutation([*indices, *indices[::3]])]


def _library_sha(module_file: str) -> str:
    try:
        out = subprocess.run(
            ["git", "-C", str(Path(module_file).parent), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return "unknown"
    return out.stdout.strip()


def build_case(root: Path, client: Any, spec: tuple[Any, ...]) -> Case:
    name, file, extra, region, cap, committed = spec
    sent = [int(i) for i in np.random.default_rng(3).permutation(region)]
    body: dict[str, Any] = {"path": file, **extra, "soundings": sent}
    model = int(extra["model"])
    unique = np.unique(np.asarray(region, dtype=np.int64))
    with h5py.File(root / file, "r") as f:
        group = f[f"M{model}"]
        width = int(np.prod(group["P"].shape[1:])) if "P" in group else L
    with stats_cap(cap, width):
        raw = call(client, body)
        again = call(client, {**body, "soundings": _again(sent)})
    seed = extra.get("seed", documented_seed(file, model, unique))
    expected = reference(
        root / file, model, extra.get("stat"), unique, seed, cap, extra.get("compare", True)
    )
    return Case(
        name=name,
        file=file,
        request=body,
        unique=unique,
        cap=cap,
        committed=committed,
        raw=raw,
        again=again,
        decoded=decode(*raw),
        expected=expected,
    )


def _expected_json(case: Case) -> dict[str, Any]:
    e = case.expected
    out: dict[str, Any] = {
        k: e[k]
        for k in (
            "stat",
            "stat_fallback",
            "unc_source",
            "seed",
            "n_selected",
            "n_stats",
            "stats_subsampled",
            "n_curves",
            "n_outside",
            "n_outside_stats",
            "outside_subsampled",
        )
    }
    for block in (*BLOCKS_CONTINUOUS, *BLOCKS_DISCRETE):
        if block in e:
            out[block] = _floats(e[block])
    return out


def _figure_json(fig: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in fig.items():
        out[key] = _floats(value) if isinstance(value, np.ndarray) else value
    return out


def build() -> Build:
    import integrate as ig
    import matplotlib

    matplotlib.use("Agg")
    _check_fixture()
    cases: dict[str, Case] = {}
    figures: dict[str, dict[str, Any]] = {}
    errors: dict[str, tuple[int, Any]] = {}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "project"
        root.mkdir()
        manifest(root)
        write_project(root)
        with h5py.File(root / "POST.h5", "r") as f:
            n_accepted = int(f["i_use"].shape[1])
            stored_one = {
                **{s: np.asarray(f[f"M1/{s}"][ONE], dtype=np.float64) for s in ("Median", "Mean")},
                "P": np.asarray(f["M2/P"][ONE], dtype=np.float64),
            }
        client = client_for(root)
        for spec in CASES:
            cases[spec[0]] = build_case(root, client, spec)
        for case_name, model, _ in TIER1:
            index = int(cases[case_name].unique[0])
            figures[case_name] = library_figure(root, "POST.h5", index, model)
        for name, body in (
            ("no_value_stats", {"path": "POST_noValueStats.h5", "model": 1, "soundings": SMALL}),
            ("empty_region", {"path": "POST.h5", "model": 1, "soundings": []}),
            ("out_of_range", {"path": "POST.h5", "model": 1, "soundings": [0, N]}),
        ):
            response = post(client, body)
            errors[name] = (response.status_code, response.json())
        client.close()
        bare = library_scale_without_colour_attrs(root)
        pooled = {
            name: pooled_frequency(root, cases[name].expected["inside"])
            for name in ("m2_region", "m2_big")
        }
    committed = {name: c for name, c in cases.items() if c.committed}
    reference_json = {
        "meta": {
            "library": "integrate_module",
            "library_version": importlib.metadata.version("integrate_module"),
            "library_git_sha": _library_sha(ig.__file__),
            "matplotlib_version": matplotlib.__version__,
            "generator": COMMAND,
            "rejection_backend": BACKEND,
            "upstream_calls": [
                "ig.save_data_gaussian(d_obs, D_std=d_std, id=1, ...)",
                "ig.save_prior_model('PRIOR.h5', M1, im=1, x=z, clim=clim, cmap=geus.T)",
                "ig.save_prior_model('PRIOR.h5', M2, im=2, is_discrete=1, class_id=..., class_name=..., cmap=...)",
                "ig.save_prior_data('PRIOR.h5', D1, id=1)",
                f"ig.integrate_rejection('PRIOR.h5', 'DATA.h5', f_post_h5='POST.h5', id_use=[1], nr={NR})",
                "ig.integrate_posterior_stats('POST.h5', ip_range=ip)",
                *[figures[c]["call"] for c, _, _ in TIER1],
                "np.nanpercentile(rows, [5, 50, 95], axis=0); np.nanmean(P_rows, axis=0); np.argmax",
            ],
            "n_soundings": N,
            "n_layers": L,
            "z": Z,
            "n_accepted": n_accepted,
            "classes": [
                {"id": i, "name": n, "rgb": c}
                for i, n, c in zip(CLASS_IDS, CLASS_NAMES, CLASS_RGB, strict=True)
            ],
            "clim": CLIM,
            "region_curves": REGION_CURVES,
            "one_sounding": ONE,
        },
        "cases": {
            name: {
                "file": c.file,
                "request": c.request,
                "wire": _wire(c.raw),
                "expected": _expected_json(c),
            }
            for name, c in committed.items()
        },
        "figures": {name: _figure_json(fig) for name, fig in figures.items() if name in committed},
    }
    return Build(
        reference=reference_json,
        cases=cases,
        figures=figures,
        errors=errors,
        bare_colours=bare,
        n_accepted=n_accepted,
        stored_one=stored_one,
        pooled=pooled,
    )


def build_reference() -> dict[str, Any]:
    return build().reference


def dumps(reference: dict[str, Any]) -> str:
    return json.dumps(reference, allow_nan=False, separators=(",", ":")) + "\n"


def main() -> int:
    text = dumps(build_reference())
    REFERENCE.write_text(text, encoding="utf-8")
    print(f"wrote {REFERENCE} ({len(text.encode()) / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
