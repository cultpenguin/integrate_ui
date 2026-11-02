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
