"""Golden reference for the data browser's region data panel (docs/design/data-browser.md, "Region data panel",
its "Golden test" section; AGENT.md rule 2).

Run from the project root:

    uv run python tests/golden/data_region/make_region_reference.py

It writes `region_reference.json` next to this file. `test_region_reference.py` (pytest) compares the two routes
with the library; `region.golden.test.ts` (vitest, `tests/golden/vitest.config.mjs`) sends the stored wire bytes
through the browser's parsers and layout and compares them with the library numbers.

Steps, in a temporary project folder (all files written by the library's own writers and inversion):

- DATA.h5 (`ig.save_data_gaussian`): 360 soundings on 6 lines; `/D1` 12 data numbers with `d_std`, positive over
  5 decades, NaN in the last two data numbers of every 7th sounding; `/D2` 5 data numbers with a 3-D `Cd` and no
  `d_std`, the last data number NaN everywhere. PRIOR.h5 (`ig.save_prior_model`, `ig.save_prior_data`): 6000
  realizations (more than the route's 5000 quantile rows) of a 3-parameter toy model and its `/D1` (no `/D2`).
- POST.h5: `ig.integrate_rejection(PRIOR, DATA, id_use=[1], nr=60)`. POST_EMH.h5: a merged posterior of two
  flight-height intervals, `ig.integrate_rejection_em_height(..., height=h, Nbins=2, prior_data_fn=...)` (the
  library's own binning, interval priors, interval posteriors and `merge_posterior`).
- The routes, through the app (`create_app` + `TestClient`, the project opened as the web app does):
  `POST /api/project/data/region` and `.../region/posterior` for four cases (below). The body and `X-Array-Meta`
  are stored as sent.
- The library side of each case: `ig.load_data(DATA, id_arr=[id], ii=ii)` (d_obs, d_std, Cd) and
  `np.nanpercentile([5, 50, 95])`, `ig.load_prior_data(PRIOR, id_use=[id_prior], N_use=5000)` for the prior band,
  and, for each sounding the posterior route used, the posterior predicted data drawn by
  `ig.plot_data_prior_post(f_post, i_plot=j, nr=nr, id=1)`: the black lines of that figure, read back from its
  axes, and their median. A merged posterior is read as its docstring says: through the posterior of the
  sounding's interval (`f5_post_bin[k]`, `k` from `ig.em_height_bins` on the same heights).

All random draws are seeded (`np.random.seed` before every library call that draws), so the file is deterministic.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import importlib.metadata
import io
import json
import os
import subprocess
import sys
import tempfile
import warnings
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import h5py
import numpy as np

os.environ.setdefault("MPLBACKEND", "Agg")  # before the library imports pyplot

HERE = Path(__file__).resolve().parent
REFERENCE = HERE / "region_reference.json"
COMMAND = "uv run python tests/golden/data_region/make_region_reference.py"

N_LINES, PER_LINE = 6, 60
N = N_LINES * PER_LINE
G1, G2 = 12, 5
N_PRIOR = 6000
# the route's documented `n_prior_quantile_rows` (`prior_source` 'first_rows')
PRIOR_QUANTILE_ROWS = 5000
NR_STORED = 60  # realizations the inversion stores per sounding
NR = 30  # the posterior request's `nr`
N_CURVES = 40
MAX_SOUNDINGS = 50
QUANT = [5.0, 50.0, 95.0]
NAN_EVERY = 7  # sounding i with i % 7 == 3 has no value in the last two data numbers of /D1
EM_BINS = {"Nbins": 2, "n_min_bin": 100, "dh_max": 40.0, "dh_round": 0.5}
SEED = 20261104

# The big region: parts of three lines (a lasso holds runs along flight lines) and a few scattered soundings; sent
# unsorted and with duplicates (the route ignores them). It holds both flight-height intervals.
REGION = sorted(
    {*range(70, 128), *range(185, 236), *range(300, 331), 12, 47, 150, 271},
)
SMALL = [5, 6, 7, 8, 9, 200, 201]  # fewer soundings than n_curves: every curve drawn
# (name, path, prior, data id, region, n_curves, with the posterior route)
CASES = [
    ("post_d1", "POST.h5", None, 1, REGION, N_CURVES, True),
    ("data_d1_prior", "DATA.h5", "PRIOR.h5", 1, REGION, N_CURVES, False),
    ("data_d2_cd", "DATA.h5", "PRIOR.h5", 2, SMALL, N_CURVES, False),
    ("merged_d1", "POST_EMH.h5", None, 1, REGION, N_CURVES, True),
]


# -- the synthetic project --------------------------------------------------------------------------------


def layout() -> dict[str, np.ndarray]:
    """Geometry, flight height and the true model of every sounding (file order)."""
    k = np.repeat(np.arange(N_LINES), PER_LINE).astype(float)
    j = np.tile(np.arange(PER_LINE), N_LINES).astype(float)
    return {
        "UTMX": 500000.0 + 25.0 * j + 3.0 * np.sin(k),
        "UTMY": 6100000.0 + 200.0 * k + 4.0 * np.sin(j / 5.0),
        "LINE": 101.0 + k,
        "ELEVATION": 20.0 + 5.0 * np.sin(j / 11.0) + k,
        "height": 28.0 + 6.0 * k + 4.0 * np.sin(j / 7.0),
        "model": np.stack(
            [
                1.8 + 0.6 * np.sin(j / 9.0 + k),
                1.2 + 0.8 * np.cos(j / 13.0 - k),
                0.5 + 0.3 * np.sin(j / 5.0),
            ],
            axis=1,
        ),
    }


def forward(m: np.ndarray, height: np.ndarray | float) -> np.ndarray:
    """Toy decay curve [n, G1]: two log-resistivities blended at a depth-like weight, weaker with flight height."""
    late = np.linspace(0.0, 1.0, G1)[None, :]
    s = 1.0 / (1.0 + np.exp(-(late - m[:, 2:3]) * 8.0))
    log_rho = (1.0 - s) * m[:, 0:1] + s * m[:, 1:2]
    h = np.reshape(np.asarray(height, dtype=float), (-1, 1))
    return 10.0 ** (-3.0 - 4.0 * late - 0.5 * log_rho) * np.exp(-(h - 45.0) / 40.0)


def prior_models() -> np.ndarray:
    rng = np.random.default_rng(11)
    return np.column_stack(
        [
            rng.uniform(0.5, 3.5, N_PRIOR),
            rng.uniform(0.5, 3.5, N_PRIOR),
            rng.uniform(0.0, 1.0, N_PRIOR),
        ]
    )


def interval_prior_data(f_prior_data_h5: str) -> None:
    """`prior_data_fn` of `integrate_rejection_em_height`: `/D1` of an interval prior from its M1 and the flight
    height the library put in M2."""
    import integrate as ig

    with h5py.File(f_prior_data_h5, "r") as f:
        m = f["M1"][:]
        h = f["M2"][:].ravel()
    ig.save_prior_data(f_prior_data_h5, forward(m, h), id=1, force_delete=True, showInfo=-1)


def write_project(root: Path) -> dict[str, Any]:
    """DATA, PRIOR, POST and the merged POST_EMH in `root` (cwd during the library calls: relative names)."""
    import integrate as ig

    geo = layout()
    rng = np.random.default_rng(7)
    d_true = forward(geo["model"], geo["height"])
    d_obs = d_true * (1.0 + 0.05 * rng.standard_normal(d_true.shape))
    d_std = 0.05 * np.abs(d_true)
    gaps = np.arange(N) % NAN_EVERY == 3
    d_obs[gaps, -2:] = np.nan
    d_std[gaps, -2:] = np.nan
    late2 = np.linspace(0.0, 1.0, G2)[None, :]
    d2 = (1.0 + geo["model"][:, 0:1]) * (1.0 + 0.5 * late2) + 0.1 * rng.standard_normal((N, G2))
    d2[:, -1] = np.nan
    std2 = 0.05 + 0.02 * np.arange(G2)[None, :] + 0.01 * geo["model"][:, 1:2]
    cd2 = np.zeros((N, G2, G2))
    for g in range(G2):
        cd2[:, g, g] = std2[:, g] ** 2
    cd2[:, 0, 1] = cd2[:, 1, 0] = 0.001  # off-diagonal terms: only the diagonal is the noise

    out = io.StringIO()
    with contextlib.chdir(root), contextlib.redirect_stdout(out), warnings.catch_warnings():
        warnings.simplefilter("ignore")
        geometry = {name: geo[name] for name in ("UTMX", "UTMY", "LINE", "ELEVATION")}
        ig.save_data_gaussian(
            d_obs, D_std=d_std, id=1, f_data_h5="DATA.h5", label="dB/dt", unit="V/Am^4",
            showInfo=-1, **geometry,
        )  # fmt: skip
        ig.save_data_gaussian(
            d2, Cd=cd2, id=2, f_data_h5="DATA.h5", label="Ratio", showInfo=-1, **geometry
        )
        models = prior_models()
        ig.save_prior_model("PRIOR.h5", models, im=1, showInfo=-1)
        ig.save_prior_data("PRIOR.h5", forward(models, 45.0), id=1, showInfo=-1)
        np.random.seed(SEED)
        ig.integrate_rejection(
            "PRIOR.h5", "DATA.h5", f_post_h5="POST.h5", id_use=[1], nr=NR_STORED,
            parallel=False, updatePostStat=False, showInfo=-1, console_progress=False,
        )  # fmt: skip
        np.random.seed(SEED + 1)
        ig.integrate_rejection_em_height(
            "PRIOR.h5", "DATA.h5", f_post_h5="POST_EMH.h5", id_use=[1], nr=NR_STORED,
            parallel=False, prior_data_fn=interval_prior_data, height=geo["height"],
            updatePostStat=False, showInfo=-1, console_progress=False, seed=SEED, **EM_BINS,
        )  # fmt: skip
    return geo


# -- the library side -------------------------------------------------------------------------------------


def _pct(values: np.ndarray) -> np.ndarray:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # an all-NaN data number is NaN
        return np.nanpercentile(np.asarray(values, dtype=np.float64), QUANT, axis=0)


def library_observed(root: Path, data_id: int, ii: np.ndarray) -> dict[str, np.ndarray]:
    """d_obs and its noise of the soundings `ii` (sorted), as `ig.load_data` reads them."""
    import integrate as ig

    with contextlib.chdir(root), contextlib.redirect_stdout(io.StringIO()):
        data = ig.load_data("DATA.h5", id_arr=[data_id], ii=ii, showInfo=-1)
    d_obs = np.asarray(data["d_obs"][0], dtype=np.float64)
    if data["d_std"][0] is not None:
        d_std = np.asarray(data["d_std"][0], dtype=np.float64)
    else:  # as plot_data_prior_post: the square root of the diagonal of a 3-D Cd
        cd = np.asarray(data["Cd"][0], dtype=np.float64)[ii]
        d_std = np.sqrt(np.diagonal(cd, axis1=1, axis2=2))
    return {"d_obs": d_obs, "d_std": d_std, "id_prior": np.asarray(data["id_prior"][0])}


def library_prior_rows(root: Path, id_prior: int) -> np.ndarray | None:
    """The first `PRIOR_QUANTILE_ROWS` realizations of PRIOR `/D{id_prior}` (`ig.load_prior_data`), or None."""
    import integrate as ig

    with h5py.File(root / "PRIOR.h5", "r") as f:
        if f"D{id_prior}" not in f:
            return None
    with contextlib.chdir(root), contextlib.redirect_stdout(io.StringIO()):
        d, _ = ig.load_prior_data(
            "PRIOR.h5", id_use=[id_prior], N_use=PRIOR_QUANTILE_ROWS, Randomize=False, showInfo=-1
        )
    return np.asarray(d[0], dtype=np.float64)


def library_all_prior(root: Path, id_prior: int) -> np.ndarray:
    """Every realization of PRIOR `/D{id_prior}` (to show that the first-rows rule matters here)."""
    with h5py.File(root / "PRIOR.h5", "r") as f:
        return np.asarray(f[f"D{id_prior}"][:], dtype=np.float64)


def library_posterior_curves(root: Path, f_post: str, index: int, nr: int) -> np.ndarray:
    """`[nr, G]` the posterior predicted data `ig.plot_data_prior_post(f_post, i_plot=index, nr=nr, id=1)` draws
    (its black lines), read back from the figure."""
    import integrate as ig
    import matplotlib.pyplot as plt
    from matplotlib.colors import to_rgba

    plt.close("all")
    with (
        contextlib.chdir(root),
        contextlib.redirect_stdout(io.StringIO()),
        warnings.catch_warnings(),
    ):
        warnings.filterwarnings(
            "ignore", message="FigureCanvasAgg is non-interactive", category=UserWarning
        )
        np.random.seed(SEED + 2 + index)  # the prior curves of the figure are random; not used here
        ig.plot_data_prior_post(f_post, i_plot=index, nr=nr, id=1)
    fig = plt.gcf()
    black = [line for line in fig.axes[0].get_lines() if to_rgba(line.get_color()) == (0, 0, 0, 1)]
    plt.close(fig)
    if len(black) != nr:
        raise AssertionError(f"{f_post} #{index}: {len(black)} posterior curves, expected {nr}")
    return np.asarray([line.get_ydata() for line in black], dtype=np.float64)


def library_intervals(root: Path, height: np.ndarray) -> tuple[list[str], np.ndarray]:
    """`(f5_post_bin, interval of each sounding)` of the merged posterior: the library's own `em_height_bins` on
    the heights the inversion got, and the interval posteriors it recorded."""
    import integrate as ig

    edges, i_bin = ig.em_height_bins(
        height,
        n_bins=EM_BINS["Nbins"],
        dh_max=EM_BINS["dh_max"],
        dh_round=EM_BINS["dh_round"],
        n_min_bin=EM_BINS["n_min_bin"],
    )
    with h5py.File(root / "POST_EMH.h5", "r") as f:
        posts = [p.decode() if isinstance(p, bytes) else str(p) for p in f.attrs["f5_post_bin"]]
    if len(edges) - 1 != len(posts) or len(posts) < 2:
        raise AssertionError(f"expected {len(edges) - 1} >= 2 interval posteriors, got {posts}")
    return posts, np.asarray(i_bin, dtype=np.int64)


# -- the routes ---------------------------------------------------------------------------------------------


def manifest(root: Path) -> None:
    (root / "integrate_project.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "name": "region golden",
                "created": datetime(2026, 11, 4, tzinfo=UTC).isoformat(timespec="seconds"),
                "app_version": "0",
                "files": {},
            }
        )
    )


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


def call(client: Any, route: str, body: dict[str, Any]) -> tuple[str, bytes]:
    """`(X-Array-Meta, body)` of one POST array route."""
    response = client.post(f"/api/project/data/{route}", json=body)
    if response.status_code != 200:
        raise AssertionError(f"{route} {body.get('path')}: {response.status_code} {response.text}")
    return response.headers["x-array-meta"], response.content


def decode(header: str, body: bytes) -> dict[str, Any]:
    """The blocks by name (`meta.blocks`), float64 copies of the float32 wire."""
    meta = json.loads(header)
    flat = np.frombuffer(body, dtype="<f4").astype(np.float64)
    out: dict[str, Any] = {"meta": meta}
    for block in meta["blocks"]:
        size = int(np.prod(block["shape"]))
        out[block["name"]] = flat[block["offset"] : block["offset"] + size].reshape(block["shape"])
    return out


def sounding_median(client: Any, path: str, index: int, nr: int) -> np.ndarray:
    """The median over the predicted data `GET /api/project/data/sounding` returns for one sounding."""
    response = client.get(
        "/api/project/data/sounding", params={"path": path, "data": 1, "index": index, "nr": nr}
    )
    if response.status_code != 200:
        raise AssertionError(f"sounding {index}: {response.status_code}")
    blocks = decode(response.headers["x-array-meta"], response.content)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmedian(blocks["d_pred"], axis=0)


# -- the documented subsample (`region_seed`, `region_subsample` in the route's docstrings) ----------------


def documented_seed(path: str, data_id: int, unique: np.ndarray) -> int:
    digest = hashlib.sha256(f"{path}\0{data_id}\0".encode())
    digest.update(np.asarray(unique, dtype="<i8").tobytes())
    return int.from_bytes(digest.digest()[:6], "big")


def documented_subsample(seed: int, unique: np.ndarray, count: int) -> np.ndarray:
    if count >= unique.size:
        return unique
    picks = np.random.default_rng(seed).choice(unique.size, size=count, replace=False)
    return unique[np.sort(picks)]


# -- the reference ----------------------------------------------------------------------------------------


@dataclass
class Case:
    name: str
    path: str
    prior: str | None
    data: int
    request: dict[str, Any]
    unique: np.ndarray
    region: dict[str, Any]  # decoded route answer
    region_raw: tuple[str, bytes]
    region_again: tuple[str, bytes]  # same region, other order and duplicates
    library: dict[str, Any]  # the library's numbers
    posterior: dict[str, Any] | None = None
    posterior_raw: tuple[str, bytes] | None = None
    posterior_again: tuple[str, bytes] | None = None
    sounding_medians: dict[int, np.ndarray] = field(default_factory=dict)
    # merged posterior only: the median the library draws when the merged file itself is plotted (its shared
    # f5_prior is the first interval's), for the soundings of the other intervals; must differ from the right one
    shortcut_medians: dict[int, np.ndarray] = field(default_factory=dict)


@dataclass
class Build:
    reference: dict[str, Any]
    cases: dict[str, Case]
    height: np.ndarray
    interval: np.ndarray  # the library's interval of each sounding (merged posterior)
    post_bin: list[str]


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
    """The same region in another order, with duplicates."""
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


def build_case(
    root: Path,
    client: Any,
    spec: tuple[Any, ...],
    post_bin: list[str],
    interval: np.ndarray,
) -> Case:
    name, path, prior, data_id, region, n_curves, with_posterior = spec
    sent = [int(i) for i in np.random.default_rng(3).permutation(region)]
    body: dict[str, Any] = {"path": path, "data": data_id, "indices": sent, "n_curves": n_curves}
    if prior is not None:
        body["prior"] = prior
    region_raw = call(client, "region", body)
    region_again = call(client, "region", {**body, "indices": _again(sent)})
    unique = np.unique(np.asarray(region, dtype=np.int64))
    decoded = decode(*region_raw)
    obs = library_observed(root, data_id, unique)
    curve_index = decoded["curve_index"].astype(np.int64)
    curves = library_observed(root, data_id, curve_index)["d_obs"] if curve_index.size else None
    id_prior = int(obs["id_prior"])
    prior_rows = library_prior_rows(root, id_prior)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        library: dict[str, Any] = {
            "unique": unique,
            "obs_pct": _pct(obs["d_obs"]),
            "std_pct": _pct(obs["d_std"]),
            "n_valid": np.isfinite(obs["d_obs"]).sum(axis=0),
            "curves": curves,
            "id_prior": id_prior,
            "prior_pct": None if prior_rows is None else _pct(prior_rows),
            "n_prior_rows": 0 if prior_rows is None else int(prior_rows.shape[0]),
            "prior_pct_all_rows": None
            if prior_rows is None
            else _pct(library_all_prior(root, id_prior)),
            "seed": documented_seed(path, data_id, unique),
        }
    case = Case(
        name=name,
        path=path,
        prior=prior,
        data=data_id,
        request=body,
        unique=unique,
        region=decoded,
        region_raw=region_raw,
        region_again=region_again,
        library=library,
    )
    if with_posterior:
        pbody = {**body, "max_soundings": MAX_SOUNDINGS, "nr": NR}
        pbody.pop("n_curves")
        case.posterior_raw = call(client, "region/posterior", pbody)
        case.posterior_again = call(client, "region/posterior", {**pbody, "indices": _again(sent)})
        case.posterior = decode(*case.posterior_raw)
        post_index = case.posterior["post_index"].astype(np.int64)
        medians = []
        for j in post_index:
            f_post = post_bin[int(interval[j])] if path == "POST_EMH.h5" else path
            d_post = library_posterior_curves(root, f_post, int(j), NR)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                medians.append(np.nanmedian(d_post, axis=0))
            case.sounding_medians[int(j)] = sounding_median(client, path, int(j), NR)
            if path == "POST_EMH.h5" and interval[j] != 0:
                shortcut = library_posterior_curves(root, path, int(j), NR)
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", RuntimeWarning)
                    case.shortcut_medians[int(j)] = np.nanmedian(shortcut, axis=0)
        stacked = np.asarray(medians, dtype=np.float64).reshape(-1, G1)
        library["post_median"] = stacked
        library["post_pct"] = _pct(stacked)
        library["post_files"] = sorted(
            {post_bin[int(interval[j])] if path == "POST_EMH.h5" else path for j in post_index}
        )
    return case


def _case_json(case: Case) -> dict[str, Any]:
    lib = case.library
    out: dict[str, Any] = {
        "request": {k: v for k, v in case.request.items() if k != "indices"},
        "region": _wire(case.region_raw),
        "library": {
            "unique": [int(i) for i in lib["unique"]],
            "seed": lib["seed"],
            "id_prior": lib["id_prior"],
            "n_prior_rows": lib["n_prior_rows"],
            "obs_pct": _floats(lib["obs_pct"]),
            "std_pct": _floats(lib["std_pct"]),
            "n_valid": [int(v) for v in lib["n_valid"]],
            "curves": None if lib["curves"] is None else _floats(lib["curves"]),
            "prior_pct": None if lib["prior_pct"] is None else _floats(lib["prior_pct"]),
        },
    }
    if case.posterior_raw is not None:
        out["posterior"] = _wire(case.posterior_raw)
        out["library"]["post_median"] = _floats(lib["post_median"])
        out["library"]["post_pct"] = _floats(lib["post_pct"])
        out["library"]["post_files"] = lib["post_files"]
    return out


def build() -> Build:
    import integrate as ig
    import matplotlib

    matplotlib.use("Agg")
    cases: dict[str, Case] = {}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "project"
        root.mkdir()
        manifest(root)
        geo = write_project(root)
        post_bin, interval = library_intervals(root, geo["height"])
        client = client_for(root)
        for spec in CASES:
            cases[spec[0]] = build_case(root, client, spec, post_bin, interval)
        client.close()
    reference = {
        "meta": {
            "library": "integrate_module",
            "library_version": importlib.metadata.version("integrate_module"),
            "library_git_sha": _library_sha(ig.__file__),
            "matplotlib_version": matplotlib.__version__,
            "generator": COMMAND,
            "upstream_calls": [
                "ig.save_data_gaussian(d_obs, D_std=d_std, id=1, ...)",
                "ig.save_data_gaussian(d2, Cd=cd2, id=2, ...)",
                "ig.save_prior_model('PRIOR.h5', M, im=1); ig.save_prior_data('PRIOR.h5', D, id=1)",
                (
                    "ig.integrate_rejection('PRIOR.h5', 'DATA.h5', f_post_h5='POST.h5', id_use=[1], "
                    f"nr={NR_STORED})"
                ),
                (
                    "ig.integrate_rejection_em_height('PRIOR.h5', 'DATA.h5', "
                    f"f_post_h5='POST_EMH.h5', height=h, Nbins={EM_BINS['Nbins']}, "
                    f"n_min_bin={EM_BINS['n_min_bin']}, prior_data_fn=...)"
                ),
                "ig.load_data('DATA.h5', id_arr=[id], ii=ii)",
                f"ig.load_prior_data('PRIOR.h5', id_use=[id_prior], N_use={PRIOR_QUANTILE_ROWS})",
                f"ig.plot_data_prior_post(f_post, i_plot=j, nr={NR}, id=1)  # black lines",
                "ig.em_height_bins(h, ...)  # interval of each sounding of POST_EMH.h5",
                "np.nanpercentile(values, [5, 50, 95], axis=0)",
            ],
            "n_soundings": N,
            "n_data": {"D1": G1, "D2": G2},
            "n_prior": N_PRIOR,
            "quantiles": QUANT,
            "nr": NR,
            "max_soundings": MAX_SOUNDINGS,
            "n_curves": N_CURVES,
            "post_bin": post_bin,
            "interval_sizes": [int(np.sum(interval == k)) for k in range(len(post_bin))],
        },
        "cases": {name: _case_json(case) for name, case in cases.items()},
    }
    return Build(
        reference=reference,
        cases=cases,
        height=geo["height"],
        interval=interval,
        post_bin=post_bin,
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
