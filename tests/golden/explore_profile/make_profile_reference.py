"""Golden reference for the Explore profile section (docs/design/explore-profile.md §9, AGENT.md rule 2).

Run from the project root:

    uv run python tests/golden/explore_profile/make_profile_reference.py

It writes `profile_reference.json` next to this file. `test_profile_reference.py` (pytest) compares the backend
adapter with the library; `profile.golden.test.ts` (vitest, `tests/golden/vitest.config.mjs`) compares the browser
geometry and colours with the library figure.

Steps: a synthetic DATA / PRIOR / POST trio in a temporary folder (soundings scattered within 25 m of a 3-vertex,
2-segment polyline at UTM-size coordinates, one 250 m stretch without soundings, soundings outside the buffer, two
past the ends of the polyline, terrain that varies by tens of metres, 10 irregular layers in M1, NaN below the DOI
in some soundings, a discrete M2 with 3 classes). Then, for the same soundings:

- the library: `find_points_along_line_segments(X, Y, Xl, Yl, tolerance=buffer)` and the top panel of
  `plot_profile(..., ii=ii, xaxis='x' | 'y', gap_threshold=100, panels=['value'] | ['mode'])`. The figure's
  QuadMesh is read back: its corner coordinates (the library's `DDc`, `ZZc`), its masked array, its norm and
  colormap. Nothing of the library's geometry is rebuilt here.
- the backend: `integrate_ui.adapter.post_arrays.explore_profile` (the body and `X-Array-Meta` of
  `POST /api/project/explore/profile`).

The PRIOR exists in three variants that differ only in the colour attributes of `/M1` (`prior_attrs`: `clim`
and `cmap` set; `no_colour_attrs`: neither, as `prior_model_layered` writes it; `clim_under_two_decades`). The
geometry figures use `prior_attrs`.
"""

from __future__ import annotations

import base64
import contextlib
import importlib.metadata
import io
import itertools
import json
import math
import os
import subprocess
import sys
import tempfile
import warnings
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import h5py
import numpy as np

os.environ.setdefault("MPLBACKEND", "Agg")  # before the library imports pyplot

HERE = Path(__file__).resolve().parent
REFERENCE = HERE / "profile_reference.json"
COMMAND = "uv run python tests/golden/explore_profile/make_profile_reference.py"

X0, Y0 = 550000.0, 6200000.0
POLYLINE = [(X0, Y0), (X0 + 420.0, Y0 + 160.0), (X0 + 700.0, Y0 + 520.0)]
BUFFER = 100.0
GAP_THRESHOLD = 100.0
STEP = 11.3  # chainage step of the soundings along the polyline [m]
OFFSET = 25.0  # amplitude of their distance to the polyline [m]
EMPTY = (390.0, 640.0)  # chainage without soundings: one gap on both the x and the y axis
Z1 = [0.0, 1.0, 2.5, 4.5, 7.0, 10.0, 14.0, 19.0, 25.0, 32.0]  # M1 layer tops [m]
Z2 = [0.0, 3.0, 8.0, 15.0, 25.0, 40.0]  # M2 layer tops [m]
CLIM = [1.0, 2000.0]  # M1 `clim` of the prior_attrs variant (3.3 decades: log in both)
CLIM_SHORT = [5.0, 300.0]  # the clim_under_two_decades variant (1.8 decades)
CLASS_IDS = [1, 2, 3]
CLASS_NAMES = ["Sand", "Clay", "Till"]
CLASS_RGB = [[0.93, 0.79, 0.35], [0.36, 0.55, 0.75], [0.55, 0.35, 0.25]]
NAN_EVERY = 9  # sounding i with i % 9 == 4 is NaN from layer NAN_FROM of M1 on
NAN_FROM = 7
# Margins the fixture keeps, so that float32 on the wire cannot change a selection, an order or a gap.
MIN_BUFFER_MARGIN = 1.0  # |distance to the polyline - buffer| [m]
MIN_SEPARATION = 1.5  # between neighbours on the x and on the y axis [m]
MIN_GAP_MARGIN = 1.0  # |neighbour spacing - gap threshold| [m]
VARIANTS = ("prior_attrs", "no_colour_attrs", "clim_under_two_decades")
# (name, model, stat, function the dispatcher picks, xaxis, panels)
FIGURES = [
    ("M1_x", 1, "HarmonicMean", "plot_profile_continuous", "x", ["value"]),
    ("M1_y", 1, "HarmonicMean", "plot_profile_continuous", "y", ["value"]),
    ("M2_x", 2, "Mode", "plot_profile_discrete", "x", ["mode"]),
]
LUT_STEP = 1.0 / 255.0  # the 256-colour lut samples the colormap at i / 255


# -- the synthetic files ---------------------------------------------------------------------------------


def _segments() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    p = np.asarray(POLYLINE)
    d = np.diff(p, axis=0)
    length = np.hypot(d[:, 0], d[:, 1])
    return p, d / length[:, None], np.concatenate([[0.0], np.cumsum(length)])


def _at(s: float, o: float) -> tuple[float, float]:
    """The point at chainage `s` along the polyline (extended straight past its ends), `o` m to its left."""
    p, u, start = _segments()
    k = int(np.clip(np.searchsorted(start, s, side="right") - 1, 0, len(u) - 1))
    base = p[k] + (s - start[k]) * u[k]
    normal = np.array([-u[k][1], u[k][0]])
    x, y = base + o * normal
    return float(x), float(y)


def _distance_to_polyline(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    p = np.asarray(POLYLINE)
    best = np.full(x.shape, np.inf)
    for a, b in itertools.pairwise(p):
        d = b - a
        t = np.clip(((x - a[0]) * d[0] + (y - a[1]) * d[1]) / (d @ d), 0.0, 1.0)
        best = np.minimum(best, np.hypot(x - a[0] - t * d[0], y - a[1] - t * d[1]))
    return best


def layout() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Sounding x, y and surface elevation in file order (deterministic)."""
    total = _segments()[2][-1]
    points: list[tuple[float, float]] = [
        _at(-40.0, 10.0),
        _at(total + 45.0, -20.0),
    ]  # past the ends, inside
    k = 0
    while True:
        s = 6.0 + STEP * k + 2.5 * math.sin(2.1 * k)
        if s > total - 6.0:
            break
        if not EMPTY[0] < s < EMPTY[1]:
            o = OFFSET * math.sin(1.7 * k + 0.3)
            # Greedy, deterministic: slide the sounding along the line until it keeps MIN_SEPARATION (plus a
            # margin) from every earlier one on both axes, so the x and y orders survive float32.
            for _ in range(40):
                px, py = _at(s, o)
                if all(
                    abs(px - qx) >= MIN_SEPARATION + 0.5 and abs(py - qy) >= MIN_SEPARATION + 0.5
                    for qx, qy in points
                ):
                    break
                s += 0.7
            points.append((px, py))
        k += 1
    points += [_at(-130.0, 0.0), _at(total + 160.0, 0.0)]  # past the ends, outside it
    points += [_at(s, -185.0) for s in np.arange(20.0, 880.0, 45.0)]  # a parallel line outside it
    points += [(X0 + 600.0, Y0 - 200.0), (X0 + 100.0, Y0 + 400.0), (X0 - 300.0, Y0 + 50.0)]
    xy = np.asarray(points)[np.random.default_rng(3).permutation(len(points))]
    x, y = xy[:, 0], xy[:, 1]
    i = np.arange(len(x))
    elevation = (
        40.0
        + 12.0 * np.sin((x - X0) / 90.0)
        + 0.02 * (x - X0)
        - 0.01 * (y - Y0)
        + 3.0 * np.cos(1.3 * i)
    )
    return x, y, elevation


def check_margins(x: np.ndarray, y: np.ndarray) -> dict[str, Any]:
    """Asserts the margins above; returns them with the selection and the gap counts."""
    dist = _distance_to_polyline(x, y)
    buffer_margin = float(np.min(np.abs(dist - BUFFER)))
    if buffer_margin < MIN_BUFFER_MARGIN:
        raise AssertionError(f"a sounding lies within {buffer_margin} m of the buffer")
    inside = np.flatnonzero(dist <= BUFFER)
    out: dict[str, Any] = {"buffer_margin_m": buffer_margin, "n_selected": int(inside.size)}
    for name, v in (("x", x[inside]), ("y", y[inside])):
        steps = np.diff(np.sort(v))
        separation = float(steps.min())
        gap_margin = float(np.min(np.abs(steps - GAP_THRESHOLD)))
        if separation < MIN_SEPARATION or gap_margin < MIN_GAP_MARGIN:
            raise AssertionError(f"{name}: separation {separation} m, gap margin {gap_margin} m")
        out[f"{name}_min_separation_m"] = separation
        out[f"{name}_gap_margin_m"] = gap_margin
        out[f"{name}_gaps"] = int(np.sum(steps > GAP_THRESHOLD))
    return out


def m1_values(n: int) -> np.ndarray:
    """(n, 10) resistivity-like values from 1.6 to 6300 (some above `CLIM`), NaN below the DOI in some."""
    i = np.arange(n)[:, None].astype(float)
    k = np.arange(len(Z1))[None, :].astype(float)
    v = 10.0 ** (1.6 + 1.1 * np.sin(0.23 * i + 0.6 * k) + 0.3 * np.cos(0.71 * i * k))
    v[np.arange(n) % NAN_EVERY == 4, NAN_FROM:] = np.nan
    return v


def m2_mode(n: int) -> np.ndarray:
    i = np.arange(n)[:, None]
    k = np.arange(len(Z2))[None, :]
    return (1 + (i // 2 + k) % 3).astype(float)


def write_trio(root: Path, variant: str) -> Path:
    """DATA, PRIOR and POST in `root` (the POST names them by file name); returns the POST path."""
    import integrate.integrate_plot as plot

    x, y, elevation = layout()
    n = x.size
    geometry = (("UTMX", x), ("UTMY", y), ("ELEVATION", elevation), ("LINE", np.ones(n)))
    with h5py.File(root / "data.h5", "w") as f:
        for name, values in geometry:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["D1/d_obs"] = np.ones((n, 3))
    with h5py.File(root / "prior.h5", "w") as f:
        m1 = f.create_dataset(
            "M1", data=10.0 ** (1 + 2 * np.random.default_rng(5).random((50, len(Z1))))
        )
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0
        m1.attrs["x"] = np.array(Z1)
        m1.attrs["z"] = np.array(Z1)
        if variant == "prior_attrs":
            m1.attrs["clim"] = np.array(CLIM)
            # the GEUS resistivity colours the library ships (443 entries), stored as a (3, N) attribute
            colours = np.asarray(plot.get_colormap_and_limits("resistivity")[0].colors)[:, :3]
            m1.attrs["cmap"] = colours.T
        elif variant == "clim_under_two_decades":
            m1.attrs["clim"] = np.array(CLIM_SHORT)
        m2 = f.create_dataset("M2", data=1.0 + np.arange(50 * len(Z2)).reshape(50, len(Z2)) % 3)
        m2.attrs["name"] = "Lithology"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = np.array(Z2)
        m2.attrs["z"] = np.array(Z2)
        m2.attrs["class_id"] = np.array(CLASS_IDS)
        m2.attrs["class_name"] = np.array([c.encode() for c in CLASS_NAMES])
        m2.attrs["clim"] = np.array([min(CLASS_IDS), max(CLASS_IDS)], dtype=float)
        m2.attrs["cmap"] = np.array(CLASS_RGB).T
    hm = m1_values(n)
    mode = m2_mode(n)
    with h5py.File(root / "post.h5", "w") as f:
        for name, values in geometry:
            f[name] = np.asarray(values, dtype="f8")[:, None]
        f["T"] = np.full(n, 1.5)
        f["EV"] = np.zeros(n)
        f["M1/HarmonicMean"] = hm
        f["M1/Mean"] = hm * 1.08
        f["M1/Median"] = hm * 0.97
        f["M1/Std"] = np.where(np.isfinite(hm), 0.2 + 0.01 * np.arange(len(Z1))[None, :], np.nan)
        f["M2/Mode"] = mode
        f["M2/Entropy"] = np.full(mode.shape, 0.4)
        f["M2/P"] = np.stack([np.where(mode == c, 0.8, 0.1) for c in CLASS_IDS], axis=1)
        f.attrs["f5_prior"] = "prior.h5"
        f.attrs["f5_data"] = "data.h5"
    return root / "post.h5"


# -- the library figure ----------------------------------------------------------------------------------


@dataclass
class Figure:
    """The top panel of one library profile figure, read back from its QuadMesh."""

    name: str
    model: int
    stat: str
    function: str
    xaxis: str
    call: str
    ii: np.ndarray  # sounding index of each column, in the library's column order
    corner_x: np.ndarray  # (nz + 1, n + 1): the library's DDc
    corner_z: np.ndarray  # (nz + 1, n + 1): the library's ZZc
    data: np.ndarray  # (nz, n) the plotted array (gap cells included), NaN where NaN
    mask: np.ndarray  # (nz, n) masked cells (gaps and NaN)
    vmin: float
    vmax: float
    log: bool
    lut: list[str]  # the colormap sampled at 256 points, as the backend samples it
    table: list[str]  # the colormap's own N colours
    rgba: np.ndarray  # (nz, n, 4) QuadMesh.to_rgba of `data`, mask ignored


def _hex(colours: Any) -> list[str]:
    from matplotlib.colors import to_hex

    return [to_hex(c) for c in colours]


def library_selection(x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    import integrate as ig

    p = np.asarray(POLYLINE)
    ii, distance, _ = ig.find_points_along_line_segments(x, y, p[:, 0], p[:, 1], tolerance=BUFFER)
    return np.asarray(ii, dtype=np.int64), np.asarray(distance, dtype=float)


def library_figure(
    post: Path, spec: tuple[Any, ...], ii: np.ndarray, x: np.ndarray, y: np.ndarray
) -> Figure:
    import integrate as ig
    import matplotlib.pyplot as plt
    from matplotlib.collections import QuadMesh
    from matplotlib.colors import LogNorm

    name, model, stat, function, xaxis, panels = spec
    key = {"key": stat} if function == "plot_profile_continuous" else {}
    call = (
        f"ig.plot_profile('POST.h5', ii=ii, im={model}, xaxis='{xaxis}', "
        f"gap_threshold={GAP_THRESHOLD:g}, panels={panels!r}" + (f", key='{stat}')" if key else ")")
    )
    plt.close("all")
    with (
        contextlib.chdir(post.parent),
        contextlib.redirect_stdout(io.StringIO()),
        warnings.catch_warnings(),
    ):
        # the library ends with plt.show(), which warns under Agg; `-W error` must not fail on it
        warnings.filterwarnings(
            "ignore", message="FigureCanvasAgg is non-interactive", category=UserWarning
        )
        ig.plot_profile(
            post.name,
            ii=ii,
            im=model,
            xaxis=xaxis,
            gap_threshold=GAP_THRESHOLD,
            panels=panels,
            **key,
        )
    fig = plt.gcf()
    meshes = [c for c in fig.axes[0].collections if isinstance(c, QuadMesh)]
    if len(meshes) != 1:
        raise AssertionError(f"{name}: expected one QuadMesh in the top panel, found {len(meshes)}")
    mesh = meshes[0]
    coords = np.asarray(mesh.get_coordinates(), dtype=float)
    array = mesh.get_array()
    data = np.asarray(np.ma.getdata(array), dtype=float)
    mask = np.ma.getmaskarray(array)
    cmap, norm = mesh.cmap, mesh.norm
    rgba = np.asarray(cmap(norm(np.ma.masked_invalid(data)).filled(np.nan)))
    figure = Figure(
        name=name,
        model=model,
        stat=stat,
        function=function,
        xaxis=xaxis,
        call=call,
        ii=ii[
            np.argsort({"x": x, "y": y}[xaxis][ii])
        ],  # the library sorts ii by the axis (np.argsort)
        corner_x=coords[..., 0],
        corner_z=coords[..., 1],
        data=data,
        mask=mask,
        vmin=float(norm.vmin),
        vmax=float(norm.vmax),
        log=isinstance(norm, LogNorm),
        lut=_hex(cmap(np.linspace(0.0, 1.0, 256))),
        table=_hex(cmap(np.arange(cmap.N))),
        rgba=rgba,
    )
    plt.close(fig)
    # The column order recovered above is the figure's: its corners sit at the axis values minus one half.
    axis = {"x": x, "y": y}[xaxis][figure.ii]
    if not np.array_equal(figure.corner_x[0, :-1] + 0.5, axis):
        raise AssertionError(f"{name}: the figure's columns are not the library's sorted ii")
    # Only the top row of DDc is stored: every boundary row but the bottom one must equal it.
    if not np.array_equal(
        figure.corner_x[:-1], np.broadcast_to(figure.corner_x[0], figure.corner_x[:-1].shape)
    ):
        raise AssertionError(f"{name}: the figure's column edges vary with depth")
    return figure


def _index(t: np.ndarray, n: int) -> np.ndarray:
    """matplotlib's Colormap lookup of a normalised value (under / over = the end colours), -1 for NaN."""
    k = np.floor(np.clip(np.nan_to_num(t, nan=0.0), 0.0, 1.0) * n).astype(int)
    k = np.minimum(k, n - 1)
    return np.where(np.isfinite(t), k, -1)


def colour_window(fig: Figure) -> tuple[np.ndarray, np.ndarray]:
    """For each cell, the range of colour indices into `fig.table` that a 256-colour lut can give.

    The browser draws `lut[floor(256 t)]` with `lut[i] = cmap(i / 255)`: the colour of some t' with |t' - t| <= 1/255.
    A colormap of exactly 256 colours gives the exact colour; a longer one (the 443 GEUS colours) a neighbour.
    Categorical maps (few colours) are exact. Checked against the figure's own `to_rgba`.
    """
    from matplotlib.colors import LogNorm, Normalize

    norm = (LogNorm if fig.log else Normalize)(vmin=fig.vmin, vmax=fig.vmax)
    with np.errstate(invalid="ignore"):
        t = np.asarray(norm(np.ma.masked_invalid(fig.data)).filled(np.nan), dtype=float)
    n = len(fig.table)
    exact = _index(t, n)
    table = np.array([[int(h[i : i + 2], 16) for i in (1, 3, 5)] for h in fig.table])
    got = np.round(fig.rgba[..., :3] * 255).astype(int)
    finite = np.isfinite(fig.data)
    if not np.array_equal(table[exact[finite]], got[finite]):
        raise AssertionError(
            f"{fig.name}: the colour lookup does not reproduce the figure's to_rgba"
        )
    if n <= 16:  # categorical: a ListedColormap of the classes, exact
        return exact, exact
    pad = LUT_STEP + 1e-6
    return _index(t - pad, n), _index(t + pad, n)


# -- the backend -----------------------------------------------------------------------------------------


def adapter_profile(post: Path, model: int, stat: str) -> tuple[str, bytes]:
    """`(X-Array-Meta, body)` of the profile route for this POST, as `api/explore.py` sends them."""
    from integrate_ui.adapter.post_arrays import explore_profile

    root = post.parent

    def find(name: str) -> Path | None:
        candidate = root / name
        return candidate if candidate.is_file() else None

    result = explore_profile(
        post, find, model=model, stat=stat, polyline=[tuple(p) for p in POLYLINE], buffer=BUFFER
    )
    return result.meta.model_dump_json(), result.body


def decode(header: str, body: bytes) -> dict[str, Any]:
    """Columns by name (`meta.columns`), absolute x / y (`meta.origin` added when present), values `(n, L)`."""
    meta = json.loads(header)
    n, width = meta["shape"]
    rows = np.frombuffer(body, dtype="<f4").reshape(n, width).astype(float)
    names = list(meta["columns"])
    out: dict[str, Any] = {name: rows[:, i] for i, name in enumerate(names)}
    origin = meta.get("origin") or [0.0, 0.0]
    out["x"] = out["x"] + float(origin[0])
    out["y"] = out["y"] + float(origin[1])
    out["sounding_index"] = out["sounding_index"].astype(np.int64)
    out["values"] = rows[:, len(names) :]
    out["meta"] = meta
    return out


# -- the reference ---------------------------------------------------------------------------------------


@dataclass
class Build:
    """The reference (JSON-able) plus the raw arrays the pytest checks use."""

    reference: dict[str, Any]
    x: np.ndarray
    y: np.ndarray
    elevation: np.ndarray
    ii: np.ndarray  # the library's selection, file order
    distance: np.ndarray  # the library's distance of each selected sounding to the polyline
    posts: dict[str, dict[str, np.ndarray]] = field(
        default_factory=dict
    )  # variant -> M1/M2 statistics
    figures: dict[str, dict[str, Figure]] = field(default_factory=dict)  # variant -> name -> figure
    profiles: dict[str, dict[int, dict[str, Any]]] = field(
        default_factory=dict
    )  # variant -> model -> decoded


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


def _metres(values: Any) -> Any:
    """Coordinates rounded to the micrometre (the JSON stays small; the tests compare to 1e-3 m)."""
    return np.round(np.asarray(values, dtype=float), 6).tolist()


def _figure_json(fig: Figure) -> dict[str, Any]:
    lo, hi = colour_window(fig)
    gap = np.all(fig.mask, axis=0)
    return {
        "name": fig.name,
        "model": fig.model,
        "stat": fig.stat,
        "function": fig.function,
        "call": fig.call,
        "xaxis": fig.xaxis,
        "ii": [int(i) for i in fig.ii],
        "corner_x": _metres(fig.corner_x[0]),  # every boundary row but the bottom one is the same
        "corner_z": _metres(fig.corner_z),
        "gap_columns": [int(g) for g in gap],
        "norm": {"vmin": fig.vmin, "vmax": fig.vmax, "log": fig.log},
        "colour_lo": [[None if k < 0 else int(k) for k in row] for row in lo],
        "colour_hi": [[None if k < 0 else int(k) for k in row] for row in hi],
    }


def build() -> Build:
    import matplotlib

    matplotlib.use("Agg")
    import integrate as ig

    x, y, elevation = layout()
    margins = check_margins(x, y)
    ii, distance = library_selection(x, y)
    result = Build(reference={}, x=x, y=y, elevation=elevation, ii=ii, distance=distance)
    adapters: dict[str, Any] = {}
    figures: list[dict[str, Any]] = []
    colours: dict[str, Any] = {}
    tables: dict[str, list[str]] = {}
    with tempfile.TemporaryDirectory() as tmp:
        for variant in VARIANTS:
            root = Path(tmp) / variant
            root.mkdir()
            post = write_trio(root, variant)
            with h5py.File(post, "r") as f:
                result.posts[variant] = {"M1": f["M1/HarmonicMean"][:], "M2": f["M2/Mode"][:]}
            result.figures[variant] = {}
            result.profiles[variant] = {}
            specs = FIGURES if variant == "prior_attrs" else FIGURES[:1]
            for spec in specs:
                fig = library_figure(post, spec, ii, x, y)
                result.figures[variant][fig.name] = fig
                if variant == "prior_attrs":
                    figures.append(_figure_json(fig))
                    tables.setdefault(f"M{fig.model}", fig.table)
            for model, stat in (
                ((1, "HarmonicMean"), (2, "Mode"))
                if variant == "prior_attrs"
                else ((1, "HarmonicMean"),)
            ):
                header, body = adapter_profile(post, model, stat)
                result.profiles[variant][model] = decode(header, body)
                if variant == "prior_attrs":
                    adapters[f"M{model}"] = {
                        "stat": stat,
                        "header": header,
                        "body_b64": base64.b64encode(body).decode("ascii"),
                    }
            fig = result.figures[variant]["M1_x"]
            meta = result.profiles[variant][1]["meta"]
            colours[variant] = {
                "library": {"clim": [fig.vmin, fig.vmax], "log": fig.log, "lut": fig.lut},
                "adapter": {"clim": meta["clim"], "log": meta["log"], "lut": meta["lut"]},
            }
    order = np.argsort(ii)
    selected = ii[order]
    result.reference = {
        "meta": {
            "library": "integrate_module",
            "library_version": importlib.metadata.version("integrate_module"),
            "library_git_sha": _library_sha(ig.__file__),
            "matplotlib_version": matplotlib.__version__,
            "generator": COMMAND,
            "upstream_calls": [
                f"ig.find_points_along_line_segments(X, Y, Xl, Yl, tolerance={BUFFER:g})",
                *[f["call"] for f in figures],
            ],
            "n_soundings_in_file": int(x.size),
            "polyline": [list(p) for p in POLYLINE],
            "buffer": BUFFER,
            "gap_threshold": GAP_THRESHOLD,
            "lut_step": LUT_STEP,
            **margins,
        },
        "selection": {
            "sounding": [int(i) for i in selected],
            "offset": [float(d) for d in distance[order]],
            # float64 inputs of the geometry (the library's own X, Y, ELEVATION)
            "x": _metres(x[selected]),
            "y": _metres(y[selected]),
            "elevation": _metres(elevation[selected]),
        },
        "colour_tables": tables,
        "adapter": adapters,
        "figures": figures,
        "colour_cases": colours,
    }
    return result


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
