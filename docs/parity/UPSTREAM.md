# Upstream pin

The authoritative pin of the upstream library `integrate_module` (import name `integrate`). CI reads the three
`KEY=value` lines below, so they must stay on their own lines, unquoted, outside any code fence.

UPSTREAM_SHA=df8eda6f0745375d0f4d4e532fa34d0f1be927c7

UPSTREAM_REMOTE=https://github.com/AUProbGeo/integrate_module.git

UPSTREAM_BRANCH=ui

- Library version at the pin: 1.0.2 (unreleased; PyPI's latest is 1.0.0, see ADR-0002). The commit is on the
  remote branches `ui` and `develop`.
- Pinned on: 2026-11-10 (owner decision; previous pin `4d9c00b`, library 1.0.1, pinned 2026-11-02).
- Baseline: `docs/parity/api_snapshot.json` was scanned at this SHA and records it as `library.git_sha`;
  `tests/tools/test_parity_scan.py` fails if the two disagree.
- Ledger: `docs/parity/PARITY.md`, one row per canonical public symbol.

## Bump notes

### 2026-11-10: `4d9c00b` (1.0.1) to `df8eda6` (1.0.2)

`parity_scan.py diff` reports no API change: the same 148 symbols and 150 exports, the same signatures and
`**kwargs` keys, the same 28 gallery scripts and 4 console scripts. The 12 upstream commits change behaviour only:

- `prior_model_layered`, `prior_model_workbench`, `prior_model_workbench_direct` and `prior_model_smooth` (so also
  `prior_model_blocky` and `prior_model_sharp`) now store `clim` and `cmap` on `/M1` (Resistivity): the values of
  `get_colormap_and_limits('resistivity')`, `clim` `[0.1, 2600]` and `cmap` an RGBA array of shape `(4, 256)`.
  Affects the adapter (`adapter/post_arrays.py` `_model_scale`, `_profile_scale`): for a PRIOR written by 1.0.2 the
  explore views take rule `prior_attrs` (`colour_source` `h5_get_clim_cmap(PRIOR, '/M1')`, `clim_defined` and
  `cmap_defined` true) instead of `library_default`. Same colours (lookup tables identical to 0.0 on 256 samples),
  same limits, same log scale; only the reported source changes. PRIORs written before 1.0.2 behave as before.
  Upstream note 9 is resolved for these generators (map and profile now agree), not for other PRIORs.
- `voronoi_columns_to_grid` picks the wedge winding from the installed VTK (cached probe `_vtk_wedge_top_ccw`), so
  every cell volume is positive. Affects the adapter's `.vtu` export only in cell connectivity order: with the
  locked VTK 9.7.2 the probe returns False and the grid is the same as at 1.0.1.
- `plot_data` with `plType='plot'` (forced for multinomial data and for `D2` to `D5`) now draws the curves against
  the sounding index and the third panel is always the relative noise in percent (it was `d_obs/d_std` with
  `uselog=True`). Affects the DATA figure of the figure route (`adapter/render_worker.py`, `i_plot` window): the
  curves now appear inside the window's x limits (before, a window not starting at 0 showed empty panels).
- `plot_profile_continuous`: for a single-layer model the value panel plots dots against the true x axis (was the
  sounding index). Not called by the UI.
- `integrate_rejection_em_height` draws a flight-height histogram figure when `showInfo > 0` (left open). Not
  called by the UI yet; a future worker must call it with `showInfo=0` or close figures.
- `pyproject.toml` adds the optional extra `ui = ["integrate_ui"]` (a cycle with this project's dependency on
  `integrate_module`; harmless unless the extra is installed). Version 1.0.2.
- New example `examples/integrate_samsoe_height.py` (outside `examples/gallery`, so not in the snapshot) and a changed
  query in the gallery script `85_rawmaterial/integrate_rawmaterial_daugaard.py`.

## How to bump the pin

1. Update `UPSTREAM_SHA` above (and check out that commit in `../integrate_module`).
2. Run `uv run python tools/parity_scan.py diff` and review the added, removed and changed symbols.
3. Run `uv run python tools/parity_scan.py snapshot` to record the new baseline.
4. Run `uv run python tools/parity_scan.py ledger` and update the status of every new or changed row
   (new rows start as `unreviewed`; vanished symbols become `removed-upstream`).
5. Write an ADR in `docs/decisions/` if the change breaks the adapter contract.
6. If the library version at the new SHA differs from the one asserted, update the hard-coded version
   string in the version assertion of `.github/workflows/ci.yml` (job `backend`, the step that asserts the
   installed library version at the pinned commit, including its name) and in `tests/backend/test_adapter.py`
   and `tests/backend/test_health.py`. Otherwise CI and those tests fail after the bump.
