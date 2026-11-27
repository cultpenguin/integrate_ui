"""Golden reference for the Ask tab's answer map (docs/design/ask.md §4.3 and §12 "qa"; ADR-0018; AGENT.md rule 2).

Run from the project root:

    uv run python tests/golden/ask_map/make_ask_reference.py

It writes `ask_reference.json` next to this file. `test_ask_reference.py` (pytest) compares the app's maps with the
library's figures and checks that a fresh run still gives the committed JSON; `ask_map.golden.test.ts` (vitest,
`tests/golden/vitest.config.mjs`) sends the stored wire through the browser's parser and colour code and compares
every point's colour with the figure's.

The project, in a temporary folder: PRIOR.h5 written by the library (`ig.save_prior_model`, M2 discrete with 40
layers of 1 m and classes 1, 2, 3) and two POST files written here with h5py, because the queries read nothing but
`/i_use`, the coordinates and the `f5_prior` attribute, and hand-chosen `/i_use` rows make the answers
hand-checkable (README.md):

- `POST.h5`: every sounding inverted (`/T` finite). Sounding i has `K[i]` of its 20 realizations from the "thick"
  pool (class 2 thickness in 0-30 m from 11 to 26 m) and the rest from the "thin" pool (3 to 10 m), so
  P(thickness > 10 m) = K[i] / 20 exactly and every percentile lies in [3, 26] m.
- `POST_sub.h5`: the same, but the soundings `NOT_INVERTED` were left out of the run (`/T` NaN, ADR-0015). Their
  rows are half 0 m and half 30 m realizations, so if they leaked, P would be 0.5 there and the percentile limits
  would widen to [0, 30].

For each POST the app runs a `query` job and a `percentile` job (`create_app` + `TestClient`, the real workers) and
serves `GET /api/jobs/{id}/map` (`?percentile=p`). The library side runs `ig.query` with the query dict the job
records in `library_calls`, sets the not-inverted soundings to NaN as the app does (ADR-0015: their rows are not a
posterior), and draws `ig.query_plot(P, meta)` and `ig.query_percentile_plot(values, meta)`. Each scatter is read back:
values and mask, positions, colormap name, norm, the 256-entry table, and every point's drawn colour.
"""

from __future__ import annotations

import base64
import contextlib
import importlib.metadata
import io
import json
import os
import re
import sys
import tempfile
import time
import warnings
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import h5py
import numpy as np

os.environ.setdefault("MPLBACKEND", "Agg")  # before the library imports pyplot

HERE = Path(__file__).resolve().parent
REFERENCE = HERE / "ask_reference.json"

NX, NY = 12, 8  # soundings on a sheared grid at UTM-size coordinates, 40 m apart
N = NX * NY
NP = 20  # realizations per sounding
N_PRIOR = 310  # realization r has a class-2 thickness of r % 31 m in 0-30 m
NZ = 41  # x = 0..40 m: 40 layers of 1 m
SEED = 20261127
THIN = (3, 10)  # class 2 thickness (m) of the "thin" pool
THICK = (11, 26)  # ... and of the "thick" pool: P(> 10 m) = the share of thick rows
THRESHOLD = 10.0
PERCENTILES = [5.0, 50.0, 95.0]


def sid(ix: int, iy: int) -> int:
    return iy * NX + ix


# two whole columns of the grid and two corners: a subset run left them out
NOT_INVERTED = sorted({sid(ix, iy) for iy in range(NY) for ix in (5, 6)} | {sid(0, 0), sid(11, 7)})

PROBABILITY_QUERY = {
    "constraints": [
        {
            "im": 2,
            "classes": [2],
            "thickness_comparison": ">",
            "thickness_threshold": THRESHOLD,
            "depth_min": 0.0,
            "depth_max": 30.0,
        }
    ]
}
METRIC = {"im": 2, "classes": [2], "depth_min": 0.0, "depth_max": 30.0}

FILES = {"all": "POST.h5", "not_inverted": "POST_sub.h5"}


def thick_rows() -> np.ndarray:
    """K[i]: the realizations of sounding i from the thick pool (a smooth field over the grid, 0 to NP)."""
    i = np.arange(N)
    ix, iy = i % NX, i // NX
    field = 0.5 + 0.5 * np.sin(0.55 * ix + 0.8 * iy)
    return np.clip(np.rint(NP * field), 0, NP).astype(np.int64)


def prior_lithology(rng: np.random.Generator) -> np.ndarray:
    """`[N_PRIOR, NZ]` classes: realization r has one class-2 block of r % 31 m inside 0-30 m (random top), and
    class 2 again below 30 m in some (outside the query's window, so the window matters), class 3 at the bottom."""
    lith = np.ones((N_PRIOR, NZ))
    for r in range(N_PRIOR):
        k = r % 31
        top = int(rng.integers(0, 30 - k + 1))
        lith[r, top : top + k] = 2
        lith[r, 31 : 31 + int(rng.integers(0, 8))] = 2
        lith[r, NZ - 1] = 3
    return lith


def class2_thickness(lith: np.ndarray) -> np.ndarray:
    return (lith[:, :30] == 2).sum(axis=1).astype(np.int64)


def write_project(root: Path) -> dict[str, Any]:
    """PRIOR.h5 (library writer), POST.h5 and POST_sub.h5 (h5py) in `root`; returns the hand-known numbers."""
    import integrate as ig

    rng = np.random.default_rng(SEED)
    lith = prior_lithology(rng)
    thickness = class2_thickness(lith)
    assert np.array_equal(thickness, np.arange(N_PRIOR) % 31)
    with contextlib.chdir(root), contextlib.redirect_stdout(io.StringIO()):
        ig.save_prior_model(
            "PRIOR.h5", lith, im=2, name="Lithology", x=np.arange(float(NZ)), is_discrete=1,
            class_id=np.asarray([1, 2, 3]), class_name=np.asarray([b"Sand", b"Clay", b"Till"]),
            clim=np.asarray([1.0, 3.0]), showInfo=-1,
        )  # fmt: skip

    def pool(lo: int, hi: int) -> np.ndarray:
        return np.flatnonzero((thickness >= lo) & (thickness <= hi))

    thin, thick = pool(*THIN), pool(*THICK)
    zero, full = pool(0, 0), pool(30, 30)
    k = thick_rows()
    i_use = np.zeros((N, NP), dtype=np.int64)
    for i in range(N):
        rows = np.concatenate([rng.choice(thick, k[i]), rng.choice(thin, NP - k[i])])
        i_use[i] = rng.permutation(rows)
    sub = i_use.copy()
    for i in NOT_INVERTED:
        sub[i] = rng.permutation(
            np.concatenate([rng.choice(zero, NP // 2), rng.choice(full, NP // 2)])
        )
    i = np.arange(N)
    ix, iy = i % NX, i // NX
    x = 520000.0 + 40.0 * ix + 3.0 * iy
    y = 6150000.0 + 40.0 * iy - 2.0 * ix
    inverted = np.ones(N, dtype=bool)
    inverted[NOT_INVERTED] = False
    for name, rows, done in (
        (FILES["all"], i_use, np.ones(N, bool)),
        (FILES["not_inverted"], sub, inverted),
    ):
        with h5py.File(root / name, "w") as f:
            f["UTMX"] = x[:, None]
            f["UTMY"] = y[:, None]
            f["LINE"] = (1.0 + iy)[:, None]
            f["ELEVATION"] = (20.0 + 0.25 * i)[:, None]
            f["i_use"] = rows
            f["T"] = np.where(done, 1.0, np.nan)
            f["EV"] = np.where(done, -1.0, np.nan)
            f.attrs["f5_prior"] = "PRIOR.h5"
            f.attrs["f5_data"] = "DATA.h5"
    return {"k": k, "x": x, "y": y, "inverted": inverted}


def manifest(root: Path) -> None:
    (root / "integrate_project.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "name": "ask golden",
                "created": datetime.now(UTC).isoformat(timespec="seconds"),
                "app_version": "0",
                "files": {},
            }
        ),
        encoding="utf-8",
    )


# -- the app -----------------------------------------------------------------------------------------------------


def wait(client: Any, job_id: str, timeout: float = 120.0) -> dict[str, Any]:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        status = client.get(f"/api/jobs/{job_id}").json()
        if status["state"] in ("done", "failed", "cancelled"):
            if status["state"] != "done":
                raise AssertionError(f"job {status['kind']} ended {status['state']}: {status}")
            return status
        time.sleep(0.05)
    raise AssertionError("the job did not finish")


def run_job(client: Any, body: dict[str, Any]) -> dict[str, Any]:
    response = client.post("/api/jobs", json=body)
    if response.status_code != 200:
        raise AssertionError(f"{body['kind']}: {response.status_code} {response.text}")
    return wait(client, response.json()["id"])


def served_map(client: Any, job_id: str, percentile: float | None = None) -> dict[str, str]:
    params = {} if percentile is None else {"percentile": percentile}
    response = client.get(f"/api/jobs/{job_id}/map", params=params)
    if response.status_code != 200:
        raise AssertionError(f"map {job_id} {params}: {response.status_code} {response.text}")
    return {
        "header": response.headers["x-array-meta"],
        "body_b64": base64.b64encode(response.content).decode("ascii"),
    }


def decode(wire: dict[str, str]) -> dict[str, Any]:
    """`X-Array-Meta` and the `[4, M]` float32 rows x, y, value, line_id."""
    meta = json.loads(wire["header"])
    rows = np.frombuffer(base64.b64decode(wire["body_b64"]), "<f4").reshape(meta["shape"])
    return {"meta": meta, "x": rows[0], "y": rows[1], "value": rows[2], "line": rows[3]}


QUERY_DICT = re.compile(r"^ig\.query\(<POST>, query_dict=(\{.*\})\)$")


def library_query_dict(status: dict[str, Any]) -> dict[str, Any]:
    """The query dict the job gave `ig.query`, from its `library_calls` (the library side uses exactly it)."""
    calls = status["library_calls"]
    if len(calls) != 1 or not (found := QUERY_DICT.match(calls[0])):
        raise AssertionError(f"unexpected library_calls {calls}")
    return json.loads(found.group(1))


# -- the library -------------------------------------------------------------------------------------------------


@contextlib.contextmanager
def quiet(root: Path):
    """cwd `root` (the POST names its PRIOR relatively), no stdout, no stderr (tqdm), `plt.show()` silent."""
    with (
        contextlib.chdir(root),
        contextlib.redirect_stdout(io.StringIO()),
        contextlib.redirect_stderr(io.StringIO()),
        warnings.catch_warnings(),
    ):
        warnings.filterwarnings(
            "ignore", message="FigureCanvasAgg is non-interactive", category=UserWarning
        )
        yield


def library_query(
    root: Path, post: str, query_dict: dict[str, Any]
) -> tuple[np.ndarray, dict[str, Any]]:
    import integrate as ig

    with quiet(root):
        values, meta = ig.query(post, query_dict)
    return np.asarray(values, dtype=np.float64), meta


def _hex_or_none(rgba: np.ndarray) -> str | None:
    from matplotlib.colors import to_hex

    return to_hex(rgba[:3]) if rgba[3] > 0 else None


def read_scatter(fig: Any, ax: Any) -> dict[str, Any]:
    """The coloured scatter of `ax` after a draw: values (NaN where masked), positions, cmap, norm, title,
    colour bar label, drawn colour of every point (None: not drawn), and the backdrop dots under it."""
    from matplotlib.collections import PathCollection

    fig.canvas.draw()
    coloured = [
        c for c in ax.collections if isinstance(c, PathCollection) and c.get_array() is not None
    ]
    backdrop = [
        c for c in ax.collections if isinstance(c, PathCollection) and c.get_array() is None
    ]
    if len(coloured) != 1:
        raise AssertionError(f"{len(coloured)} coloured scatters")
    sc = coloured[0]
    array = sc.get_array()
    mask = np.ma.getmaskarray(array)
    values = np.where(mask, np.nan, np.ma.getdata(array)).astype(np.float64)
    offsets = np.ma.getdata(sc.get_offsets()).astype(np.float64)
    colours = sc.get_facecolors()
    if colours.shape[0] != values.size:
        raise AssertionError("one colour per point expected")
    cbar = sc.colorbar
    return {
        "lut": [
            _hex_or_none(c) for c in sc.cmap(np.arange(256))
        ],  # the figure's own colormap object
        "values": values,
        "x": offsets[:, 0],
        "y": offsets[:, 1],
        "cmap": sc.cmap.name,
        "norm": type(sc.norm).__name__,
        "clim": [float(sc.norm.vmin), float(sc.norm.vmax)],
        "colours": [_hex_or_none(c) for c in colours],
        "title": ax.get_title(),
        "colorbar_label": cbar.ax.get_ylabel() if cbar is not None else None,
        "backdrop_points": int(sum(len(c.get_offsets()) for c in backdrop)),
    }


def probability_figure(root: Path, p: np.ndarray, meta: dict[str, Any]) -> dict[str, Any]:
    """`ig.query_plot(P, meta)` with its defaults (`hot_r`, clim [0, 1], backdrop dots); it returns None, so the
    figure is `plt.gcf()`."""
    import integrate as ig
    import matplotlib.pyplot as plt

    plt.close("all")
    with quiet(root):
        ig.query_plot(p, meta)
    fig = plt.gcf()
    out = read_scatter(fig, fig.axes[0])
    plt.close(fig)
    return {"call": "ig.query_plot(P, meta)", **out}


def percentile_figure(
    root: Path, values: np.ndarray, meta: dict[str, Any], clim: list[float] | None
) -> dict[str, Any]:
    """`ig.query_percentile_plot(values, meta)` (`viridis`, one clim for every panel), one panel per percentile."""
    import integrate as ig
    import matplotlib.pyplot as plt

    plt.close("all")
    kwargs = {} if clim is None else {"clim": clim}
    with quiet(root):
        fig = ig.query_percentile_plot(values, meta, **kwargs)
    panels = [ax for ax in fig.axes if ax.get_title().startswith("P")]
    if len(panels) != values.shape[1]:
        raise AssertionError(f"{len(panels)} percentile panels")
    out = [read_scatter(fig, ax) for ax in panels]
    plt.close(fig)
    call = (
        "ig.query_percentile_plot(values, meta" + ("" if clim is None else f", clim={clim}") + ")"
    )
    return {"call": call, "panels": out}


def default_percentile_clim(root: Path, values: np.ndarray, meta: dict[str, Any]) -> dict[str, Any]:
    """What `query_percentile_plot` makes of NaN rows with its default clim (`values.min()`, `.max()`): recorded so
    the test notices when upstream makes it NaN-safe (docs/parity/upstream-requests.md draft 20). With matplotlib
    3.11 the NaN limits reach the colour bar, which makes them [-0.1, 0.1], and every point gets the top colour."""
    try:
        figure = percentile_figure(root, values, meta, None)
    except Exception as e:  # noqa: BLE001 - any failure of the default is the finding
        return {"error": type(e).__name__, "clim": None, "distinct_colours": None}
    panel = figure["panels"][0]
    return {
        "error": None,
        "clim": [v if np.isfinite(v) else None for v in panel["clim"]],
        "distinct_colours": len({c for c in panel["colours"] if c is not None}),
    }


# -- the reference -----------------------------------------------------------------------------------------------


def _floats(values: Any) -> Any:
    a = np.asarray(values, dtype=np.float64)
    if a.ndim == 0:
        v = float(a)
        return v if np.isfinite(v) else None
    return [_floats(v) for v in a]


def _figure_json(fig: dict[str, Any], luts: dict[str, list[str]]) -> dict[str, Any]:
    """A panel without its positions (stored once per case) and its table (once per colormap name, in `luts`),
    NaN as null."""
    if luts.setdefault(fig["cmap"], fig["lut"]) != fig["lut"]:
        raise AssertionError(f"two figures draw '{fig['cmap']}' with other tables")
    return {
        **{k: v for k, v in fig.items() if k not in ("values", "x", "y", "lut")},
        "values": _floats(fig["values"]),
    }


def _same_positions(panels: list[dict[str, Any]]) -> dict[str, Any]:
    first = panels[0]
    for other in panels[1:]:
        if not (np.array_equal(first["x"], other["x"]) and np.array_equal(first["y"], other["y"])):
            raise AssertionError("the panels of one figure have other positions")
    return {"x": _floats(first["x"]), "y": _floats(first["y"])}


def lut_index(v: float, lo: float, hi: float) -> int:
    """`colourIndex` of src/web/src/viz/lut.ts (linear): floor(t * 256) clamped; -1 for NaN."""
    if np.isnan(v):
        return -1
    if not hi > lo:
        return 0
    t = (v - lo) / (hi - lo)
    if not t > 0:
        return 0
    return 255 if t >= 1 else min(255, int(np.floor(t * 256)))


def check_margins(build: dict[str, Any]) -> None:
    """The fixture is what the tests need: P spans 0 to 1 with many levels, the leaked rows would show, and float32
    on the wire gives every point the lut entry matplotlib gives the float64 value."""
    k = np.asarray(build["fixture"]["k"])
    if k.min() != 0 or k.max() != NP or np.unique(k).size < 12:
        raise SystemExit(f"fixture: K spans {k.min()}..{k.max()} with {np.unique(k).size} levels")
    luts = build["luts"]
    for name, case in build["cases"].items():
        for fig, wire in zip(case["figures"], case["wires"].values(), strict=True):
            served = decode(wire)
            table = luts[fig["cmap"]]
            lo, hi = fig["clim"]
            for p, v in enumerate(served["value"]):
                i = lut_index(float(v), lo, hi)
                drawn = fig["colours"][p]
                if (i < 0) != (drawn is None) or (i >= 0 and table[i] != drawn):
                    raise SystemExit(
                        f"fixture: {name} point {p} ({v!r}) is a float32 lut-boundary case"
                    )


def build() -> dict[str, Any]:
    import matplotlib
    from fastapi.testclient import TestClient
    from integrate_ui.api.app import create_app

    matplotlib.use("Agg")
    cases: dict[str, Any] = {}
    with tempfile.TemporaryDirectory(prefix="ask-golden-") as tmp:
        root = Path(tmp) / "project"
        root.mkdir()
        manifest(root)
        known = write_project(root)
        with TestClient(create_app(None), base_url="http://localhost") as client:
            opened = client.post("/api/project/open", json={"path": str(root)})
            if opened.status_code != 200:
                raise AssertionError(opened.text)
            for key, post in FILES.items():
                inverted = known["inverted"] if key == "not_inverted" else np.ones(N, bool)
                # the probability: a query job, its map, the library's P and `query_plot`
                request = {"kind": "query", "path": post, "query": PROBABILITY_QUERY}
                status = run_job(client, request)
                query_dict = library_query_dict(status)
                raw, meta = library_query(root, post, query_dict)
                p = np.where(
                    inverted, raw, np.nan
                )  # ADR-0015: the app's rule for rows not inverted
                cases[f"probability_{key}"] = {
                    "file": post,
                    "request": request,
                    "library_query": query_dict,
                    "result": status["result"],
                    "wires": {"P": served_map(client, status["id"])},
                    "library": {"raw": _floats(raw), "values": [_floats(p)]},
                    "figure_call": "ig.query_plot(P, meta)",
                    "figures": [probability_figure(root, p, meta)],
                }
                # the percentiles: a percentile job, one map per percentile, `query_percentile_plot`
                request = {
                    "kind": "percentile",
                    "path": post,
                    "metric": METRIC,
                    "percentiles": PERCENTILES,
                }
                status = run_job(client, request)
                query_dict = library_query_dict(status)
                raw, meta = library_query(root, post, query_dict)
                values = np.where(inverted[:, None], raw, np.nan)
                finite = values[np.isfinite(values)]
                # Upstream's default clim is `[values.min(), values.max()]`, NaN as soon as one sounding was not
                # inverted (docs/parity/upstream-requests.md draft 20). With NaN rows the clim is passed explicitly:
                # the min and max of the finite values, which is what the library's default gives when every
                # sounding is inverted (the `all` case below runs the default) and what the app serves.
                clim = None if key == "all" else [float(finite.min()), float(finite.max())]
                figure = percentile_figure(root, values, meta, clim)
                case = {
                    "file": post,
                    "request": request,
                    "library_query": query_dict,
                    "percentile_result": status["percentile_result"],
                    "wires": {f"{p:g}": served_map(client, status["id"], p) for p in PERCENTILES},
                    "library": {"raw": _floats(raw), "values": _floats(values.T)},
                    "figure_call": figure["call"],
                    "figures": figure["panels"],
                }
                if clim is not None:
                    case["default_clim"] = default_percentile_clim(root, values, meta)
                cases[f"percentile_{key}"] = case
    luts: dict[str, list[str]] = {}
    for case in cases.values():
        case["positions"] = _same_positions(case["figures"])
        case["figures"] = [_figure_json(f, luts) for f in case["figures"]]
    reference = {
        "meta": {
            "generator": "tests/golden/ask_map/make_ask_reference.py",
            "integrate_module_version": importlib.metadata.version("integrate_module"),
            "numpy_version": np.__version__,
            "matplotlib_version": matplotlib.__version__,
            "note": (
                "maps served by GET /api/jobs/{id}/map (?percentile=p) of query and percentile jobs, and the "
                "scatter of ig.query_plot / ig.query_percentile_plot on the same arrays, read back"
            ),
        },
        "fixture": {
            "n": N,
            "nx": NX,
            "ny": NY,
            "np": NP,
            "threshold": THRESHOLD,
            "percentiles": PERCENTILES,
            "k": [int(v) for v in known["k"]],
            "not_inverted": NOT_INVERTED,
            "thin": list(THIN),
            "thick": list(THICK),
            "x": _floats(known["x"]),
            "y": _floats(known["y"]),
        },
        "luts": luts,  # each figure's colormap sampled at 0..255, once per name
        "cases": cases,
    }
    check_margins(reference)
    return reference


def dumps(reference: dict[str, Any]) -> str:
    return json.dumps(reference, allow_nan=False, separators=(",", ":")) + "\n"


def main() -> int:
    text = dumps(build())
    REFERENCE.write_text(text, encoding="utf-8")
    print(f"wrote {REFERENCE} ({len(text.encode()) / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
