# Upstream pin

The authoritative pin of the upstream library `integrate_module` (import name `integrate`). CI reads the three
`KEY=value` lines below, so they must stay on their own lines, unquoted, outside any code fence.

UPSTREAM_SHA=9df82168ada5fc0df0a89aa4a3f213f7598811ef

UPSTREAM_REMOTE=https://github.com/AUProbGeo/integrate_module.git

UPSTREAM_BRANCH=ui

- Library version at the pin: 1.0.3 (unreleased; PyPI's latest is 1.0.0, see ADR-0002). The commit is on the
  remote branch `ui`.
- Pinned on: 2026-11-28 (owner decision; previous pins `db571a7`, library 1.0.2, pinned 2026-11-11, `df8eda6`,
  library 1.0.2, pinned 2026-11-10, and `4d9c00b`, library 1.0.1, pinned 2026-11-02).
- Baseline: `docs/parity/api_snapshot.json` was scanned at this SHA and records it as `library.git_sha`;
  `tests/tools/test_parity_scan.py` fails if the two disagree.
- Ledger: `docs/parity/PARITY.md`, one row per canonical public symbol.

## Bump notes

### 2026-11-28: `db571a7` (1.0.2) to `9df8216` (1.0.3)

25 upstream commits (`git log db571a7..9df8216`), among them `c07dd42` "feat(query): add optional context to
query_from_text" and `0d28d0b` (version 1.0.3). `parity_scan.py diff` reports only additions; nothing the app calls
changed incompatibly, and the backend suite passes at 1.0.3. 151 symbols (was 148), 153 exports (was 150), the same
28 gallery scripts and 4 console scripts.

- New: `integrate_io.get_prior_timing(f_prior_h5, showInfo=1)`, `integrate_io.save_compute_time(f_h5, keys,
  t_elapsed, call, t_start=None)` (stored prior computation times), `integrate_query.touching_neighbors(neighbors,
  cells, min_shared=1e-06)` (coherent-area growth across survey gaps).
- New optional parameters (defaults keep the old behaviour):
  - `query_from_text(..., context=None)`: extra context for the LLM. The Ask tab does not pass it yet.
  - `integrate_posterior_stats(..., i_use_key='i_use')` and `plot_feature_2d(..., i_use_key='i_use',
    i_realization=None)`: choose the realization index dataset.
  - `extract_feature_at_elevation(..., feature_data=None)`.
  - `cells_to_polygon(cells, mask, seed=None)`.
- Changed without a signature change (kwargs or docstrings): `plot_profile_continuous`, `plot_profile_discrete`
  (upstream adds a 'prob' profile panel).
- Ledger: the three new symbols have rows (rows added as `unreviewed` by `parity_scan.py ledger`; parity-scout classifies them).

### 2026-11-11: `df8eda6` (1.0.2) to `db571a7` (1.0.2)

One upstream commit, `db571a7` "feat(prior): deprecate workbench priors for smooth/blocky/sharp"; the version stays
1.0.2. `parity_scan.py diff` reports no API change: the same 148 symbols and 150 exports, the same signatures and
`**kwargs` keys, the same 28 gallery scripts and 4 console scripts (the scanner records neither deprecations nor
docstrings past the first line). The commit changes behaviour of the generic prior generators only; full list with
code lines and runs in [`modules/prior-generic.md`](modules/prior-generic.md) section 0:

- `prior_model_workbench` and `prior_model_workbench_direct` are deprecated (`DeprecationWarning` on every call,
  left out of the upstream API docs). The UI never offered them; ledger reason now "deprecated upstream".
- `prior_model_layered`: `RHO_dist='lognormal'` (alias `'log-normal'`) works and means median `RHO_mean`, log-std
  `RHO_std / RHO_mean` (inventory blocker B1 resolved); unknown `lay_dist` / `RHO_dist` raise `ValueError`.
- `prior_model_blocky` (smooth L1): the top layer is log-uniform on `[RHO_min, RHO_max]`; `RHO_ref` is no longer
  used. Seeded blocky output differs from `df8eda6`: the golden reference `tests/golden/prior_generic` fails for
  blocky until qa regenerates it (run).
- `prior_model_smooth` L2: `RHO_dist='normal'` (and any other unknown value) raises `ValueError` (was silently the
  log-normal GP). The UI never offered it.
- Workbench default file names fixed; `timing_compute` passes `RHO_min` / `RHO_max`.
- Gallery `90_other/integrate_priors.py` rewritten (presets move to lines 76, 93, 110, 142, 159, 174); new doc page
  `doc/prior.rst`; upstream frontend drops `'normal'` from the L2 list.

Affects the adapter: no (it does not call the generators; the module specs do). Affects the prior specs
(`src/backend/integrate_ui/modules/prior_generic.py`): yes, the field changes listed in the inventory, section 0.2.
No ADR needed (no break of the adapter contract; the spec changes are additions and one removed field).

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
