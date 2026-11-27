# Upstream requests (drafts for the `integrate_module` maintainers)

Status: DRAFT. Text only: this repository never edits upstream. `docs/parity/**` belongs to the `parity-scout`
role; this file was written by the orchestrator-supervised sequence "HDF5 inspector, slice 1" on `main` (plan
`docs/superpowers/plans/2026-10-21-h5-inspector.md`) and the scout should adopt it.

Drafted against upstream `0b5e6bffa73bc6198938852d5c6cbf816fcc2a28` (branch `ui`, library 1.0.0; the current
pin is in `docs/parity/UPSTREAM.md`). Line numbers refer to that commit: `integrate/integrate_io.py` (IO) and
`integrate/integrate_query.py` (Q).

Context: integrate-ui inspects an HDF5 file with `hdf5_info(path, verbose=False, load_data=False)` and
`get_prior_model_info`, and today adds a small metadata-only `h5py` walk (shape, dtype, attributes per dataset)
because the library does not return them. Thank you for the library; the requests below would let us delete that
walk and make the failure handling simpler.

## 1. Return the structure (fill `structure`, or return data from `hdf5_scan`)

- Now: the docstring of `hdf5_info` documents a `'structure'` key (IO:5006), but it is only initialised as `{}`
  (IO:5043) and never filled. `hdf5_scan` (IO:2618) prints dataset shape, dtype and attributes and returns nothing.
- Why: a UI or a script cannot get shape/dtype/attributes per dataset without re-walking the file itself.
- Minimal change: fill `info['structure']` as `{path: {"shape": ..., "dtype": str, "attrs": {...}}}` for datasets
  (groups with attributes too), or let `hdf5_scan(file_path, return_dict=True)` return that dictionary instead of
  printing.

## 2. `hdf5_info(verbose=False)`: no output, and raise on failure

- Now: on any exception the function prints `ERROR analyzing file: ...` and a traceback to stdout/stderr and returns
  `None` (IO:5117-5121); a missing file prints and returns `None` (IO:5035-5037). `verbose=False` does not silence this.
- Why: a server cannot tell "not readable" from "nothing to report", and library output pollutes its own streams
  (we capture stdout/stderr around every call and log them).
- Minimal change: raise a typed exception (for example `OSError` for a missing file, a small `Hdf5InfoError` for
  anything else) and print nothing when `verbose=False`. Returning `None` can stay for `verbose=True` if you prefer.

## 3. An option to refuse HDF5 external links

- Now: for an UNKNOWN file `_analyze_unknown_file` opens every key (`f[key]`, IO:5481, and `obj[key]`, IO:5477),
  which makes `h5py` follow soft and EXTERNAL links, so analysing a file can open a different file anywhere on disk
  (it can even block on a named pipe).
- Why: a UI that inspects files chosen by users must not read outside the project folder.
- Minimal change: `hdf5_info(..., follow_links=False)` that uses `get(name, getlink=True)` and reports an
  `ExternalLink` (target not opened) instead of descending into it. We currently refuse such files with a
  metadata-only pre-scan before the library sees them.

## 4. Failures we observed (`hdf5_info` returns `None`; all on files with a valid HDF5 signature)

- A root attribute that is a fixed-length byte string that is not UTF-8 (and, in an UNKNOWN file, such an attribute
  on any group or dataset): observed in our tests (Task 1 of the plan); the exact line was not traced.
- A dangling soft link in an UNKNOWN file (`f[key]` raises `KeyError`).
- A soft link or hard-link cycle in an UNKNOWN file: unbounded recursion in `print_structure`
  (IO:5451-5481) until `RecursionError`.
- A POST file with a 1-D `i_use` dataset.
- Minimal change: tolerate per-attribute decode errors (show a replacement or the raw bytes), detect cycles
  (track visited object ids) and skip dangling links with a note. With request 2 these would become typed
  exceptions or partial results.

## 5. `get_prior_model_info` when `x` is absent

- Now: `ds.attrs['x'].astype(float)` (Q:857) raises `KeyError` when a model dataset has no `x` attribute; the other
  attributes are read with `.get(..., default)`.
- Why: a PRIOR file written by hand or by an older version has `M<i>` datasets without `x`; one such model makes the
  call fail for that model (we report that model with nulls and keep the others).
- Minimal change: `'z': ds.attrs['x'].astype(float) if 'x' in ds.attrs else None` (or `np.arange(ds.shape[-1] + 1)`),
  documented in the docstring.

## 6. Figures: a read-only, no-side-effect mode and a single-sounding data view (DRAFT, found while building the figure route)

Observed against the pinned library while rendering figures for the UI (nothing was changed upstream):

- `plot_prior_stats` and `plot_post_stats` default to `hardcopy=True`, which writes image files next to the input
  file. We always pass `hardcopy=False` and run the renderer in a private working directory.
- `plot_profile` computes and WRITES statistics (`/M1`, ...) into the POST file. For a POST file without those groups
  we therefore use the read-only `plot_T_EV` instead; `plot_post_stats` draws nothing when the groups are missing.
  Request: a read-only option for `plot_profile` (compute in memory) or a documented "no write" guarantee.
- `plot_prior_stats` prints the absolute input path into the figure title. We pass a bare file name via a symlink in
  a private directory to avoid showing server paths. Request: a `title=` argument or titles that use the base name.
- `plot_data` has no single-sounding view: `i_plot=[k]` draws empty panels. The UI shows a window of up to 51
  soundings (`i_plot=range(s-25, s+26)`). Request: a single-sounding plot of `d_obs` +/- `d_std` against gate or
  time (and the same for prior and posterior predictions), reachable from the same function.
- Without selectors, `plot_prior_stats` draws every model and `plot_data` every `/D{i}`; the UI returns only the
  first figure. Request: a way to get the `Figure` objects back (return value) instead of relying on the current
  matplotlib figure.

## Explore profile drafts (7 to 9)

Found while building the Explore profile (`docs/design/explore-profile.md` §10 and §12, golden test
`tests/golden/explore_profile/`). Written by `parity-scout`; not filed on GitHub. Each numbered section is the text of
one upstream issue.

Line numbers refer to `integrate/integrate_plot.py` at upstream `0e642ccbe1d9392dc6417fe601246411c28a2d2f` (the
`../integrate_module` checkout on 2026-11-04, 4 commits after the pin `4d9c00b`). Up to line 2932 the file is
identical at the pin; from line 2933 on, the pin's lines are 2 lower (`find_points_along_line_segments` is at 3905
there, `h5_get_clim_cmap` at 4977). Every item below was reproduced against that checkout with the script at the end
of section 7.

## 7. Bug: `plot_profile` cell geometry (corners, last layer, last column, gaps) and the discrete clim fallback

`plot_profile_continuous` (2282) and `plot_profile_discrete` (1595) build the pcolormesh corners `DDc`, `ZZc` from the
cell centres `IID` (axis value per sounding) and `IIZ` (layer tops as elevation) with the same code: continuous
2741-2748, discrete 2020-2027. The gap mask is continuous 2752-2792, discrete 2031-2071. Items 7.1 to 7.5 hold for
both functions; 7.6 is the discrete colour scale.

### 7.1 The last layer is drawn as a 1 m cell above its own top

- Now: `ZZc[-1,:] = ZZc[-2,:] + 1` (2748; discrete 2027). Rows of `ZZc` are elevations going down (`ELEVATION - z`),
  so the bottom boundary of the last layer is 1 m *above* that layer's top: the last layer is a thin, upside-down
  cell, and nothing is drawn below the last top.
- Repro: tops at 50, 40, 20 m give `ZZc[:, 0] = [50, 40, 20, 21]`.
- Fix: subtract, and give the last layer the thickness of the one above it (or a documented constant):
  `dz = z[-1] - z[-2] if len(z) > 1 else 1.0; ZZc[-1, :] = ZZc[-2, :] - dz`. The code comment at 2740 ("plus 100")
  suggests a thick bottom layer was intended.

### 7.2 The last column's right corners are at elevation 0

- Now: `ZZc` is created with `np.zeros` (2742; discrete 2021) and only `ZZc[:-1, :-1]` and the last row are set
  (2747-2748), so `ZZc[:-1, -1]` stays 0. The last sounding's cells are trapezoids whose right side runs to elevation
  0: with terrain at 50 m the last column covers 0 to 50 m whatever the layers are.
- Repro: `ZZc[:, -1] = [0, 0, 0, 1]`.
- Fix: `ZZc[:-1, -1] = IIZ[:, -1]` (the last column flat at its own sounding's elevation), before the bottom row is
  set.

### 7.3 The bottom corners are shifted one axis unit to the right

- Now: `DDc[-1,:] = DDc[-2,:] + 1` (2745; discrete 2024). `DDc` holds x positions, so the bottom boundary's corners
  move 1 unit along the axis: every cell of the last layer is sheared by one column on `xaxis='index'|'id'` and by 1 m
  on `'x'|'y'`.
- Repro: `DDc[0] = [-0.5, 9.5, ...]`, `DDc[-1] = [0.5, 10.5, ...]`.
- Fix: `DDc[-1, :] = DDc[-2, :]`.

### 7.4 The half-unit shift `DDc = IID - 0.5` only fits the index and id axes

- Now: `DDc[:-1,:-1] = IID - 0.5` and `DDc[:-1,-1] = IID[:,-1] + 0.5` (2743-2744; discrete 2022-2023) give unit cells
  centred on each sounding. That is right for `xaxis='index'` and `'id'` (integer steps). For `'x'` and `'y'` the axis
  is in metres: column `j` then spans `a_j - 0.5 m` to `a_{j+1} - 0.5 m` (the sounding sits 0.5 m right of its
  column's left edge, not in the middle) and the last column is 1 m wide.
- Repro: soundings at x = 0, 10, 20, 120, 130, 140 m give the column edges
  `[-0.5, 9.5, 19.5, 119.5, 129.5, 139.5, 140.5]`.
- Fix (minimal; this is what integrate-ui draws): on the metre axes column `j` spans `a_j` to `a_{j+1}`, and the last
  column is as wide as the median positive spacing `w`:

  ```python
  a = x_axis_values  # sorted, as now
  if xaxis in ("x", "y"):
      d = np.diff(a)
      w = np.median(d[d > 0]) if np.any(d > 0) else 1.0
      edges = np.append(a, a[-1] + w)
  else:  # 'index', 'id': unchanged, unit cells centred on the sounding
      edges = np.append(a - 0.5, a[-1] + 0.5)
  DDc = np.tile(edges, (IID.shape[0] + 1, 1))
  ```

  Alternative: centred cells on the metre axes too (edges at the midpoints between neighbours, half a spacing past
  each end). Then a gap cannot be blanked without blanking half of a real column, so 7.5 would need a transparent
  column inserted at each gap. Either is fine for us; integrate-ui will follow what you choose.

### 7.5 A gap also blanks the column after it, which holds a real sounding

- Now: for a gap between `a_i` and `a_{i+1}`, every column whose `[DDc[0, col], DDc[0, col+1]]` overlaps
  `(a_i, a_{i+1})` is blanked (2783-2792; discrete 2062-2071). Because of the -0.5 shift (7.4), column `i+1` starts at
  `a_{i+1} - 0.5`, inside the gap, so it is blanked too, although it is the column of sounding `i+1` and its data.
- Repro: one gap between columns 2 and 3 (x = 20 and 120 m, `gap_threshold=50`) blanks columns `[2, 3]`.
- Fix: blank only the column that spans the gap,
  `gap_alpha[:, np.flatnonzero(np.diff(x_axis_values) > gap_threshold)] = 0.0`, which also replaces the nested loop.
  With the 7.4 edges that column is exactly `a_i -> a_{i+1}`.

### 7.6 `plot_profile_discrete` falls back to clim [10, 500] for a model without `clim`

- Now: when the PRIOR's discrete model has no `clim` attribute and no `clim` kwarg, `clim = [10, 500]` (1822-1824; the
  `[.1, 2600]` on 1823 is overwritten). The mode is drawn with `vmin=clim[0]-.5, vmax=clim[1]+.5` (2125-2128; the
  realization panel 2099-2102), so class ids 1, 2 and 3 all fall below `vmin`: every class gets the first colour and
  the class legend no longer matches the figure. Also, a `clim` kwarg is used only when the attribute is missing
  (1816-1821), the opposite precedence of `plot_profile_continuous` (2519-2527).
- Repro: a discrete `/M2` with `class_id = [1, 2, 3]`, `cmap` red, green, blue and no `clim` gives
  `vmin, vmax = 9.5, 500.5`, and classes 1, 2 and 3 are all drawn red.
- Fix: default to the class range, `clim = [np.min(class_id), np.max(class_id)]` when `class_id` exists, and let a
  `clim` kwarg win over the attribute as in the continuous function. (A colormap indexed by class position instead of
  class id would also survive class ids that are not consecutive.)

### Reproduction script (7.1 to 7.6)

Uses only the library, h5py, numpy and matplotlib (Agg); writes three small files to a temporary folder.

```python
import contextlib, io, os, tempfile
import h5py, matplotlib, numpy as np

matplotlib.use("Agg")
import integrate as ig
import matplotlib.pyplot as plt
from matplotlib.collections import QuadMesh

d = tempfile.mkdtemp()
fd, fp, fpo = (os.path.join(d, n) for n in ("DATA.h5", "PRIOR.h5", "POST.h5"))
# 6 soundings, a 100 m hole after the 3rd one
X = np.array([0.0, 10, 20, 120, 130, 140])
n = len(X)
with h5py.File(fd, "w") as f:
    f["UTMX"] = X
    f["UTMY"] = np.zeros(n)
    f["LINE"] = np.ones(n)
    f["ELEVATION"] = np.full(n, 50.0)
z = np.array([0.0, 10, 30])  # layer tops (depth)
with h5py.File(fp, "w") as f:
    m = f.create_dataset("M1", data=np.ones((5, 3)))
    m.attrs["z"] = z
    m.attrs["is_discrete"] = 0
    m.attrs["name"] = "Resistivity"
    m = f.create_dataset("M2", data=np.ones((5, 3)))
    m.attrs["z"] = z
    m.attrs["is_discrete"] = 1
    m.attrs["class_id"] = np.array([1, 2, 3])
    m.attrs["class_name"] = np.array([b"a", b"b", b"c"])
    # red, green, blue; no clim
    m.attrs["cmap"] = np.array([[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]]).T
with h5py.File(fpo, "w") as f:
    f.attrs["f5_prior"] = fp
    f.attrs["f5_data"] = fd
    for k in ("Mean", "Median", "HarmonicMean"):
        f[f"M1/{k}"] = np.tile([10.0, 100.0, 1000.0], (n, 1))
    f["M1/Std"] = np.full((n, 3), 0.1)
    f["M2/Mode"] = np.tile([1.0, 2.0, 3.0], (n, 1))
    f["M2/Entropy"] = np.zeros((n, 3))
    f["M2/P"] = np.zeros((n, 3, 3))
    f["T"] = np.ones(n)

mesh = lambda: [c for c in plt.gcf().axes[0].collections if isinstance(c, QuadMesh)][0]
with contextlib.redirect_stdout(io.StringIO()):
    ig.plot_profile(fpo, ii=np.arange(n), im=1, xaxis="x", gap_threshold=50, panels=["value"])
c = mesh().get_coordinates()
DDc, ZZc = c[..., 0], c[..., 1]
print(DDc[0])  # 7.4: [ -0.5   9.5  19.5 119.5 129.5 139.5 140.5]
print(DDc[-1])  # 7.3: [  0.5  10.5  20.5 120.5 130.5 140.5 141.5]
print(ZZc[:, 0])  # 7.1: [50. 40. 20. 21.]
print(ZZc[:, -1])  # 7.2: [0. 0. 0. 1.]
mask = np.ma.getmaskarray(mesh().get_array()).reshape(3, n).all(axis=0)
print(np.flatnonzero(mask))  # 7.5: [2 3]; column 3 is sounding 3
plt.close("all")
with contextlib.redirect_stdout(io.StringIO()):
    ig.plot_profile(fpo, ii=np.arange(n), im=2, xaxis="x", panels=["mode"])
qm = mesh()
print(qm.norm.vmin, qm.norm.vmax)  # 7.6: 9.5 500.5
print(qm.to_rgba(np.array([1.0, 2.0, 3.0]))[:, :3].tolist())  # 7.6: red, red, red
```

What integrate-ui does today: the Explore profile draws 7.1 to 7.5 the fixed way (`docs/design/explore-profile.md`
§4 and §10). Its golden test (`tests/golden/explore_profile/test_profile_reference.py`,
`test_the_library_still_has_the_section_10_quirks`) asserts that 7.1, 7.2, 7.4 and 7.5 are still in the library, so
an upstream fix shows up as a failing test on our side and we tighten the comparison then. 7.3 and 7.6 are not
asserted there yet (the fixture's `/M2` has a `clim`, so 7.6 does not occur in it).

## 8. Feature request: chainage from `find_points_along_line_segments`, and a polyline profile in `plot_profile`

- Now: `find_points_along_line_segments(X, Y, Xl, Yl, ID=None, tolerance=None, method='closest')` (3907) returns
  `(indices, distances, segment_ids)` (4037-4039). It computes each point's projection parameter `t` on each segment
  (4004, clamped to [0, 1] at 4007) and discards it, so a caller that wants the position along the line (chainage)
  must redo the projection. `plot_profile` (1444) cannot take a line: the caller passes `ii` and picks
  `xaxis='x'|'y'`, which folds a profile that turns (east, then north) onto one coordinate.
- Why: a profile along a drawn polyline is the natural section when the survey is not one straight flight line.
  integrate-ui recomputes the chainage from the returned `segment_ids` and the clamped `t` (`_along_polyline` in
  `src/backend/integrate_ui/adapter/post_arrays.py`), which duplicates library geometry.
- Request A, chainage: an opt-in fourth return value, so the 3-tuple stays the default.

  ```python
  idx, dist, seg, chainage = find_points_along_line_segments(
      X, Y, Xl, Yl, tolerance=100, return_chainage=True
  )
  # chainage[k] = sum of the lengths of the segments before seg[k] + t[k] * length(seg[k]), t clamped to [0, 1]
  ```

  Please also document what happens past the ends. With the clamp, every point beyond an end of the line but within
  `tolerance` gets chainage 0 (or the line length), so several soundings stack in one column. An option to return
  the unclamped `t` on the first and last segment (negative chainage, or beyond the length), or to exclude those
  points, would let callers choose. And document the tie rule at a vertex: today the first segment wins
  (`distances < min_distances`, 4017).
- Request B, polyline in `plot_profile`: for example `plot_profile(f_post_h5, line=(Xl, Yl), buffer=100,
  xaxis='chainage', ...)` selects the soundings with request A, sorts them by chainage, uses chainage in metres as the
  x axis (label "Distance along the profile (m)") and applies `gap_threshold` on that axis.
- Request C, speed: the loop over segments (3988-4019) is vectorised over points but not over segments. On 200 000
  random soundings it takes 0.02 s for 1 segment, 0.15 s for 49 and 0.53 s for 199 (our measurement, one machine). A
  broadcast over `(points, segments)` in chunks of points, plus a bounding-box prefilter (a point outside the line's
  bounding box grown by `tolerance` cannot be selected), keeps it interactive. integrate-ui does that prefilter
  itself before calling the function today.
- Small: `method` accepts `'closest'`, `'within_tolerance'` and `'perpendicular'`, but all three select
  `min_distances <= tolerance` (4022-4032). Document that they are the same, or remove the parameter.

## 9. Note: the library's map and profile use different defaults for a model without `clim` / `cmap`

- Now: `h5_get_clim_cmap` (4979) falls back to `clim = [10, 500]` (5015; the `[.1, 2600]` on 5014 is overwritten)
  and `cmap = 'jet'` (5021). `plot_xy` (386), `plot_feature_2d` (811), `plot_prior_stats` (4180), `plot_post_stats`
  (4661) and `post_to_voronoi_columns` (5810) use it. `plot_profile_continuous` instead uses
  `get_colormap_and_limits('resistivity')` (2446): the 443-colour GEUS map with `clim = [0.1, 2600]` (202), always
  with `LogNorm` (2820, 2839, 2859, 2879). Neither docstring mentions the other.
- Effect: for a PRIOR written by `prior_model_layered` (no `clim`, no `cmap`) the library's own map of a posterior
  resistivity statistic (jet, 10 to 500) and its profile of the same values (GEUS colours, 0.1 to 2600) disagree, so
  one value has two colours in two figures of the same result.
- Request: one default for continuous models, defined in one place. For example, `h5_get_clim_cmap` returns
  `get_colormap_and_limits('resistivity')` for a resistivity model, and `plot_profile_continuous` calls
  `h5_get_clim_cmap`. At least, a note in both docstrings.
- What integrate-ui does: it follows each library function (the map with the rule of `h5_get_clim_cmap`, the profile
  and line section with that of `plot_profile_continuous`, `_profile_scale` in `adapter/post_arrays.py`) and prints
  the colour source under the profile and line sections, so the difference is visible. If upstream unifies the defaults, we follow.
- Update 2026-11-10 (pin `df8eda6`, library 1.0.2, upstream commit `1f014e3`): partly resolved at the source.
  `prior_model_layered`, `prior_model_workbench`, `prior_model_workbench_direct` and `prior_model_smooth` (so also
  `prior_model_blocky` and `prior_model_sharp`) now store `clim` = `[0.1, 2600]` and `cmap` = the colours of
  `get_colormap_and_limits('resistivity')` on `/M1`, so the map and the profile of such a PRIOR agree. Still open:
  `h5_get_clim_cmap` keeps the jet / [10, 500] fallback for every PRIOR without these attributes (files written
  before 1.0.2, by hand, or by other generators), and neither docstring mentions the other default.

## Explore region draft (10)

Found while designing the Explore region posterior summary (`docs/design/explore-region.md` §8 and §9, design contract
2026-11-10; not yet implemented). Written by `parity-scout`; not filed on GitHub. The numbered section is the text of
one upstream issue.

Line numbers refer to upstream `df8eda6f0745375d0f4d4e532fa34d0f1be927c7` (the `../integrate_module` checkout on
2026-11-10): `integrate/integrate_plot.py` (P) and `integrate/integrate.py` (I). Neither function changed since the
pin `4d9c00b`: in I the lines are the same, in P the pin's lines are 3 lower (`plot_post_stats` is at 4474 there).
Every item below was checked by reading that code.

## 10. Feature request: a region variant of `plot_post_stats`, and a read accessor for the stored posterior statistics

- Now: `plot_post_stats(f_post_h5, i_plot=0, Mkey=[], nr=100, use_log=None, showInfo=0, im=None, **kwargs)` (P:4477)
  draws ONE sounding: `i_plot` is an int (bounds check `i_plot < 0 or i_plot >= n_data`, P:4587, fails for an array;
  the hardcopy name uses `%d`, P:4976). No library figure summarises the posterior of a set of soundings (a region)
  with depth. `integrate_posterior_stats` (I:476) writes per-sounding statistics into POST
  (`/Mx/Mean|Median|Std|LogStd|LogMean|HarmonicMean` `[Np, Nm]`, I:768; `/Mx/Mode|Entropy` `[Np, Nm]` and
  `/Mx/P` `[Np, Nclass, Nm]`, I:821, I:828), but the library has no public function to read them back for a list of
  soundings: the closest, `extract_feature_at_elevation` (`integrate_io.py`), returns one value per sounding at one
  elevation, and `plot_post_stats` reads only `Mean` and `Median` (P:4616, P:4621) inline with h5py.
- Why: integrate-ui gets a Region panel "Posterior with depth" (`docs/design/explore-region.md` §3, §4): for the
  soundings inside a lasso, box or coherent area it draws p5/p50/p95 ACROSS the soundings of each one's stored
  `/M{k}/HarmonicMean` (default; `Median`, `Mean`, `LogMean` selectable), a separate uncertainty track (`LogStd`, else
  `Std`; `Entropy` for a discrete model), the mean over the soundings of `/M{k}/P`, and the same for the soundings
  outside the region as reference. That is aggregation of library-computed arrays, but it is not a library figure,
  so our golden test (every interactive view checked against a library figure, same arrays) can only compare its
  one-sounding degenerate case with `plot_post_stats(f_post_h5, i_plot=i, im=k)`. And our adapter reads
  `/M{k}/*` with h5py, which duplicates knowledge of the POST layout.
- Request A, a region figure: either `plot_post_stats(..., i_plot=array)` or a new function, for example

  ```python
  plot_post_stats_region(
      f_post_h5, ii, im=1, key="HarmonicMean", pct=(5, 50, 95), compare=True, hardcopy=False
  )
  # continuous: with depth, np.nanpercentile(post['/M{im}/{key}'][ii], pct, axis=0) (band + p50 line),
  #   a second panel with the same percentiles of /M{im}/LogStd (decades), and with compare=True the
  #   same curves for the complement of ii (dashed);
  # discrete: with depth, np.nanmean(post['/M{im}/P'][ii], axis=0) as stacked bars per layer (class
  #   colours from the PRIOR), a second panel with the percentiles of /M{im}/Entropy, and the
  #   complement's mean P with compare=True.
  ```

  With a documented default of `key='HarmonicMean'` (the trimmed harmonic mean, 10 % cut from each tail, I:727,
  I:746) and a label stating that the band is the spread ACROSS soundings (lateral variability), not posterior
  uncertainty. It only reads stored statistics, so it needs no PRIOR realizations and writes nothing. Please also
  return the `Figure` (request 6). With it, integrate-ui's golden test gets a real Tier-1 figure for the region case.
- Request B, a read accessor: for example `get_post_stat(f_post_h5, im, key, ii=None)` returning the stored
  `/M{im}/{key}` rows for the sounding indices `ii` (all when `None`) as an array, plus the model's `z` (layer
  tops), and raising a clear error when the statistic is not in the file (older POST files have no
  `HarmonicMean`). Reading `ii` in sorted chunks matters: `/M2/P` of a 155,820-sounding file with 8 classes and 30
  layers is 300 MB as float64. This is one case of the array-accessor ask (`docs/PLAN.md` §9 item 2: lightweight stat
  accessors for interactive views without matplotlib); with it our adapter stops reading `/M{k}/*` itself.
- Note C, `plot_post_stats` recomputes what is stored:
  - Discrete middle panel: `P_class` is recomputed from the realizations (P:4896 to P:4900, `np.sum(M_all[:, i] ==
    class_val) / N_all`) although `integrate_posterior_stats` stores exactly that as `/Mx/P` (I:843, `n_post / nr`
    over the same `i_use` row). To get the realizations it loads the WHOLE prior model array (`f_prior[Mkey][:]`,
    P:4653) and then indexes the accepted rows (P:4654). Reading `/Mx/P[i_plot]` when present would be faster and
    guarantee that the figure shows the stored numbers (today they agree only up to the float32 storage of `P`).
    The panel's class count is `len(class_name)`, while the stored `P` uses `len(class_id)`: a PRIOR without
    `class_name` gets an empty panel.
    It also computes `M_mode` with `scipy.stats.mode` per layer (P:4891 to P:4894) and never uses it (`/Mx/Mode` is stored).
  - Continuous middle panel: `Mean` and `Median` come from the stored statistics only when BOTH exist (P:4781),
    otherwise from the realizations; `HarmonicMean`, `LogMean` and `LogStd` are never shown, and there is no `key`
    argument. The grey band labelled `95% CI` is p2.5 to p97.5 of the realizations (P:4788, P:4789, P:4796), while
    the docstring (P:4522) says "±1 Std". Please fix the docstring, and consider an option to draw the stored
    `HarmonicMean` (the statistic integrate-ui shows by default).
- What integrate-ui does meanwhile: the panel's caption names `integrate_posterior_stats`, every dataset read and
  the aggregation, and points to `plot_post_stats(f_post_h5, i_plot=i, im=k)` as the one-sounding library figure.
  Its p5 to p95 band is across soundings, a different quantity from the library's p2.5 to p97.5 of one sounding's
  realizations, and is labelled so. The golden test compares a one-sounding region with `stat=Median` against the
  figure's blue `Median` line and its `P_class` lines (tolerance 1/n_accepted).

## Generic prior drafts (11)

Found while writing the generic prior inventory for the Prior page (ROADMAP Phase 4). Written by `parity-scout`;
not filed on GitHub.

## 11. Generic prior generators: validation, docstrings and output layout

The full text, items U1 to U23 with line numbers at upstream `df8eda6` and the reproductions, is section 8 of
[`modules/prior-generic.md`](modules/prior-generic.md#8-upstream-notes-drafts-not-filed). In short: the documented
choice `'lognormal'` crashes `prior_model_layered` and `prior_model_workbench_direct` (U1); choices and depth/RHO
bounds are not validated (U2, U4, U22); `RHO_std` means two different things for log-normal draws (U3);
`prior_model_workbench` writes zero resistivity above `z1 > 0` (U5) and has broken automatic names (U6); the `/M2`
layout and the index of "Number of layers" differ between generators (U9, U10); no `seed` argument (U13), no
provenance attributes (U15), and the wrappers `prior_model_blocky` / `prior_model_sharp` hide every option behind
`**kwargs` (U20).

Update 2026-11-11 (pin `db571a7`, library 1.0.2): upstream commit `db571a7` resolves U1, U2 and U6, partly U3, U4,
U9, U19, U21 and U23, and deprecates `prior_model_workbench` / `prior_model_workbench_direct`. Still open: U5, U7, U8,
U10 to U18, U20, U22; U10 is now contradicted by the new docs (`doc/prior.rst` and the smooth docstring claim one
`/M2` layout with interface depths first; smooth/blocky still write layer tops starting at `z1`). New drafts: U24
(blocky changed meaning silently: top layer log-uniform, `RHO_ref` dropped, seeded output differs), U25
(`RHO_mean <= 0` with `'lognormal'` gives `ZeroDivisionError` / numpy's `sigma < 0`), U26 (stale `_draw_rho`
docstring). Status table and texts: [`modules/prior-generic.md`](modules/prior-generic.md) sections 0 and 8.

## Rejection sampler drafts (12 to 15)

Found while writing the rejection sampler inventory (ROADMAP Phase 4), and three findings of `qa` (golden tests,
2026-11-10) that parity-scout verified at the pin `df8eda6`. Written by `parity-scout`; not filed on GitHub.

## 12. `integrate_rejection`: reproducibility, progress, outputs and docstrings

The full text, items R-U1 to R-U22 with line numbers and reproductions, is section 8 of
[`modules/inversion-rejection.md`](modules/inversion-rejection.md#8-upstream-notes-drafts-not-filed). In short: no
`seed` argument (R-U1); fork-started pool workers share one random stream, so posterior samples of different
soundings are correlated and a run with a progress callback is not repeatable (R-U2); no cancel hook, and a killed
parallel run leaves its `/dev/shm` segments (R-U3); the jax backend calls the documented three-argument callback with
two arguments and fails (R-U5); all `**kwargs` go on to `integrate_posterior_stats`, including `usePrior` and a
second meaning of `Nbatch` (R-U6); output at `showInfo` 0 and -1 (R-U7); soundings outside `ip_range` get random
`i_use` rows (R-U9); `/EV_post` is always NaN (R-U10); no run provenance (R-U11); unchecked choices (R-U20); CLI
defaults and the `--ip-range` parsing (R-U19).

## 13. Importing jax shifts numpy's global random stream (qa finding)

- Now: `jax/_src/clusters/k8s_cluster.py:36` (jax 0.12.0.1, the version the library resolves) has a default argument
  `wait=np.logspace(-1, 1, 5) * np.random.rand(5)`, evaluated when jax is imported. `np.random.seed(0); import jax;
  np.random.rand()` returns the 6th number of the seed-0 stream (verified). `integrate_rejection` imports the jax
  backend lazily (`integrate/integrate_rejection.py:424`), after it drew the `N_use` subset and the initial `i_use`,
  so with `REJECTION_BACKEND=jax` (or `backend='jax'`) a run seeded with `np.random.seed` gives a different posterior
  when jax was not yet imported in the process than when it was (verified: two seeded calls in one process differ;
  with `import jax` before the seed they agree).
- Why: integrate-ui records a seed with every run (ADR-0014) and its golden tests rebuild posteriors from a seed; qa
  had to build each golden project in a fresh interpreter with `backend="numpy"` (commit `31154a0`).
- Ask: import `integrate_rejection_jax` before the first draw (or at module import when the backend is jax), or
  better, the `seed` / `rng` argument of R-U1; and report the import-time draw to jax (a library should not consume
  the global numpy stream at import).
- What integrate-ui does meanwhile: every inversion runs in a fresh interpreter; the worker imports jax before
  seeding when the backend is jax and passes `backend` explicitly.

## 14. Entry points silently do nothing outside the main process (qa finding)

- Now: `if multiprocessing.current_process().name != 'MainProcess': return None` guards `integrate_rejection`
  (`integrate_rejection.py:201`), `integrate_rejection_em_height` (`:849`), `prior_data_gaaem`
  (`gaaem_forward.py:460`), `prior_data_simpeg` (`simpeg_forward.py:513`), `prior_data_anemone`
  (`anemone_forward.py:1200`) and the generic prior generators `prior_model_layered`, `prior_model_workbench_direct`,
  `prior_model_workbench`, `prior_model_smooth` (`integrate.py:1486`, `:1723`, `:1870`, `:2153` at `df8eda6`;
  `:1487`, `:1717`, `:1866`, `:2158` at `db571a7`; so also
  `prior_model_blocky` and `prior_model_sharp`). Called from a `multiprocessing.Process` (fork or spawn) they return
  `None`, write no file and print nothing (verified for `integrate_rejection` and `prior_model_layered`).
  `integrate_posterior_stats` is not guarded and works in a child (verified). Not every entry point is guarded:
  qa's wording "the library's entry points" holds for these nine.
- Why: a caller that runs the library in a worker process (a GUI, a test harness, a job queue) gets a silent no-op;
  upstream's own frontend renames its child process to `"MainProcess"` to get past the guard.
- Ask: raise a `RuntimeError` that names the function, or do what `forward_simpeg` does (`simpeg_forward.py:415`):
  skip only the process pool in a child and run serially. (Also item U14 of request 11.)
- What integrate-ui does meanwhile: every library call runs in a fresh interpreter (`subprocess`), never in a
  `multiprocessing` child (ADR-0014 "Worker").

## 15. `plot_data_prior_post` draws no ±2σ lines for a data type with a 3-D `Cd` (qa finding)

- Now (`integrate/integrate_plot.py`, P): when `/D{id}/d_std` is missing, `d_std = np.sqrt(np.diag(Cd[i_plot]))` for
  a 3-D `Cd` (P:3787, P:3788) is a 1-D vector, and the ±2σ lines index it as `d_std[i_plot, :]` (P:3826, P:3827 and
  P:3839, P:3840) inside a bare `except: pass`, so the lines are silently missing (verified). For a 2-D `Cd`, `d_std =
  np.sqrt(Cd)` (P:3790) takes the square root of every matrix element and the lines then use row `i_plot` of it (wrong
  values; none when `i_plot >= nd`). The figure reads `d_std` before `Cd` (P:3782), the sampler `Cd` before `d_std`
  (`integrate_rejection.py:1516`), so a file with both is plotted with a different noise than it was inverted with.
- Ask: one row `s = np.sqrt(np.diag(Cd[i_plot] if Cd.ndim == 3 else Cd))`, used as `d_obs[i_plot, :] ± 2 * s`; the
  sampler's precedence; no bare `except`.
- What integrate-ui does meanwhile: the Data tab draws ±2σ from `sqrt(diag(Cd[i]))` for such a type (labelled as our
  addition, `docs/design/data-browser.md`, `adapter/data_arrays.py`), so it shows lines where the library figure has
  none; the ledger row of `plot_data_prior_post` records the difference.

## 3D view draft (16)

Found while specifying the 3D tab's "Transparency from uncertainty" tick box (owner-approved 2026-11-13; shipped on
main the same day with the workaround below, `docs/design/view-3d.md` §3.1). Written by `parity-scout`; still a
draft: not filed on GitHub, the owner has not approved filing it. The numbered section is the text of one upstream
issue.

Line numbers refer to `integrate/integrate_plot.py` (P) at the pin `db571a7e7b8d140bb8446d7ea78485e694ae4f81`. The
`../integrate_module` checkout on 2026-11-13 is at `d63cb83`: the four Voronoi functions are byte-identical there,
104 lines lower (`post_to_voronoi_columns` at P:5780 instead of P:5676). Every item below was checked by reading that
code.

## 16. Feature request: two statistics on the same Voronoi columns, and opacity from uncertainty in `plot_voronoi_3d`

- Now: `post_to_voronoi_columns(f_post_h5, ii=None, im=1, key=None, ...)` (P:5676) reads ONE statistic
  (`f[f'/M{im}/{key}'][:]`, P:5744) and returns it as `values` (P:5824); `voronoi_columns_to_grid` (P:5852) stores it
  as cell data `value` / `log10_value` (P:5906, P:5908). `plot_voronoi_3d` (P:5971) draws the cells inside
  `threshold` with opacity 1 and the others with one scalar `opacity_out` (P:6025, P:6028). There is no way to get a
  second statistic (for example the uncertainty `Std`, `LogStd` or `Entropy`) on the same columns, and no per-cell
  opacity.
- Why: integrate-ui's 3D tab (a web view that renders the arrays of these functions, with the threshold, opacity and
  exaggeration controls of `plot_voronoi_3d`) gets an optional "Transparency from uncertainty" tick box, so a
  well-resolved body stays solid and a poorly-resolved one fades. The rule, per cell inside the threshold range:

  ```text
  opacity = 1 - strength * u                    (cells outside the range keep opacity_out)
  u = Entropy                                   discrete model (normalised by log(n_classes), so 0..1)
  u = clip((s - s_low) / (s_high - s_low), 0, 1)   continuous model, s = LogStd when the column scale is
                                                  log (columns['log']), else Std
  ```

  Without library support, (1) we must call `post_to_voronoi_columns` twice and align the rows ourselves, and (2)
  there is no library figure to check our view against: our rule is that every interactive view has a golden test
  against the library figure that uses the same arrays, so today the tick box has no reference at all.
- What the second call costs and where it can go wrong (our workaround: a second call with `key='Entropy'|'LogStd'|'Std'`,
  `ii=columns['sounding']` of the first call and the same `im`, `r_max`, `iz_step`, `z_max`, aligned by `sounding`):
  - It reads the whole `/M{im}/{key}` (P:5744, before `ii` is applied) and rebuilds the shapely Voronoi diagram, so
    the job takes about twice as long.
  - Its row filters run on the second statistic: a sounding whose uncertainty is NaN in every layer is dropped
    (P:5770), so the rows of the two calls can differ and must be matched by `sounding`; the Voronoi cells of the
    reduced point set can differ from the first call's (we keep the first call's geometry).
  - It raises `KeyError` when the POST file has no `/M{im}/{key}` (statistics not computed) and `ValueError` when it is
    NaN for all the selected soundings, after the first call already succeeded.
- Request A, extra statistics on the same columns: for example

  ```python
  col = post_to_voronoi_columns(f_post_h5, ..., key="Median", extra_keys=["LogStd"])
  col["extra"]["LogStd"]  # (Nc, nz) float, same rows ('sounding') and layers ('iz') as col["values"]
  ```

  The row filters (all-NaN, duplicate X/Y, cells without area) use `key` only, so the extras never change the
  geometry; an extra that is NaN somewhere stays NaN; a missing extra raises a clear error naming the dataset.
  `post_to_voronoi_grid(..., extra_keys=...)` passes it on and `voronoi_columns_to_grid` stores each extra as cell
  data under its own name (for example `grid.cell_data['LogStd']`), on the same cells as `value`. A convenience
  `extra_keys='uncertainty'` that resolves to `Entropy` (discrete), `LogStd` (log scale) or `Std` would let callers
  avoid repeating that choice.
- Request B, opacity from uncertainty in `plot_voronoi_3d`: for example

  ```python
  plot_voronoi_3d(
      grid,
      threshold=[1, 30],
      opacity_out=0.05,
      # cell data name (an extra from request A); None = today's behaviour
      opacity_by="LogStd",
      # [s_low, s_high]; default [0, 1] for Entropy, else the min/max of the cell data
      # (what post_to_voronoi_columns uses as clim for Std/LogStd, P:5807, P:5808)
      opacity_range=None,
      # 0..1; 0 = today's behaviour
      opacity_strength=1.0,
  )
  ```

  Opacity of a cell inside `threshold` = `1 - opacity_strength * u`, `u` as in the rule above (Entropy used as is,
  clipped to 0..1); cells outside keep `opacity_out`; a cell with NaN `u` stays opaque (please document whatever
  you choose, we will follow it). A strength slider next to the existing ones when `sliders=True`. Depth peeling is
  already on (P:6014); pyvista's `add_mesh(opacity=<per-cell array>)` may be enough for the drawing.
  Please also expose the rule as a pure function, for example

  ```python
  voronoi_cell_opacity(grid, threshold=None, opacity_out=0.05, opacity_by=None,
                       opacity_range=None, opacity_strength=1.0, scalars=None) -> np.ndarray  # (n_cells,)
  ```

  used by `plot_voronoi_3d` itself. That makes a golden test possible without rendering: integrate-ui compares its
  per-cell opacity with this array on the same grid (all wedges of one prism get the same value).
- What integrate-ui does meanwhile: the backend makes the second `post_to_voronoi_columns` call described above
  (ledger row `post_to_voronoi_columns`), resolves an `auto` choice of the statistic itself (`Entropy` for a discrete
  model, else `LogStd` for a log-scale one, else `Std`), and still builds the 3D view without the uncertainty when the
  second call fails or the statistic is missing. The 3D tab applies the rule itself, in 16 opacity levels, and labels
  it as integrate-ui's display option with no library counterpart (ledger row `plot_voronoi_3d`); its golden test
  covers the option off only. A NaN `u` stays opaque today; that and the defaults for `s_low` / `s_high` will follow
  what upstream chooses.

## 17. Feature request: class probability (`key='P'`, `ic=`) in `post_to_voronoi_columns`

Draft, not filed: the owner has not approved filing anything upstream. Found while the owner asked for the class
probability `/M{k}/P` (shape `[N, classes, layers]`) of a discrete model in the 3D tab. Line numbers refer to the
`../integrate_module` checkout at `d63cb83` (`post_to_voronoi_columns` at P:5780).

- Now: `post_to_voronoi_columns` reads one 2-D statistic `/M{im}/{key}` (`[N, layers]`), for example Median, Mode or
  Entropy. `/M{im}/P` has a class axis, so it cannot be used, and there is no `ic` argument. `plot_feature_2d` already
  does this for the map: `key='P'` takes `ic` (default 0, with a printed note) and reads `f_post[dstr][key][:, ic, iz]`
  (P:954 to P:956; the elevation path goes through `extract_feature_at_elevation(..., ic=ic)`, P:924).
  `plot_voronoi_3d` and `post_to_voronoi_grid` build on `post_to_voronoi_columns`, so they inherit the gap.
- Request: `post_to_voronoi_columns(..., key='P', ic=<class index>)` returns the probability of that class as
  `values`: linear 0..1 (not log, `columns['log']` False), `clim=[0, 1]`, a sequential colormap (not the categorical
  class colormap), `is_discrete` kept so callers know the model is discrete. `ic` indexes the PRIOR's `class_id`
  order (`class_id` attribute of `/M{im}`, read at P:825), not the class value itself; please document that and
  raise a clear error when `ic` is out of range. Same row filters as today (all-NaN, duplicate X/Y, cells without
  area), applied to the selected class. `post_to_voronoi_grid(..., ic=...)` and `plot_voronoi_3d` (through the
  grid) pass it on, and the title or colour bar says "P(class_id=...)". Mirror `plot_feature_2d`: `ic=None` with
  `key='P'` may default to 0 as there, though an error is clearer.
- Composes with request 16: `extra_keys` could name `P` with `ic` (for example a per-key `ic`), and `opacity_by`
  would work unchanged on a P cell array.
- What integrate-ui does meanwhile: a workaround adapter in the backend reads `/M{im}/P[:, ic, :]` itself for the same
  soundings and layers the library chose in a normal `post_to_voronoi_columns` call, and calls the library only for the
  geometry (ledger rows of the three Voronoi functions).

## Ask tab drafts (18 to 23)

Found while reviewing the query and LLM functions for the Ask tab ([ADR-0018](../decisions/ADR-0018-decision-tab-becomes-ask.md),
plan [`2026-11-27-ask-tab.md`](../superpowers/plans/2026-11-27-ask-tab.md)). Written by `parity-scout` on
2026-11-27. These are still drafts: they are not filed on GitHub, and the owner has not approved filing anything
upstream. Each numbered section is the text of one upstream issue.

Line numbers refer to `integrate/integrate_query.py` (Q) and `integrate/integrate_io.py` (IO) at the pin
`db571a7e7b8d140bb8446d7ea78485e694ae4f81`. `integrate_query.py` is byte-identical in the `../integrate_module`
checkout of 2026-11-27 (`6625325`). Every item below was checked by reading that code.

## 18. `query_percentile`: return the unit and the kind of the metric

- Now: `query_percentile` (Q:325) returns `meta` with `X`, `Y`, `N_data`, `N_post`, `i_use`, `percentiles`
  (Q:382 to Q:387). What the numbers measure is decided inside `_compute_metric` (Q:85): for a model with depth it is
  a thickness in the unit of the `x` attribute (metres by convention, Q:140 to Q:143); for a scalar model it is the
  raw model value (Q:122 to Q:123). Neither the kind nor the unit is returned. `save_prior_model` stores an optional
  `unit` (and `label`) attribute on `/M{im}` (IO:352, IO:582), but `get_prior_model_info` (Q:835) does not return
  them.
- Why: integrate-ui's Ask tab shows a percentile answer as "P50 over the area = 12.3 m", with one map per percentile
  and a colour bar label. Without a unit from the library, it has to read the `/M{im}` attributes itself. It also has
  to repeat the scalar test `(z[-1] - z[0]) == 0 or n_layers == 0`, which the module already writes out in six
  places (Q:122, Q:168, Q:261, Q:900, Q:944, Q:1516).
- Request:
  1. `query_percentile` adds `meta['im']`, `meta['metric_kind']` (`'thickness'` or `'value'`) and `meta['unit']`
     (`'m'` for a thickness, the model's `unit` attribute or `None` for a value).
  2. `get_prior_model_info` also returns `unit`, `label` (`None` when absent) and `is_scalar`.
- What integrate-ui does meanwhile: the planned `percentile` job writes the unit into its `meta.json` from the PRIOR
  attributes, marked as a workaround in the adapter. The ledger rows of `query_percentile` and `get_prior_model_info`
  point here.

## 19. Query evaluation: progress and cancel hooks, a sounding subset, and an error for a missing file

- Now: `query_probability` (Q:266) and `query_percentile` (Q:325) loop over every sounding with `tqdm` (Q:307,
  Q:375). There is no callback and no way to stop between soundings. `query` (Q:391) prints and returns `(None, {})`
  when the POST file is missing (Q:412 to Q:414) instead of raising. Every sounding of `i_use` is evaluated, and each
  needed `/M{im}` is read into memory in full (Q:249).
- Why: integrate-ui runs these calls as background jobs with a progress bar and a cancel button (AGENT.md rule 9).
  Today it replaces the module's `tqdm` name to see progress and kills the worker process to cancel. It also needs
  only some soundings: those inverted in the run (the others are set to NaN after the call), or those of a selected
  region for a volume.
- Request:
  1. `query`, `query_probability` and `query_percentile` take `progress_callback=None` (called as
     `callback(done, total)`) and `should_stop=None`. `should_stop` is a callable checked between soundings; when it
     returns True, the call raises a documented exception, for example `QueryCancelled`.
  2. An optional `ii=None` (sounding indices) evaluates only those soundings and returns arrays of the same length
     as `ii`, with `meta['ii']`.
  3. `query` raises `FileNotFoundError` for a missing POST file, as `_load_query_inputs` already does for a missing
     PRIOR (Q:233 to Q:234).
  4. The docstrings say that each needed `/M{im}` is loaded in full (memory: realizations x layers x 8 bytes per
     model).
- What integrate-ui does meanwhile: it replaces `tqdm` (`adapter/query_worker.py`), kills the worker to cancel, and
  sets soundings that were not inverted to NaN after the call (ADR-0015).

## 20. Query figures: NaN-safe defaults in `query_percentile_plot`, and return the figure from `query_plot`

- Now:
  - `query_percentile_plot` (Q:706) defaults to `clim = [percentile_values.min(), percentile_values.max()]` (Q:748)
    and titles each panel with `np.median(vals)` (Q:770). One NaN sounding makes the colour limits and every title
    NaN.
  - `query_plot` (Q:423) returns `None` after `plt.show()` (Q:703). `query_percentile_plot` returns the figure
    (Q:798).
  - `query_plot`'s detail view (`ip=...`) reads `query_dict['constraints'][0]` (Q:574), so it raises `KeyError` for a
    percentile query.
  - `query_plot` defaults to `cmap='hot_r'` (Q:529); `query_percentile_plot` defaults to `'viridis'` (Q:747).
- Why: integrate-ui's probability and percentile maps are interactive views of the arrays these functions return.
  Each map has a golden test against the library figure (same arrays, same colour limits). A POST whose run left
  soundings out has NaN there, and then the test has to pass `clim` itself.
- Request:
  1. Use `np.nanmin`, `np.nanmax` and `np.nanmedian` at Q:748 and Q:770.
  2. `query_plot` returns the figure, as `query_percentile_plot` does. Together with draft
     [6](#6-figures-a-read-only-no-side-effect-mode-and-a-single-sounding-data-view-draft-found-while-building-the-figure-route),
     this gives a mode without `plt.show()` and without files.
  3. The `ip=` view supports a `metric` query, or raises a clear `ValueError`.
  4. A question for the maintainers: is `hot_r` meant to stay the default for probability? integrate-ui's default
     colormaps must be perceptually uniform and colourblind-safe (its rule 11). Its map may therefore use another
     colormap and pass it as `cmap=` in the golden test.
- What integrate-ui does meanwhile: the golden tests pass `clim` from the finite values. They also pass `cmap` when
  the UI's colormap differs from the library default.

## 21. LLM calls: a timeout, consistent errors, and no stdout output by default

- Now:
  - `query_test_llm` (Q:1567) and `query_from_text` (Q:1277) each make a blocking `litellm.completion` call
    (Q:1599; Q:1365, plus one retry at Q:1399). No `timeout` is passed, so LiteLLM's own default applies, and there
    is no way to stop the call from inside the process.
  - `query_test_llm` puts every failure of the call into `result['error']` as `str(e)` (Q:1626 to Q:1627), but it
    raises `ImportError` when LiteLLM is missing (Q:1588 to Q:1593). The error text is passed on as it is, so
    anything the provider or LiteLLM echoes back reaches the caller.
  - The test prompt uses `max_tokens=256` and no system prompt. `query_from_text` uses `max_tokens=4096` and a long
    system prompt, so a pass or a failure of the test does not carry over exactly. For example, a thinking model can
    use up its 256 tokens and fail the test, yet work in `query_from_text`.
  - `query_from_text` always prints `Interpretation: ...` (Q:1424), even with `verbose=False`.
- Why: integrate-ui runs `query_test_llm` (a "Use this model" button) and `query_from_text` (the Ask question box)
  in worker processes. A typed key lives only in memory and must never appear in an error, log or file (its rule 12).
  Today, cancelling an LLM call means killing the worker, and a hung provider only stops at LiteLLM's timeout.
- Request:
  1. A `timeout=None` argument on `query_from_text`, `query_test_llm` and `title_from_json`, passed to
     `litellm.completion`, and a `max_tokens` argument on `query_test_llm`.
  2. `query_test_llm` returns a missing LiteLLM as `{'ok': False, 'error': ...}` like any other failure, or its
     docstring documents the `ImportError`.
  3. Remove the key from error texts before they are returned or raised (replace any occurrence of `api_key` with
     `***`).
  4. Optional: `query_test_llm(..., f_prior_h5=None)` runs the real system prompt, so it tests what `query_from_text`
     will send.
  5. Print `Interpretation:` only when `verbose` is set.
- What integrate-ui does meanwhile: the worker hides the key in every error text (as the `text_query` job does) and
  cancels by killing the worker process. A failed test is worded as "this model did not answer the test prompt",
  not "this model cannot be used".

## 22. A published schema and validation for the query dict (the `save_query` / `load_query` format)

- Now:
  - `save_query` (Q:801) writes `json.dump(query, f, indent=2)` of whatever dict it is given (platform text
    encoding, ASCII because of `ensure_ascii`, no trailing newline) and prints `Query saved to ...`. `load_query`
    (Q:817) returns `json.load(f)` with no check.
  - The schema exists only as prose: the docstrings (Q:286, Q:351) and two Markdown tables in the LLM system prompt
    (Q:1025 to Q:1038, Q:1066 to Q:1076).
  - Unknown values fall back silently:
    - a `value_comparison` other than `'<'` acts as `'>'` (Q:137, Q:178), so `'<='` means `'>'`;
    - an unknown `thickness_comparison` acts as `'>'` (Q:188);
    - unknown keys are ignored;
    - a constraint with neither `classes` nor a value comparison means "value < 0.0" (Q:135 to Q:136);
    - a file with both `constraints` and `metric` runs as a percentile query (Q:418).
- Why: the Ask tab shows the query JSON in an editable box and runs it without an LLM. It also saves and loads the
  JSON in the `save_query` format. integrate-ui validates the dict with its own copy of the schema (pydantic models),
  which is stricter than the library: it rejects unknown keys, a constraint without `classes` or a value comparison,
  and more than 7 percentiles. A copy can drift from the library, and the silent fallbacks give a wrong answer with
  no error.
- Request:
  1. `query_schema()` returns a JSON Schema (draft 2020-12) of both query shapes, with the defaults. Ideally the
     same source also generates the tables in the LLM prompt.
  2. `validate_query(query_dict, f_prior_h5=None)` raises `ValueError` with the path of the bad field. With a PRIOR,
     it also checks that `im`, `depth_*_im` and `classes` exist, that `depth_*_im` names a scalar model, and that a
     scalar model has no thickness fields. `query`, `save_query` and `load_query` call it.
  3. An unknown comparison operator raises an error instead of falling back.
  4. Optional: `save_query(query, path, text=None, interpretation=None)` stores the question and the LLM
     interpretation under keys that `query` ignores, so a saved file can be traced back to its question. The file is
     written as UTF-8 explicitly.
- What integrate-ui does meanwhile: it validates on the server (`QuerySpec` / `QueryMetric`, a 422 response with the
  field path). Its JSON equals the `save_query` output as JSON, but not byte for byte: the browser writes `30` where
  Python writes `30.0`. A test checks the round trip through `ig.load_query` and `ig.query`.

## 23. `prior_describe`: return what it prints

- Now: `prior_describe` (Q:864) prints one line per model and returns `None`. The kind of each model (CONTINUOUS,
  DISCRETE, SCALAR, SCALAR-DISCRETE), its depth range and its class list are computed there (Q:897 to Q:913), again
  in `_build_llm_system_prompt` (Q:937 to Q:968), and again in `title_from_json` (Q:1513 to Q:1529). The first sorts
  the models by number (Q:885 to Q:888); the LLM prompt sorts them as strings (Q:932), so `M10` comes before `M2`.
- Why: the Ask tab has a folded "What can I ask about?" list. It should show exactly the models and classes the LLM
  is told about. Without a return value, integrate-ui has to build the list from `get_prior_model_info` and repeat
  the kind rule.
- Request: `prior_describe(f_prior_h5, verbose=True)` returns a list of dicts (`im`, `name`, `kind`, `depth_min`,
  `depth_max`, `n_layers`, `class_id`, `class_name`, plus `unit` per draft 18) and prints only when `verbose` is
  set. The LLM prompt and `title_from_json` build from that list, sorted by number.
- What integrate-ui does meanwhile: it builds the list from `get_prior_model_info` with the same scalar rule. The
  ledger row of `prior_describe` is `excluded` because the function only prints.
