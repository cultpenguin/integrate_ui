# Generic prior: parameter inventory

Status: source of truth for the `prior` module's generic-prior ModuleSpecs (core-dev) and form design (ux-architect),
ROADMAP Phase 4 (owner order 2026-11-10: generic prior first). Written by `parity-scout`, 2026-11-10 at `df8eda6`;
re-verified 2026-11-11 at the new pin `db571a7` (section 0).

Scope: the six generic prior generators of the pinned library and the helpers they call with user options.
geoprior1d (spreadsheet prior) is a separate inventory.

Line numbers: `I:n` is `integrate/integrate.py` at the pin `db571a7`; `I@df8eda6:n` is the same file at the previous
pin, used only for code that `db571a7` removed. Section 8 (upstream notes) keeps the `df8eda6` line numbers it was
drafted with. The two commits differ from line 1511 on.

| Function | Code (I = `integrate/integrate.py`, IO = `integrate/integrate_io.py`, at `db571a7`) |
|----------|-------------------------------------------------------------------|
| `prior_model_layered` | I:1418 to I:1653 |
| `prior_model_workbench_direct` | I:1655 to I:1793 (deprecated) |
| `prior_model_workbench` | I:1796 to I:2028 (deprecated) |
| `prior_model_smooth` | I:2054 to I:2341 |
| `prior_model_blocky` | I:2344 to I:2347 (wrapper of `prior_model_smooth`, `regularization='L1'`) |
| `prior_model_sharp` | I:2350 to I:2353 (wrapper of `prior_model_smooth`, `regularization='MGS'`) |
| helpers | `_report_progress` I:1388, `_resistivity_clim_cmap` I:1403, `_clip_rho` I:2031, `_draw_rho` I:2037, `save_prior_model` IO:174 to IO:370 |

All six are top-level exports (`integrate/__init__.py` lines 44 to 49), so `x-source` takes the short form
`integrate.prior_model_layered(<arg>)` (ADR-0006).

## 0. Changes in db571a7 after df8eda6 (2026-11-11)

Upstream commit `db571a7e7b8d140bb8446d7ea78485e694ae4f81` ("feat(prior): deprecate workbench priors for
smooth/blocky/sharp", 2026-11-11, the only commit after `df8eda6`; library version still 1.0.2) changes the prior
generators. It is the new pin (`docs/parity/UPSTREAM.md`). Everything below holds at `db571a7`; sections 1 to 7
describe `db571a7` and say "df8eda6:" where the old behaviour differed (the 2026-11-10 text is in git history,
`f9a6219`).

How verified: the change was first read and run as uncommitted edits in `../integrate_module`; the commit then
contained exactly those edits (`git diff db571a7 -- integrate/ frontend/ doc/ examples/gallery/90_other/` is empty).
`git diff df8eda6 db571a7` touches `integrate/integrate.py`, `examples/gallery/90_other/integrate_priors.py`,
`frontend/pages/prior.py` and `doc/` (new page `doc/prior.rst`); all were read in full. A probe script ran every
changed branch against the installed library (editable, identical to `db571a7` for `integrate/`; Python 3.13.16,
numpy 2.5.4, same machine as section 5); "(run)" marks what was observed. `tools/parity_scan.py diff` against the
`df8eda6` snapshot reports no API change: same signatures, `kwargs_keys`, exports, gallery scripts and CLI (the
snapshot does not record deprecations, and the new `.. deprecated::` lines are not the docstrings' first lines).

### 0.1 What changed in the library

| # | Function | Change at `db571a7` | Code | Verified |
|---|----------|---------------------|------|----------|
| C1 | `prior_model_layered` | `RHO_dist` draws through the shared `_draw_rho`. `'lognormal'` and its alias `'log-normal'` now give `lognormal(mean=ln RHO_mean, sigma=RHO_std/RHO_mean)`, the same definition as every other generator (df8eda6: `sigma=ln RHO_std`, and `'lognormal'` crashed). Docstring: "'lognormal' (alias 'log-normal'; median RHO_mean, log-std RHO_std/RHO_mean)". | I:1546, I:2037 | (run) aliases give identical `/M1` under one seed; defaults (`RHO_mean=100, RHO_std=80`, sigma 0.8): median 97.6, log-std 0.81, 0 % of values on the bounds (df8eda6: 5.7 % + 18.9 %); `RHO_std=0.5` works (df8eda6: `ValueError: sigma < 0`); `RHO_std=0` gives the constant 100; `RHO_std<0` and `RHO_mean<0`: `ValueError: sigma < 0`; `RHO_mean=0`: `ZeroDivisionError` |
| C2 | `prior_model_layered` | Unknown `RHO_dist` (`'chi2'`, `None`, anything else): `ValueError: RHO_dist=<x> not supported` (df8eda6: `UnboundLocalError`). Unknown `lay_dist`: `ValueError: lay_dist must be 'uniform' or 'chi2', got <x>` (df8eda6: `UnboundLocalError`). No file is written in either case. | I:1515, I:2051 | (run) |
| C3 | `prior_model_layered` | Clipping through the shared `_clip_rho` (same arithmetic as before). | I:1547 | read |
| C4 | `prior_model_workbench` | Deprecated: `.. deprecated::` in the docstring ("Superseded by prior_model_smooth / prior_model_blocky / prior_model_sharp ... and prior_model_layered") and `DeprecationWarning("prior_model_workbench is deprecated; use prior_model_smooth/blocky/sharp or prior_model_layered", stacklevel=2)` on every call. Excluded from the upstream API docs (`doc/modules/integrate.rst` `:exclude-members:`). | I:1877 | (run) |
| C5 | `prior_model_workbench` | `RHO_dist` validated first: not in `uniform, log-uniform, normal, log-normal, lognormal, chi2` gives `ValueError` (df8eda6: a silent log-uniform; `None` too). `lay_dist` validated: `ValueError` as C2. | I:1882, I:1913 | (run) |
| C6 | `prior_model_workbench` | Automatic names fixed: `PRIOR_WB_UNIFORM_<n>_N<N>_<RHO_dist>.h5` and `PRIOR_WB_UNIFORM_<min>-<max>_N<N>_<RHO_dist>.h5` (df8eda6: without `.h5`, the second with the typo `PROPR`). | I:1908, I:1911 | (run) `PRIOR_WB_UNIFORM_3-6_N50_log-uniform.h5`, `PRIOR_WB_UNIFORM_4_N50_log-uniform.h5` |
| C7 | `prior_model_workbench_direct` | Deprecated: docstring "Use prior_model_smooth(corr_length=0, RHO_dist='log-uniform'), which gives the same i.i.d.-per-layer prior on a regular grid and also stores /M2 and /M3", and `DeprecationWarning` with that text on every call. Excluded from the upstream API docs. | I:1727 | (run) |
| C8 | `prior_model_workbench_direct` | Uniform, log-uniform, normal and log-normal draws go through `_draw_rho`, so `'lognormal'` is now accepted (df8eda6: `ValueError`); chi2 is still inline. Automatic name `PRIOR_WB_DIRECT_<nlayers>_N<N>_<RHO_dist>` + `_R<min>_<max>.h5` / `_R<mean>_<std>.h5` / `_deg<chi2_deg>.h5` (df8eda6: `_R1_300.h5`). `compression` is still ignored (U8). | I:1743 to I:1756 | (run) `PRIOR_WB_DIRECT_4_N20_log-uniform_R1_300.h5`, `..._lognormal_R180_80.h5`, `..._chi2_deg100.h5`; `lzf` gave gzip 1 |
| C9 | `prior_model_smooth` L2 | `RHO_dist` other than `'lognormal'`, `'log-normal'`, `'log-uniform'`, `'uniform'` (or `None` = `'lognormal'`): `ValueError: RHO_dist='normal' not supported for regularization='L2' (use 'lognormal', 'log-uniform' or 'uniform')`. df8eda6: `'normal'` and `'chi2'` were silently the log-space GP. Docstrings: L2 accepts "'log-uniform' / 'uniform' ... or 'lognormal'"; `RHO_ref` is "the process mean (in log space) for the L2 prior with RHO_dist='lognormal'". | I:2210 to I:2214 | (run) `'log-normal'`, `'lognormal'`, `None` identical under one seed; with the copula `RHO_ref` and `sigma_logrho` change nothing (`allclose`) |
| C10 | `prior_model_smooth` L1 (`prior_model_blocky`) | The top layer is drawn log-uniform on `[RHO_min, RHO_max]` (`_draw_rho('log-uniform', N, ...)`), deeper layers are the Laplace random walk from there. `RHO_ref` is no longer used (df8eda6: the fixed top-layer value). Docstring and `doc/prior.rst`: "RHO_dist and RHO_ref are not used". | I:2217 to I:2225 | (run) `RHO_ref=100` and `RHO_ref=5` identical; top layer 1.002 to 299.8, log-quantiles even on `[0, ln 300]`; `RHO_min=0` or `<0`: `OverflowError: Range exceeds valid bounds`; with defaults 9.7 % of all `/M1` values at 1 and 11.0 % at 300 (the walk is clipped) |
| C11 | `_draw_rho`, `_clip_rho` | Now shared by layered, workbench_direct (not chi2), smooth L1 (top layer) and MGS. `_draw_rho` unchanged (its docstring still says "for the piecewise-constant (Sharp/MGS) prior"). | I:2031, I:2037 | read |
| C12 | `timing_compute` | The dead workbench branch now passes `RHO_min` / `RHO_max` (df8eda6: the swallowed lowercase `rho_min` / `rho_max`). | I:3535 | read |

Unchanged and re-checked (run): seeding with `np.random.seed` before the call still makes all six reproducible;
`prior_model_sharp` still rejects `'chi2'`; workbench `z1 > 0` still leaves 0 in `/M1` (U5, 19.8 % of values for
`z1=20`); the `/M2` layouts (U10) are unchanged; the MainProcess guards are at I:1487, I:1717, I:1866, I:2158.
Same order of cost as section 5 (run, one process: layered `'lognormal'` 0.79 s and layered default 0.76 s, blocky
0.74 s at N = 100,000; the extra top-layer draw of blocky is negligible).

Outside `integrate/`:

- `examples/gallery/90_other/integrate_priors.py`: the workbench and workbench_direct examples are gone; the six
  calls are now at lines 76, 93, 110 (layered), 142 (smooth), 159 (blocky), 174 (sharp). Line 110 passes `RHO_mean=100`
  (the typo `RHO_MEAN` is fixed; same value as the default); line 159 no longer passes `RHO_ref`. Section 7.
- `frontend/pages/prior.py`: the L2 `RHO_dist` list drops `'normal'`. It still offers `'lognormal'` for layered (works
  now), defaults layered `RHO_max` to 100, shows `nlayers` / `p` on sharp and `RHO_ref` on blocky (now unused) (U23).
- `doc/`: new page `doc/prior.rst` describing layered, smooth, blocky, sharp; workflow and getting started point to
  it; `MULTIPROCESSING.md` lists smooth instead of the workbench pair. `doc/prior.rst` documents the clipping (U4) and
  the `save_sparse=False` index shift (U9), but claims one `/M2` layout for all four ("The interface depths ... come
  first"), which the smooth family does not write (U10).
- Not in the commit (left uncommitted in `../integrate_module`, ignored here): an edit of `N` in
  `examples/gallery/85_rawmaterial/integrate_rawmaterial_daugaard.py` and untracked data and example files.

### 0.2 What the UI specs must change (core-dev; ux-architect for `docs/design/prior-generic.md`)

The pin is now `db571a7`, so these changes can land. Against `df8eda6`, layered `'lognormal'` crashes
(`UnboundLocalError`) and blocky still uses `RHO_ref` as the top layer: they need an environment with `db571a7`
(`uv sync` after `../integrate_module` is at `db571a7`; CI checks out the pin).

Spec module `src/backend/integrate_ui/modules/prior_generic.py`:

| Spec | Field | Change |
|------|-------|--------|
| `prior_model_layered` | `RHO_dist` | Enum `["log-uniform", "uniform", "normal"]` becomes `["log-uniform", "uniform", "normal", "lognormal"]` (B1 resolved; offer the docstring spelling only, `'log-normal'` is its alias). Help: the docstring line "Distribution of resistivity within each layer. Options are 'log-uniform', 'uniform', 'normal', and 'lognormal' (alias 'log-normal'; median RHO_mean, log-std RHO_std/RHO_mean)." |
| `prior_model_layered` | `RHO_mean` | `x-visible-if` `RHO_dist in [normal]` becomes `in [normal, lognormal]`. Help: "Mean resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." (the docstring) plus "For 'lognormal' it is the median." Range `> 0` unchanged (now required: 0 gives `ZeroDivisionError`, `< 0` a `ValueError`). |
| `prior_model_layered` | `RHO_std` | `x-visible-if` becomes `RHO_dist in [normal, lognormal]`. Help: "Standard deviation of resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." plus "For 'lognormal' the log-standard deviation is RHO_std / RHO_mean." Range `>= 0` and unit Ω·m unchanged: no conditional range any more. |
| `prior_model_layered` | `lay_dist` | No change (the library now raises `ValueError` itself for other values). |
| `prior_model_layered` | presets | `priors-uniform-log-uniform` source `integrate_priors.py:75` becomes `:76`; `priors-chi2-uniform` `:92` becomes `:93`; `priors-uniform-normal` `:109` becomes `:110` and may add `"RHO_mean": 100` (the gallery now passes it; same as the default). Values otherwise unchanged. |
| `prior_model_smooth` | `RHO_ref` | Help becomes the new docstring line "Reference resistivity used as the process mean (in log space) for the L2 prior with RHO_dist='lognormal'." `x-visible-if` (`RHO_dist in [lognormal]`) unchanged. |
| `prior_model_smooth` | `RHO_dist` | No change (`'normal'` was already left out; the library now rejects it). |
| `prior_model_smooth` | preset | `priors-smooth` source `:262` becomes `:142`; values unchanged. |
| `prior_model_blocky` | `RHO_ref` | Remove the field (L1 no longer reads it, C10; keeping it would offer an option the library ignores). |
| `prior_model_blocky` | `RHO_min`, `RHO_max` | Help gains "The top layer is drawn log-uniform on [RHO_min, RHO_max]." (docstring, C10). Range `> 0` unchanged and now required (`RHO_min <= 0`: `OverflowError`). |
| `prior_model_blocky` | preset | `priors-blocky` source `:279` becomes `:159`, and drop `"RHO_ref": 100.0` (the gallery no longer passes it; with `extra="forbid"` the preset would fail once the field is gone). |
| `prior_model_sharp` | `RHO_dist` | Recommended: enum value `"log-normal"` becomes `"lognormal"` (both accepted by `_draw_rho`; one vocabulary with layered, the docstrings, `doc/prior.rst` and the upstream frontend), with the `RHO_mean` / `RHO_std` `x-visible-if` lists to match. Optional: saved parameters with `'log-normal'` would then fail the enum. |
| `prior_model_sharp` | preset | `priors-sharp` source `:295` becomes `:174`; values unchanged. |
| (module docstring) | | Pin `db571a7` instead of `df8eda6`; drop "Left out: `RHO_dist='log-normal'` for layered (inventory B1 ...)" and "log-normal examples are not offered" (no such example remains); workbench / workbench_direct are left out because they are deprecated upstream (C4, C7). |

Tests that follow (owners as in AGENT.md section 4): `tests/backend/test_module_specs.py` asserts the layered enum
"B1: no log-normal" (line 89) and the sharp enum (line 91); `tests/backend/module_rule_vectors.json` and the web test
data (`src/web/src/modules/testdata/moduleSpecs.json`) follow the generated contract. The golden reference
`tests/golden/prior_generic/prior_reference.json` (qa) fails for blocky with `db571a7` (run: 2 failed, 42 passed in
`tests/golden/prior_generic`, `tests/backend/test_module_specs.py`, `tests/backend/test_module_jobs.py`; `M1.head`
first value 100.0 became 2.459): regenerate it, after review. The design contract `docs/design/prior-generic.md`
(ux-architect) repeats B1 (its §2 table, "Left out of the layered form", the enum spellings and the blocky
`RHO_ref`).

### 0.3 Status of the earlier findings

Blockers (section 1): B1 resolved (C1). B2 holds for smooth (one spec per entry point); its workbench half is moot
(deprecated). B3 to B6 unchanged. Upstream notes (section 8): U1, U2, U6 resolved; U3, U4, U9, U19, U21, U23 partly;
U7, U8, U10 to U18, U20, U22 open; new U24 to U26.

## How this was verified

- Pin: `integrate_module` `db571a7e7b8d140bb8446d7ea78485e694ae4f81`, library 1.0.2 (`docs/parity/UPSTREAM.md`). The
  first version of this file (2026-11-10) was verified at `df8eda6`; section 0 lists what `db571a7` changed and how
  that was verified. Gallery calls of section 7 are read from `db571a7`.
- Code: every default, branch, `kwargs.get` / `kwargs[...]` / `'key' in kwargs` read and every callee was read in
  the function bodies listed above. The snapshot (`docs/parity/api_snapshot.json`) agrees on signatures and
  `kwargs_keys`, except for the two wrappers: it records `kwargs_keys: []` for `prior_model_blocky` and
  `prior_model_sharp`, because the scanner does not follow `**kwargs` into `prior_model_smooth` and does not read
  `kwargs.setdefault`.
- Behaviour: a probe script ran every function, every distribution branch and about 40 edge cases (bad choice
  strings, reversed bounds, zero or negative values, missing output folder, seeding, compression) against the
  installed library, in a scratch folder outside both repositories. Python 3.13.16, numpy 2.5.4, h5py 3.16.0, one
  16-core Linux machine. Statements marked "(run)" below were observed in that run; the rest were read from code.
- Gallery calls were extracted with an AST walk over all `.py` files of the commit (`examples/`, `frontend/`,
  `integrate/`), so calls that span several lines are complete.

## 1. Blockers and decisions needed before a form can be built

Values that the code makes impossible to determine, or that the ADR-0006 vocabulary cannot express. Everything
else in this file is determined.

| ID | What | Affects | Why it blocks | Proposed resolution (needs an owner) |
|----|------|---------|---------------|--------------------------------------|
| B1 | **Resolved at `db571a7` (C1).** A range that depends on another field's value | `prior_model_layered(RHO_std)` with `RHO_dist='log-normal'` | At `df8eda6` the code used `sigma=np.log(RHO_std)` (I@df8eda6:1544): `RHO_std < 1` raises `ValueError: sigma < 0` (run), `RHO_std = 1` gives a constant `RHO_mean`. At `db571a7` layered uses `sigma = RHO_std / RHO_mean` like the others (I:1546, `_draw_rho`), so `RHO_std >= 0` holds for normal and log-normal alike (run). | Was (a), leave `'log-normal'` out of the layered form. Now: offer `'lognormal'` (section 0.2). |
| B2 | Visibility that depends on two fields | `prior_model_workbench`: `NLAY_min` / `NLAY_max` apply only when `lay_dist='uniform'` AND `nlayers <= 0`; one form for `prior_model_smooth` with all three `regularization` values: `RHO_mean`/`RHO_std` apply only when `regularization='MGS'` AND `RHO_dist` is normal or log-normal | `x-visible-if` takes one `{field, in}` (ADR-0006). | Avoid it: one spec per library entry point (`smooth` = L2, `blocky`, `sharp`, each with `regularization` fixed), and do not expose `nlayers` in the workbench form (it is the same as `NLAY_min = NLAY_max`, I:1884). Then every condition below is a single `{field, in}`. The workbench half is moot: workbench is deprecated (C4) and not offered. |
| B3 | Rules on hidden fields | `NLAY_min <= NLAY_max` only matters when `lay_dist='uniform'`; `RHO_min > 0` only for log-uniform draws | ADR-0006 `x-rules` are unconditional. `docs/design/module-form.md` §2 says a hidden field is not sent (so the library default applies), and §3 says rules are checked when either field changes; neither says whether a rule with a hidden field is checked. | ADR-0006 amendment: a rule is skipped while either field is hidden by `x-visible-if` (consistent with "not sent"). |
| B4 | Writing the PRIOR into the project | all six | ADR-0010 allows exactly one write path (`decisions/`); jobs write only to their private temp folder. A generated PRIOR must land in the project folder. | ADR (amend ADR-0010): the job writes `f_prior_h5` as an absolute path in its temp folder, then the server moves it into the project with the same reserve-and-`os.replace` rules (never overwrite). |
| B5 | Upper bounds | `N`, `NLAY_max`, `NLAY_deg`, `chi2_deg`, `nlayers`, `z_max / dz`, `n_jumps_mean` | The code has no upper bounds; the real limits are time, memory and file size (section 5). | No `maximum` in the schema except `N`; the cost estimate (rule 9) warns, the job checks a memory cap. `docs/design/prior-generic.md` §5 proposes `N <= 2,000,000` as "the size of the largest library example"; the largest in the gallery is **4,000,000** (gallery `45_forward/integrate_forward_effect_on_posterior.py:26`, layered), then 2,000,000 (`10_getting_started/integrate_getting_started.py:148`, `40_noise/integrate_gaussian_noise.py:103`). Owner/ux-architect: cap at 4,000,000 to match the examples, or keep 2,000,000 and say so. |
| B6 | A seed | all six | The library has no `seed` / `rng` argument; every draw uses numpy's legacy global state. Reproducible output needs `np.random.seed(s)` in the worker before the call (verified: identical `/M1` for all six (run)). | Decide whether the UI offers a "seed" field that the worker applies (orchestration, no new science) and records in provenance; upstream ask U13. |

Not blockers, but the spec must handle them: unknown keyword arguments are swallowed silently by all six (the spec
builder must never pass a key that is not in the spec); always pass `f_prior_h5` (the automatic names omit `z_max`,
`dz` and the bounds, 2.3). At `df8eda6` the documented choice `'lognormal'` crashed `prior_model_layered` and
`prior_model_workbench_direct` and the default names of the workbench pair were broken; `db571a7` fixes both (C1, C6,
C8).

## 2. Conventions shared by all six generators

### 2.1 Options reachable only through `**kwargs`

Read with `kwargs.get` or `in kwargs` in the bodies (layered I:1492 to I:1494, I:1595 to I:1598; direct I:1722 to
I:1724; workbench I:1872 to I:1874; smooth I:2163 to I:2165, I:2288 to I:2291).

| Key | Default | Type | Valid (code) | Read by | Effect |
|-----|---------|------|--------------|---------|--------|
| `f_prior_h5` | `''` | str (path) | any path whose folder exists, else h5py `FileNotFoundError` (run) | all | Output file. `''` (any length < 1) gives an automatic name (table 2.3), relative to the process's working directory. An existing file at this path is deleted first (2.4). |
| `showInfo` | `0` | int | any int | all | Verbosity. `> 0` prints, `> 1` prints more; layered shows a tqdm bar when `> 0`; workbench shows a tqdm bar on stderr unless `showInfo < 0` (I:1939). Passed on to `save_prior_model` (`> 1` prints, `> 2` dumps its kwargs). |
| `progress_callback` | `None` | callable `(current, total, info)` | callable or None; exceptions inside it are swallowed (I:1397 to I:1400) | all | `info = {'phase': 'generating' \| 'saving' \| 'completed', 'status': str}`. layered, workbench and the MGS loop report about 100 times with `total = N`; direct, smooth L2 and L1 report only `0/100`, `80/100`, `100/100`. MGS mixes both scales (`0/100`, then `i/N`, then `80/100`, `100/100`). |
| `compression` | not passed (save_prior_model default `'gzip'`) | str or None | `'gzip'`, `'lzf'`, `None`, `False` (= None) (IO:260); other strings fail in h5py | layered, smooth (so blocky, sharp) | HDF5 filter of every `/M*` dataset (run: gzip 9, lzf and None all observed). Silently ignored by workbench and direct (run: `compression='lzf'` gave gzip 1). |
| `compression_opts` | not passed (save_prior_model default `1`) | int | `1` to `9` for gzip; ignored for lzf (IO:264) | layered, smooth (so blocky, sharp) | gzip level. |

For `prior_model_blocky` and `prior_model_sharp` the signature is `(**kwargs)`, so every option of
`prior_model_smooth` (section 4.4) is kwargs-only for them.

Any other key is accepted and ignored by all six (run: `RHO_MEAN=3` for layered and `foo=3` for blocky gave no
error). At `df8eda6` the gallery had such typos (U19; fixed in `db571a7`).

Deprecation (C4, C7): `prior_model_workbench` and `prior_model_workbench_direct` emit a
`DeprecationWarning` on every call (`stacklevel=2`, so it is attributed to the caller). A worker that runs them under
`-W error` fails; the UI does not call them.

### 2.2 Worker contract (what the job must do around the call)

- Run in a fresh interpreter (`subprocess.Popen`, as `jobs/registry.py` does today). All six start with
  `if multiprocessing.current_process().name != 'MainProcess': return None` (I:1487, I:1717, I:1866, I:2158): in a
  `multiprocessing.Process` child they write nothing and return `None` without an error. (Upstream's own frontend
  renames its child process to `"MainProcess"` to get past this.)
- Pass `f_prior_h5` always, as an absolute path in the job's temp folder (B4). Never rely on the automatic name.
- Pass `showInfo=-1` (silences the workbench tqdm bar on stderr; the others treat it like 0) and a
  `progress_callback`. Neither is a form field.
- Optional seed: `np.random.seed(seed)` in the worker before the call (B6).
- Never pass a key that is not in the spec (2.1, last paragraph).
- Cancel: there is no cancel hook; the job kills the process. A killed run can leave a partial file. With the temp
  folder of B4 nothing in the project is touched.

### 2.3 Automatic output names (`f_prior_h5=''`)

| Function | Branch | Name (Python format) | Code | Problems |
|----------|--------|----------------------|------|----------|
| layered | `lay_dist='uniform'` | `'PRIOR_UNIFORM_NL_%d-%d_%s_N%d.h5' % (NLAY_min, NLAY_max, RHO_dist, N)` (after the NLAY corrections, 4.1) | I:1506 | omits `z_max`, `dz`, RHO bounds |
| layered | `lay_dist='chi2'` | `'PRIOR_CHI2_NF_%d_%s_N%d.h5' % (NLAY_deg, RHO_dist, N)` | I:1512 | same |
| workbench_direct | uniform, log-uniform | `'PRIOR_WB_DIRECT_%d_N%d_%s' % (nlayers, N, RHO_dist)` + `'_R%g_%g.h5' % (RHO_min, RHO_max)` (run: `PRIOR_WB_DIRECT_4_N20_log-uniform_R1_300.h5`) | I:1743, I:1746 | df8eda6: `'_R%g_%g.h5'` alone (`_R1_300.h5`, I@df8eda6:1747): leading `_`, no `N`, no layer count; fixed (C8) |
| workbench_direct | normal, log-normal, lognormal | same base + `'_R%g_%g.h5' % (RHO_mean, RHO_std)` | I:1749 | as above |
| workbench_direct | chi2 | same base + `'_deg%d.h5' % chi2_deg` | I:1752 | as above |
| workbench | `lay_dist='chi2'` | `'PRIOR_WB_CHI2_NF_%d_%s_N%d.h5' % (NLAY_deg, RHO_dist, N)` | I:1901 | |
| workbench | uniform, `NLAY_min == NLAY_max` | `'PRIOR_WB_UNIFORM_%d_N%d_%s.h5' % (n, N, RHO_dist)` | I:1908 | df8eda6: no `.h5` suffix (I@df8eda6:1903); fixed (C6, run) |
| workbench | uniform, range | `'PRIOR_WB_UNIFORM_%d-%d_N%d_%s.h5' % (NLAY_min, NLAY_max, N, RHO_dist)` | I:1911 | df8eda6: typo `PROPR`, no `.h5` (I@df8eda6:1906); fixed (C6, run) |
| smooth L2 | | `'PRIOR_SMOOTH_L%g_S%g_N%d.h5' % (corr_length or 0, sigma_logrho, N)` | I:2216 | omits `RHO_dist`: the copula and the log-space prior get the same name |
| smooth L1 (blocky) | | `'PRIOR_BLOCKY_B%g_N%d.h5' % (blocky_scale, N)` | I:2225 | |
| smooth MGS (sharp) | | `'PRIOR_SHARP_K%g_%s_N%d.h5' % (n_jumps_mean, RHO_dist or 'log-uniform', N)` | I:2278 | |

Two runs with different `z_max`, `dz` or RHO bounds get the same automatic name, and the second deletes the first
(2.4).

### 2.4 What is written

All writes go through `save_prior_model` (IO:174). The first call (`/M1`) passes `delete_if_exist=True`
(I:1614, I:1785, I:1995, I:2306): an existing file at `f_prior_h5` is deleted with `os.remove`, whatever it holds
(run: a sharp prior file was replaced by a layered one without warning). Every call passes `force_replace=True`.
No root attributes are written: the file records neither the generator nor its parameters nor the library version
(run). Floating arrays are stored as float32 (IO:307).

Datasets (N = realizations, nz = `ceil(z_max / dz) + 1`, z = `linspace(0, z_max, nz)`):

| Dataset | layered | workbench | workbench_direct | smooth / blocky / sharp |
|---------|---------|-----------|------------------|-------------------------|
| `/M1` Resistivity | `(N, nz)` | `(N, nz)` | `(N, nlayers)` | `(N, nz)` |
| `/M2` sparse depth-resistivity | `(N, 2*NLAY_max - 1)` when `save_sparse=True` | `(N, 2*NLAY_max - 1)` | not written | `(N, 2*nlayers - 1)` (L2, L1); `(N, 2*Lmax - 1)` with `Lmax = max(K) + 1` (MGS) |
| Number of layers | `/M3` `(N, 1)`; **`/M2` when `save_sparse=False`** (run) | `/M3` `(N, 1)` | not written | `/M3` `(N, 1)` |

Attributes (run; `cmap` and `clim` new in 1.0.2, upstream commit `1f014e3`):

| Dataset | `name` | `label` | `unit` | `is_discrete` | `x` | `clim` | `cmap` |
|---------|--------|---------|--------|---------------|-----|--------|--------|
| `/M1` | `'Resistivity'` | `'Resistivity'` | `'ohmm'` | `0` | float64 layer-top depths in m: the regular `z` (direct: the geometric nodes, e.g. `[10, 15.625, 32.5, 60.625, 100]` for `z1=10, nlayers=5` (run)) | `[0.1, 2600]` | float64 RGBA `(4, 256)` of `get_colormap_and_limits('resistivity')` (`_resistivity_clim_cmap`, I:1403) |
| sparse | `'sparse - depth-resistivity'` | none | none | `0` | column index `0 .. width-1` (not a depth) | none | none |
| Number of layers | `'Number of layers'` | none | none | `0` (stored as float32 although it is a count) | `[0]` | none | none |

The generators also pass `z=z` to `save_prior_model`, which drops it: no `z` attribute is written (IO:346 to
IO:365 write only `x`, `name`, `label`, `unit`, `method`, `is_discrete`, `class_id`, `class_name`, `clim`, `cmap`).
Library readers fall back to `x` (e.g. I:2417, `gaaem_forward.py:547`), so this is harmless (U12).
`x` is the top depth of each `/M1` cell; the last cell (`x = z_max`) is the half-space. The GA-AEM forward reads
only the thicknesses `np.diff(x)` (`gaaem_forward.py:547` to `:551`).

The `/M2` encodings differ between generators, and no attribute says which one is used (U10). Run, row 0:

| Generator | Layout of one row | Example (run) |
|-----------|-------------------|---------------|
| layered | row-packed: `n-1` sorted interface depths, then `n` resistivities, then NaN | `[3.5, 7.7, 80.5, 153.1, 0.86, 10.1, 4.1, nan, ...]` for 4 layers |
| workbench, smooth L2/L1 | row-packed: `n-1` layer TOP depths (the first is `z1`, the top of the last layer, `z_max`, is left out), then `n` resistivities | `[0, 11.1, 44.4, 164.5, 1.62, 1.25, 2.63, nan, ...]` for 4 layers |
| sharp (MGS) | column-aligned: columns `0 .. Lmax-2` hold the `k` interface depths (rest NaN), columns `Lmax-1 ..` hold the `k+1` resistivities (rest NaN) | `[6.7, 75.3, nan, nan, nan, nan, 8.3, 36.3, 3.3, nan, ...]` |

### 2.5 Return value, determinism, errors

- Returns `f_prior_h5` exactly as used (relative if the automatic name was used), or `None` in a non-main process.
  The worker should read the arrays from the file, not from the return value.
- Seedable only through numpy's global legacy state: all draws use `np.random.*` (`randint`, `random`, `uniform`,
  `normal`, `lognormal`, `chisquare`, `randn`, `laplace`, `poisson`). `np.random.seed(42)` before the call gave
  identical `/M1` for all six (run). No other source of randomness (the copula's `scipy.stats.norm.cdf` is
  deterministic).
- Choices are validated at `db571a7`: every unknown `lay_dist` or `RHO_dist` raises a `ValueError` before
  anything is written (C2, C5, C9; at `df8eda6` they crashed with `UnboundLocalError` or were silently replaced). Only
  blocky still ignores `RHO_dist` silently (documented). Numbers are still not validated: bad numbers fail inside
  numpy or produce a degenerate prior without an error (section 3, section 6). The form must validate.

## 3. `RHO_dist`: accepted values and their meaning, per function

At `db571a7` (section 0). "(df8eda6: ...)" gives the behaviour at the previous pin where it differs.

| Value | layered (`_draw_rho`) | workbench (deprecated) | workbench_direct (deprecated) | smooth L2 | blocky (L1) | sharp (MGS, `_draw_rho`) |
|-------|---------|-----------|------------------|-----------|-------------|--------------------------|
| `None` | `ValueError` (df8eda6: crash) | `ValueError` (df8eda6: silent log-uniform) | `ValueError` | **default**: log-space GP | ignored | **default**: log-uniform |
| `'log-uniform'` | **default** | **default** | **default** | Gaussian copula, log-uniform marginal | ignored | log-uniform |
| `'uniform'` | yes | yes | yes | Gaussian copula, uniform marginal | ignored | yes |
| `'normal'` | yes | yes | yes | `ValueError` (df8eda6: same as `'lognormal'`, the log-space GP) | ignored | yes |
| `'lognormal'` (the docstrings' spelling) | yes, `sigma = RHO_std/RHO_mean` (df8eda6: **crash** `UnboundLocalError`) | yes | yes (df8eda6: **`ValueError`**) | log-space GP | ignored | yes |
| `'log-normal'` (alias) | same as `'lognormal'` (run) (df8eda6: `sigma = ln(RHO_std)`) | same as `'lognormal'` | same as `'lognormal'` (run) | same as `'lognormal'` (run) | ignored | same as `'lognormal'` |
| `'chi2'` | `ValueError` (df8eda6: crash) | yes, `chisquare(chi2_deg)` used as Ω·m | yes | `ValueError` (df8eda6: log-space GP) | ignored | `ValueError` (run) |
| anything else | `ValueError` (run) (df8eda6: crash) | `ValueError` (run) (df8eda6: silent log-uniform) | `ValueError` (run) | `ValueError` (run) (df8eda6: log-space GP) | ignored | `ValueError` (run) |

Parameters that each draw uses (code):

| Draw | Formula | Uses |
|------|---------|------|
| log-uniform | `exp(uniform(ln RHO_min, ln RHO_max))` | `RHO_min`, `RHO_max`; `RHO_min <= 0` raises `OverflowError: Range exceeds valid bounds` (run). Since `db571a7` also the top layer of blocky (C10) |
| uniform | `uniform(RHO_min, RHO_max)` | `RHO_min`, `RHO_max` |
| normal | `normal(RHO_mean, RHO_std)` | `RHO_mean`, `RHO_std` (`>= 0`) |
| log-normal (all, `db571a7`) | `lognormal(mean=ln RHO_mean, sigma=RHO_std/RHO_mean)` (`_draw_rho` I:2050, workbench I:1955) | `RHO_mean` (the median, not the mean; `> 0`: 0 gives `ZeroDivisionError`, `< 0` `ValueError: sigma < 0` (run)), `RHO_std >= 0` (0 gives the constant `RHO_mean` (run)) |
| log-normal, layered at `df8eda6` | `lognormal(mean=ln RHO_mean, sigma=ln RHO_std)` (I@df8eda6:1544) | `RHO_std` as a geometric factor, `>= 1` (B1, resolved in `db571a7`) |
| chi2 (workbench, direct) | `chisquare(df=chi2_deg)` | `chi2_deg > 0`; the value IS the resistivity in Ω·m (mean `chi2_deg`) |

After every draw, in all six: `rho = max(rho, RHO_threshold)`, then `clip(rho, max(RHO_min, RHO_threshold),
RHO_max)` (`_clip_rho` I:2031 for layered and the smooth family; inlined in direct and workbench).
So `RHO_min` and `RHO_max` are ALWAYS hard clip bounds, also for normal, log-normal and chi2, where the docstrings
present them as uniform-only (`doc/prior.rst` now says so). Clipping piles probability mass on
the bounds instead of truncating: at `df8eda6`, layered with `RHO_dist='log-normal'` and its defaults (`RHO_std=80`, so
sigma 4.38) put 5.7 % of all values at exactly 0.1 and 18.9 % at exactly 5000 (run, N = 2000); at `db571a7`
the same defaults give sigma 0.8 and 0 % on the bounds (run, N = 2000), and blocky with its defaults puts 9.7 % at 1
and 11.0 % at 300 (run, N = 5000). With `RHO_min > RHO_max`, numpy's clip makes every value `RHO_max` (run).

## 4. Per-function inventory

Column "kw" = reachable only through `**kwargs`. "When" = the condition under which the parameter has an effect
(the `x-visible-if` candidate). Help text is the docstring line, quoted; "(U n)" marks a docstring that the code
contradicts. Units: depths in m, resistivity in Ω·m (stored unit string `'ohmm'`).

### 4.1 `prior_model_layered`

Signature: `prior_model_layered(lay_dist='uniform', dz=1, z_max=90, NLAY_min=3, NLAY_max=6, NLAY_deg=6,
RHO_dist='log-uniform', RHO_min=0.1, RHO_max=5000, RHO_mean=100, RHO_std=80, N=100000, save_sparse=True,
RHO_threshold=0.001, **kwargs)`. Docstring first line: "Generate a prior model with layered structure."

Model: per realization a layer count (uniform integer or ceil of a chi-square draw), `n-1` interface depths drawn
uniformly in `[0, z_max)` (no minimum thickness, I:1537), one resistivity per layer; rasterised onto the regular
grid (each interface snaps to the first grid node at or below it, I:1539).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` (0 writes empty datasets (run); a float fails in `randint`) | count | | always | "Number of prior models to generate." |
| `lay_dist` | `'uniform'` | str | `'uniform'`, `'chi2'`; anything else: `ValueError` (I:1515, run; df8eda6: `UnboundLocalError` on `NLAY`) | | | always | "Distribution of the number of layers. Options are 'chi2' and 'uniform'." |
| `dz` | 1 | float | `> 0` (0: `ZeroDivisionError` (run)) | m | | always | "Depth discretization step." Real spacing is `z_max / (nz - 1)`, at most `dz` (run: `dz=4, z_max=90` gives 24 nodes, 3.91 m) |
| `z_max` | 90 | float | `> 0` | m | | always | "Maximum depth in m." Top of the half-space cell |
| `NLAY_min` | 3 | int | `>= 1` (values `< 1` become 1, I:1499) | count | | `lay_dist='uniform'` | "Minimum number of layers." |
| `NLAY_max` | 6 | int | `>= NLAY_min` (smaller becomes `NLAY_min`, I:1496) | count | | `lay_dist='uniform'` | "Maximum number of layers." For chi2 it is overwritten by `max(NLAY)` (I:1513) |
| `NLAY_deg` | 6 | float | `> 0` (`ValueError: df <= 0` (run)); the file name formats it with `%d` | | | `lay_dist='chi2'` | "Degrees of freedom for chi-square distribution. Only applicable if lay_dist is 'chi2'." Layer count = `ceil(chisquare(NLAY_deg))`, mean about `NLAY_deg + 0.5`, unbounded (run: `NLAY_deg=3`, N=50 gave 1 to 11) |
| `RHO_dist` | `'log-uniform'` | str | `'log-uniform'`, `'uniform'`, `'normal'`, `'lognormal'` (alias `'log-normal'`); else `ValueError` (section 3; df8eda6: only `'log-normal'`, B1) | | | always | "Distribution of resistivity within each layer. Options are 'log-uniform', 'uniform', 'normal', and 'lognormal' (alias 'log-normal'; median RHO_mean, log-std RHO_std/RHO_mean)." (db571a7 docstring; df8eda6: without the parenthesis, U1) |
| `RHO_min` | 0.1 | float | `> 0` for log-uniform; `< RHO_max` | Ω·m | | always (clip bound) | "Minimum resistivity value." (U4: also a clip bound) |
| `RHO_max` | 5000 | float | `> RHO_min` | Ω·m | | always (clip bound) | "Maximum resistivity value." |
| `RHO_mean` | 100 | float | `> 0` for lognormal (0: `ZeroDivisionError`, `< 0`: `ValueError` (run)) | Ω·m | | `RHO_dist` in normal, lognormal | "Mean resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." (the median for lognormal, as the `RHO_dist` line says; U3) |
| `RHO_std` | 80 | float | `>= 0` for both (df8eda6: log-normal `>= 1`, B1) | Ω·m | | `RHO_dist` in normal, lognormal | "Standard deviation of resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." For lognormal the log-standard deviation is `RHO_std / RHO_mean` |
| `save_sparse` | True | bool | | | | always | "Whether to save the sparse representation (M2: depth-resistivity pairs) to the HDF5 file." (U9: False moves "Number of layers" to `/M2`) |
| `RHO_threshold` | 0.001 | float | `> 0` sensible; effective lower bound is `max(RHO_min, RHO_threshold)` | Ω·m | | always | "Minimum physical resistivity threshold in Ohm·m. ... clamped to this value." |
| `f_prior_h5` | `''` | str | 2.1 | path | kw | always | "Path to the prior model file in HDF5 format. Default is ''." |
| `showInfo` | 0 | int | 2.1 | | kw | always | "Level of verbosity for output." |
| `progress_callback` | None | callable | 2.1 | | kw | always | not documented |
| `compression` | (`'gzip'`) | str/None | 2.1 | | kw | always | not documented (forwarded to `save_prior_model`) |
| `compression_opts` | (1) | int | 2.1 | | kw | `compression='gzip'` | not documented |

Cross-field: `NLAY_min <= NLAY_max` (`le`; the code silently raises `NLAY_max` instead); `RHO_min < RHO_max` (`lt`);
`RHO_min > 0` when log-uniform (B3); `RHO_mean > 0` when lognormal (the spec's unconditional `> 0` covers it); `dz <= z_max` is not required (`z_max < dz` gives 2 nodes) but a `lt` rule
`dz < z_max` is a sensible guard.

Writes: `/M1`, `/M2` (sparse, if `save_sparse`), then Number of layers (`/M3`, or `/M2` without sparse); 2.4.
`/M3` holds the nominal count `n`; two interfaces in one grid cell give fewer distinct layers in `/M1` (run: 3 of 50
rows). Returns the path.

### 4.2 `prior_model_workbench`

Signature: `prior_model_workbench(N=100000, p=2, z1=0, z_max=100, dz=1, lay_dist='uniform', nlayers=0, NLAY_min=3,
NLAY_max=6, NLAY_deg=5, RHO_dist='log-uniform', RHO_min=1, RHO_max=300, RHO_mean=180, RHO_std=80, chi2_deg=100,
RHO_threshold=0.001, **kwargs)`. Docstring: "Generate a prior model with increasingly thick layers."

**Deprecated** (C4): docstring ".. deprecated:: Superseded by prior_model_smooth /
prior_model_blocky / prior_model_sharp (Workbench-style priors) and prior_model_layered (variable number of
layers).", a `DeprecationWarning` on every call, excluded from the upstream API docs. Not offered by the UI (PARITY.md);
the table stays for reference.

Model: per realization a layer count `n` (uniform or chi2), layer tops at `z1 + (z_max - z1) * linspace(0, 1, n)**p`
(fixed for a given `n`, I:1946), one resistivity per layer, rasterised onto the regular grid. Loop in Python over N
(slowest generator, section 5).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` | count | | always | "Number of prior models to generate." |
| `p` | 2 | float | `> 0` (0 puts every top at `z_max`); `p > 1` thickening, `p < 1` thinning downwards | | | always | "Power parameter for thickness increase." (docstring says int; floats work) |
| `z1` | 0 | float | `0` only, in practice: `z1 > 0` leaves resistivity **0** above `z1` in `/M1` (run, U5); `< z_max` | m | | always | "Minimum depth value." |
| `z_max` | 100 | float | `> z1` | m | | always | "Maximum depth value." |
| `dz` | 1 | float | `> 0` | m | | always | "Depth discretization step." |
| `lay_dist` | `'uniform'` | str | `'uniform'`, `'chi2'`; else `ValueError` (I:1913, run; df8eda6: `UnboundLocalError`) | | | always | "Distribution of the number of layers. Options are 'chi2' and 'uniform'." |
| `nlayers` | 0 | int | `> 0` sets `NLAY_min = NLAY_max = nlayers` (I:1884); `<= 0` off | count | | `lay_dist='uniform'` (ignored for chi2) | "Number of layers. If greater than 0, sets both NLAY_min and NLAY_max to this value." |
| `NLAY_min` | 3 | int | `>= 1` (corrected, I:1892) | count | | `lay_dist='uniform'` and `nlayers <= 0` (B2) | "Minimum number of layers." |
| `NLAY_max` | 6 | int | `>= NLAY_min` (corrected, I:1888) | count | | same | "Maximum number of layers." |
| `NLAY_deg` | 5 | float | `> 0` | | | `lay_dist='chi2'` | "Degrees of freedom for chi-square distribution. Only applicable if lay_dist is 'chi2'." (run: `NLAY_deg=4` gave 1 to 13 layers) |
| `RHO_dist` | `'log-uniform'` | str | `'log-uniform'`, `'uniform'`, `'normal'`, `'log-normal'`, `'lognormal'`, `'chi2'`; anything else (also `None`) `ValueError` before anything is drawn (I:1882, run; df8eda6: silently log-uniform, I@df8eda6:1951) | | | always | "Distribution of resistivity within each layer. Options are 'log-uniform', 'uniform', 'normal', 'lognormal', and 'chi2'." |
| `RHO_min` | 1 | float | `> 0` for log-uniform; `< RHO_max` | Ω·m | | always (clip) | "Minimum resistivity value." |
| `RHO_max` | 300 | float | `> RHO_min` | Ω·m | | always (clip) | "Maximum resistivity value." |
| `RHO_mean` | 180 | float | `> 0` | Ω·m | | `RHO_dist` in normal, log-normal, lognormal | "Mean resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." |
| `RHO_std` | 80 | float | `>= 0` | Ω·m | | same | "Standard deviation of resistivity value. ..." (log-normal: `sigma = RHO_std/RHO_mean`) |
| `chi2_deg` | 100 | float | `> 0` | Ω·m (mean) | | `RHO_dist='chi2'` | "Degrees of freedom for chi2 distribution. Only applicable if RHO_dist is 'chi2'." |
| `RHO_threshold` | 0.001 | float | `> 0` | Ω·m | | always | as layered |
| `f_prior_h5`, `showInfo`, `progress_callback` | | | 2.1 | | kw | | `f_prior_h5`, `showInfo` documented; callback not |

Not honoured: `compression`, `compression_opts` (U8). Cross-field: `NLAY_min <= NLAY_max`, `RHO_min < RHO_max`,
`z1 < z_max`. Writes `/M1`, `/M2`, `/M3` (2.4); the last layer (top at `z_max`) covers only the bottom node of `/M1`
(run: change points at nodes 12, 45, 100 for 4 layers; U11). Returns the path; at `df8eda6` the automatic name had no
`.h5` (2.3; fixed, C6).

### 4.3 `prior_model_workbench_direct`

Signature: `prior_model_workbench_direct(N=100000, RHO_dist='log-uniform', z1=0, z_max=100, nlayers=0, p=2,
NLAY_min=3, NLAY_max=6, RHO_min=1, RHO_max=300, RHO_mean=180, RHO_std=80, chi2_deg=100, RHO_threshold=0.001,
**kwargs)`. Docstring: "Generate a prior model with increasingly thick layers. All models have the same number of
layers!"

**Deprecated** (C7): docstring ".. deprecated:: Use prior_model_smooth(corr_length=0,
RHO_dist='log-uniform'), which gives the same i.i.d.-per-layer prior on a regular grid and also stores /M2 and /M3.",
a `DeprecationWarning` on every call, excluded from the upstream API docs. Not offered by the UI (PARITY.md); the
table stays for reference.

Model: one fixed geometric layer stack (`z1 + (z_max - z1) * linspace(0, 1, nlayers)**p`), i.i.d. resistivity per
layer; `/M1` IS the native stack (no regular grid). Fully vectorised (fastest generator).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` | count | | always | "Number of prior models to generate." |
| `RHO_dist` | `'log-uniform'` | str | `'uniform'`, `'log-uniform'`, `'normal'`, `'lognormal'`, `'log-normal'`, `'chi2'`; else `ValueError` (I:1754; df8eda6: `'lognormal'` raised too, U1) | | | always | "... Options are 'log-uniform', 'uniform', 'normal', 'lognormal', and 'chi2'." |
| `z1` | 0 | float | `>= 0`, `< z_max`; shifts all tops, but the forward reads only thicknesses (2.4) | m | | always | "Minimum depth value." |
| `z_max` | 100 | float | `> z1` | m | | always | "Maximum depth value." Top of the last layer (half-space) |
| `nlayers` | 0 | int | `>= 1`; `< 1` means 30 (I:1735) | count | | always | "Number of layers. Default is 0 (uses 30 if less than 1)." |
| `p` | 2 | float | `> 0` (gallery uses 1.5) | | | always | "Power parameter for thickness increase." |
| `NLAY_min` | 3 | int | **never read** | | | never | "Minimum number of layers." (U7) |
| `NLAY_max` | 6 | int | **never read** | | | never | "Maximum number of layers." (U7) |
| `RHO_min` | 1 | float | `> 0` for log-uniform; `< RHO_max` | Ω·m | | always (clip) | "Minimum resistivity value." |
| `RHO_max` | 300 | float | `> RHO_min` | Ω·m | | always (clip) | "Maximum resistivity value." |
| `RHO_mean` | 180 | float | `> 0` | Ω·m | | normal, lognormal | "Mean resistivity value. ..." |
| `RHO_std` | 80 | float | `>= 0` | Ω·m | | normal, lognormal | "Standard deviation of resistivity value. ..." |
| `chi2_deg` | 100 | float | `> 0`; file name uses `%d` | Ω·m (mean) | | `RHO_dist='chi2'` | "Degrees of freedom for chi2 distribution. ..." |
| `RHO_threshold` | 0.001 | float | `> 0` | Ω·m | | always | as layered |
| `f_prior_h5`, `showInfo`, `progress_callback` | | | 2.1 | | kw | | |

Not honoured: `compression`, `compression_opts`. Writes only `/M1` `(N, nlayers)` with `x` = the geometric tops
(2.4); no sparse, no layer count. Progress: three coarse steps. Returns the path (automatic name broken at `df8eda6`,
fixed, 2.3).

### 4.4 `prior_model_smooth`

Signature: `prior_model_smooth(N=100000, regularization='L2', z1=0, z_max=100, dz=1, nlayers=0, p=2,
corr_length=15.0, sigma_logrho=0.25, blocky_scale=0.25, n_jumps_mean=3.0, RHO_dist=None, RHO_ref=100.0, RHO_min=1,
RHO_max=300, RHO_mean=180, RHO_std=80, RHO_threshold=0.001, **kwargs)`. Docstring: "Generate a prior model with a
vertical regularization prior, reproducing the Aarhus Workbench Smooth / Blocky / Sharp 1D model types as sample
ensembles." The working-tree docstring says the output layout is "shared with prior_model_layered" and that `/M2`
holds "the interface depths"; the code still writes layer tops (first `z1`) for L2/L1 (I:2237 to I:2240, run; U10).

Model by `regularization`:

- `'L2'` (Smooth): native stack of `nlayers` geometric layers (as workbench_direct); log-resistivity is a Gaussian
  process with covariance `sigma_logrho**2 * exp(-|z_i - z_j| / corr_length)` about `ln(RHO_ref)` (Cholesky, I:2199).
  With `RHO_dist` `'log-uniform'` / `'uniform'` the per-layer marginal is swapped by a Gaussian copula to
  (log-)uniform on `[RHO_min, RHO_max]`, keeping the correlation (I:2201 to I:2209).
- `'L1'` (Blocky): same stack. Since `db571a7` (C10, I:2217 to I:2223): the top layer is log-uniform on
  `[RHO_min, RHO_max]` (`_draw_rho('log-uniform', N, ...)`), deeper layers add Laplace increments with scale
  `blocky_scale` to its log-resistivity (cumulative sum); `RHO_ref` is not read. At `df8eda6`: `ln(RHO_ref)` plus the
  cumulative sum, first increment 0 (I@df8eda6:2210 to I@df8eda6:2212), so every realization started at exactly `RHO_ref`.
- `'MGS'` (Sharp): `K ~ Poisson(n_jumps_mean)` interfaces (clipped to `nz - 1`), depths uniform in `[z1, z_max]`,
  `K+1` resistivities from `_draw_rho` (I:2245 to I:2275). Loop in Python over N.

`/M1` resamples the native model onto the regular grid `z = linspace(0, z_max, nz)` (L2/L1: each node takes the
native layer whose top is at or above it, I:2231).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` | count | | always | "Number of prior models to generate." |
| `regularization` | `'L2'` | str | `'L2'`, `'L1'`, `'MGS'`; else `ValueError` (I:2167) | | | always | "Vertical prior type: 'L2' (default), 'L1' or 'MGS'." |
| `z1` | 0 | float | `>= 0`, `< z_max` (`z1 > z_max` runs and gives nonsense (run), U22) | m | | always | "Top depth of the native layer stack." (MGS: lower bound of interface depths) |
| `z_max` | 100 | float | `> z1` | m | | always | "Maximum depth value." |
| `dz` | 1 | float | `> 0` | m | | always | "Thickness of the regular /M1 output grid." |
| `nlayers` | 0 | int | `>= 1`; `< 1` means 30 (I:2181) | count | | L2, L1 | "Number of layers in the native geometric stack (L2 / L1). Default is 0 (uses 30). Ignored for regularization='MGS'." |
| `p` | 2 | float | `> 0` | | | L2, L1 | "Power parameter for the geometric thickness increase (L2 / L1)." |
| `corr_length` | 15.0 | float or None | any; `<= 0` or None means i.i.d. layers (I:2194) | m | | L2 | "Vertical correlation length (m) ... `<= 0` gives uncorrelated (i.i.d.) layers." |
| `sigma_logrho` | 0.25 | float | `>= 0` (0 runs: constant `RHO_ref`) | ln(Ω·m) | | L2 and `RHO_dist` not in (log-uniform, uniform) | "Prior standard deviation of log-resistivity (natural log). Analogous to the Workbench BetaV ..." (U21: no effect with the copula) |
| `blocky_scale` | 0.25 | float | `>= 0` | ln(Ω·m) | | L1 | "Laplace scale of the per-interface log-resistivity increment. Only used for regularization='L1'." |
| `n_jumps_mean` | 3.0 | float | `>= 0` (`ValueError: lam < 0` (run)) | count | | MGS | "Poisson mean number of sharp interfaces. Only used for regularization='MGS'." |
| `RHO_dist` | None | str or None | L2: `'lognormal'` (alias `'log-normal'`), `'log-uniform'`, `'uniform'`, else `ValueError` (I:2213; df8eda6: open set, unknown values gave the log-space GP); MGS: `'log-uniform'`, `'uniform'`, `'normal'`, `'log-normal'`, `'lognormal'` (else `ValueError`); L1: ignored | | | L2, MGS | "Per-layer / per-segment resistivity marginal. None (default) uses each branch's native form ..." (I: L2 lists 'log-uniform' / 'uniform' or 'lognormal', no longer 'normal') |
| `RHO_ref` | 100.0 | float | `> 0` | Ω·m | | L2 with `RHO_dist` lognormal only (df8eda6: also L1) | "Reference resistivity used as the process mean (in log space) for the L2 prior with RHO_dist='lognormal'." (db571a7 docstring; the median, not the mean) |
| `RHO_min` | 1 | float | `> 0` for log-uniform, and always for L1 (`OverflowError` (run)); `< RHO_max` | Ω·m | | always (clip; marginal bound for copula, MGS uniform draws and the L1 top layer) | "Hard resistivity clip bounds in Ohm.m." |
| `RHO_max` | 300 | float | `> RHO_min` | Ω·m | | always | same |
| `RHO_mean` | 180 | float | `> 0` | Ω·m | | MGS and `RHO_dist` in normal, lognormal, log-normal | "Parameters for 'normal' / 'lognormal' inter-jump draws (MGS)." |
| `RHO_std` | 80 | float | `>= 0` | Ω·m | | same | same |
| `RHO_threshold` | 0.001 | float | `> 0` | Ω·m | | always | "Minimum physical resistivity threshold in Ohm.m applied before clipping." |
| `f_prior_h5` | `''` | str | 2.1 | path | kw | always | "Output path. Default is '' (auto-generated from the parameters)." |
| `showInfo` | 0 | int | 2.1 | | kw | always | "Verbosity level." |
| `progress_callback`, `compression`, `compression_opts` | | | 2.1 | | kw | always | not documented |

Effective parameters per branch (the "When" column as a matrix; `x` = has an effect):

| Parameter | L2, `RHO_dist` None / lognormal (`'normal'` is a `ValueError`) | L2, log-uniform / uniform (copula) | L1 (blocky) | MGS (sharp) |
|-----------|----|----|----|----|
| `nlayers`, `p` | x | x | x | |
| `corr_length` | x | x | | |
| `sigma_logrho` | x | | | |
| `RHO_ref` | x | | (df8eda6: x) | |
| `blocky_scale` | | | x | |
| `n_jumps_mean` | | | | x |
| `RHO_dist` | x | x | | x |
| `RHO_mean`, `RHO_std` | | | | normal / log-normal only |
| `RHO_min`, `RHO_max`, `RHO_threshold`, `N`, `z1`, `z_max`, `dz` | x | x | x (also the top layer's range) | x |

Writes `/M1`, `/M2`, `/M3` (2.4). Default `nlayers=30, p=2, dz=1`: the top native layers are thinner than `dz` and
vanish in `/M1` (run: 28 distinct values of 30), and the last native layer covers only the bottom node (U11).
Returns the path.

### 4.5 `prior_model_blocky` and 4.6 `prior_model_sharp`

`prior_model_blocky(**kwargs)`: `kwargs.setdefault('regularization', 'L1')`, then `prior_model_smooth(**kwargs)`.
`prior_model_sharp(**kwargs)`: same with `'MGS'`. Docstrings: "Blocky (L1 vertical constraint) prior. See
prior_model_smooth." and "Sharp / MGS (sparse vertical jumps) prior. See prior_model_smooth."

- Every parameter of 4.4 is kwargs-only here (23 keys including the 5 of 2.1), with the defaults of
  `prior_model_smooth`.
- `regularization` can still be passed and wins: `prior_model_blocky(regularization='MGS')` writes a sharp prior
  (run). The spec must not expose it.
- Effective parameters: blocky = column L1 of the matrix above (10 + 2.1: `RHO_ref` is gone;
  11 at `df8eda6`); sharp = column MGS (11 + 2.1). The rest is silently ignored.

### 4.7 Helpers

| Helper | Signature | User options it carries | Notes |
|--------|-----------|-------------------------|-------|
| `_draw_rho` (I:2037) | `(RHO_dist, size, RHO_min, RHO_max, RHO_mean, RHO_std)` | `RHO_dist` and the four RHO values. At `df8eda6` from `prior_model_smooth` (MGS only); at `db571a7` also from layered (all draws), workbench_direct (all but chi2) and L1 (the top layer, always `'log-uniform'`) (C11) | Accepts `'uniform'`, `'log-uniform'`, `'normal'`, `'log-normal'`, `'lognormal'`; else `ValueError`. Docstring unchanged: "Shared helper for the piecewise-constant (Sharp/MGS) prior. Mirrors the distribution ladder used by prior_model_workbench_direct" (stale: more callers now, and direct also accepts `'chi2'`; U26). |
| `_clip_rho` (I:2031) | `(rho, RHO_threshold, RHO_min, RHO_max)` | the clip bounds | `max(rho, thr)` then `clip(max(RHO_min, thr), RHO_max)`. Since `db571a7` also called by layered (I:1547); the same two lines are still inlined in workbench and workbench_direct. |
| `_resistivity_clim_cmap` (I:1403) | `()` | none | `clim = [0.1, 2600]`, `cmap` RGBA `(4, 256)`; not user-settable (U15). |
| `_report_progress` (I:1388) | `(progress_callback, current, total, phase, status)` | `progress_callback` | swallows callback exceptions. |
| `save_prior_model` (IO:174) | `(f_prior_h5, M_new, im=None, force_replace=False, delete_if_exist=False, compression='gzip', compression_opts=1, **kwargs)`; kwargs read: `showInfo`, `name`, `label`, `unit`, `method`, `is_discrete`, `class_id`, `class_name`, `clim`, `cmap`, `x` | only `compression`, `compression_opts` (layered, smooth family) and `showInfo` | Every other argument is fixed by the generators (`im`, `name`, `label`, `unit`, `is_discrete`, `x`, `clim`, `cmap`, `force_replace=True`, `delete_if_exist=True` on `/M1`). Returns `im`, or `False` when the key exists and `force_replace` is False (never the case here). Prints "Deleting prior model ..." unconditionally when a key exists (IO:298). |

## 5. Cost

Measured once per row in a fresh process (import baseline 113 MB peak RSS), default parameters, `showInfo=0`
(workbench `-1`), gzip level 1, local disk. Indicative only; qa owns budgets.

| Generator | N = 10,000: time, file, extra RSS | N = 100,000: time, file, extra RSS | about per realization |
|-----------|-------------------------------|--------------------------------|-----------------------|
| layered | 0.28 s, 0.9 MB, 16 MB | 3.05 s, 18.0 MB, 103 MB | 30 us, 1.0 kB RAM |
| layered, `save_sparse=False` | 0.75 s, 0.6 MB, 16 MB | 1.91 s, 14.8 MB, 98 MB | 19 us |
| workbench_direct | 0.16 s, 1.1 MB, 8 MB | 0.93 s, 11.1 MB, 59 MB | 9 us, 0.6 kB |
| workbench | 0.83 s, 0.8 MB, 24 MB | 7.69 s, 14.7 MB, 178 MB | 77 us, 1.8 kB |
| smooth (L2) | 0.29 s, 2.6 MB, 35 MB | 2.85 s, 29.8 MB, 326 MB | 29 us, 3.3 kB |
| smooth, `RHO_dist='log-uniform'` | 1.24 s (incl. scipy import), 2.7 MB, 71 MB | 3.87 s, 31.1 MB, 403 MB | 39 us, 4.0 kB |
| blocky (L1) | 0.26 s, 2.2 MB, 33 MB | 2.56 s, 25.8 MB, 323 MB | 26 us, 3.2 kB |
| sharp (MGS) | 0.80 s, 0.9 MB, 25 MB | 5.82 s, 15.8 MB, 245 MB | 58 us, 2.5 kB |

- Time and memory are linear in N; memory also grows with `nz = z_max/dz + 1` (the `/M1` arrays, held as float64
  in workbench and the smooth family plus a float32 copy for writing), with `NLAY_max` (sparse width) and, for
  chi2 layer counts and MGS, with the largest draw. Single-threaded (numpy only).
- Every generator exceeds 300 ms at its default N = 100,000, so all run as jobs (rule 9). At the gallery's
  production sizes (N = 1,000,000 to 4,000,000) expect 10 to 300 s and 1 to 13 GB RAM for the smooth family.
- Cost estimate for the job: `t = a * N`, `RAM = 115 MB + b * N * nz / 100` with `a`, `b` from the last column.
- Measured at `df8eda6`. The `db571a7` changes (section 0) do not change the cost: layered `'lognormal'` costs the
  same as the other layered draws, and blocky's extra top-layer draw is one value per realization (run, one
  process, N = 100,000: layered `'lognormal'` 0.79 s, layered default 0.76 s, blocky 0.74 s; absolute times on
  that day were lower than in the table, the ratios are what matters).

## 6. Cross-field rules and conditional visibility (for the spec)

Rules (ADR-0006 `le` / `lt`, message on field b):

| Rule | Functions | Code behaviour without it |
|------|-----------|---------------------------|
| `NLAY_min le NLAY_max` | layered, workbench (uniform only, B3) | `NLAY_max` silently set to `NLAY_min` |
| `RHO_min lt RHO_max` | all | every value becomes `RHO_max` (run) |
| `z1 lt z_max` | workbench, direct, smooth family | nonsense stack, no error (run) |
| `dz lt z_max` | layered, workbench, smooth family | 2 grid nodes |
| `RHO_threshold le RHO_min` (advisory) | all | effective minimum is `max(RHO_min, RHO_threshold)` |

Single-field ranges (`minimum` / `exclusiveMinimum`): `N > 0`, `dz > 0`, `z_max > 0`, `NLAY_min >= 1`,
`NLAY_deg > 0`, `chi2_deg > 0`, `p > 0`, `nlayers >= 1` (expose with default 30 rather than the library's 0 sentinel,
or keep 0 and say "0 = 30"), `n_jumps_mean >= 0`, `sigma_logrho >= 0`, `blocky_scale >= 0`, `RHO_ref > 0`,
`RHO_mean > 0`, `RHO_std >= 0`, `RHO_threshold > 0`, `compression_opts` 1 to 9. `RHO_min > 0` is required for
log-uniform draws and, since `db571a7`, always for blocky (the top layer, C10); elsewhere making it unconditional
is stricter than the library (uniform allows 0) but harmless. No range depends on another field
(B1 resolved).

Visibility (`x-visible-if`), one condition each when the specs follow B2:

| Field | layered | workbench | direct | smooth (L2) | blocky | sharp |
|-------|---------|-----------|--------|-------------|--------|-------|
| `NLAY_min`, `NLAY_max` | `lay_dist in [uniform]` | `lay_dist in [uniform]` | do not expose | | | |
| `NLAY_deg` | `lay_dist in [chi2]` | `lay_dist in [chi2]` | | | | |
| `RHO_mean`, `RHO_std` | `RHO_dist in [normal, lognormal]` (df8eda6: `[normal]`, B1) | deprecated, not offered | deprecated, not offered | do not expose | do not expose | `RHO_dist in [normal, lognormal]` (or `log-normal`, the spelling the spec offers) |
| `chi2_deg` | | deprecated, not offered | deprecated, not offered | | | |
| `sigma_logrho`, `RHO_ref` | | | | `RHO_dist in [lognormal]` | `RHO_ref`: do not expose (unused; df8eda6: always) | |
| `compression_opts` | `compression in [gzip]` | do not expose | do not expose | `compression in [gzip]` | same | same |

Proposed `x-advanced`: `RHO_threshold`, `save_sparse`, `compression`, `compression_opts`, `p`, `z1`, `dz` (keep
`z_max` visible). Never in the form: `showInfo`, `progress_callback`, `regularization` (fixed per spec), direct's
`NLAY_min` / `NLAY_max` (dead). `f_prior_h5` is the output file widget (`x-widget: file`, `x-file: {role: PRIOR,
direction: out}`), always filled by the UI.

### 6.1 Alignment with the design contracts (`docs/design/module-form.md`, `docs/design/prior-generic.md`, main `080bb71`)

Where the design names fields "for the inventory to decide", this is the decision; where they differ, this file
follows the code.

- **Groups (`x-group`, design §2).** `Layers`: `lay_dist`, `NLAY_min`, `NLAY_max`, `NLAY_deg`, `nlayers`, `p`,
  `save_sparse` (advanced). `Depth grid`: `z1`, `z_max`, `dz`. `Resistivity`: `RHO_dist`, `RHO_min`, `RHO_max`,
  `RHO_mean`, `RHO_std`, `chi2_deg`, `RHO_threshold` (advanced). `Regularization` (smooth family): `corr_length`,
  `sigma_logrho`, `RHO_ref`, `blocky_scale`, `n_jumps_mean`. `Size and output`: `N`, `f_prior_h5`, `compression`,
  `compression_opts` (advanced), `seed` (`x-app`, advanced, B6). `RHO_ref` belongs to Regularization because it is the
  process centre, not a bound. Blocky has no `RHO_ref` since `db571a7` (C10).
- **Enum strings are the code's spellings, per function** (section 3). Working tree: every generator accepts
  `'lognormal'` and its alias `'log-normal'` (C1, C8, `_draw_rho`), so offer one vocabulary, `'lognormal'` (the
  docstrings', `doc/prior.rst`'s and the upstream frontend's spelling): layered, smooth L2 and sharp. Smooth L2 offers
  `'lognormal'`, `'log-uniform'`, `'uniform'` and not `'normal'` (now a `ValueError`, C9). At the pin `'lognormal'`
  crashed layered and workbench_direct (U1), which is why the shipped sharp spec says `'log-normal'` and layered offers
  neither (section 0.2).
- **`RHO_dist=None` (smooth, sharp).** Render with `x-nullable` ("Library default"), or set the spec default to the
  branch's native value (`'lognormal'` for smooth, `'log-uniform'` for sharp), which gives the same result (I:2175,
  I:2176). The second is simpler and keeps `x-visible-if` on `RHO_dist` working.
- **Sentinels (design §2).** `nlayers = 0` means 30 in workbench_direct AND in the smooth family (I:1735, I:2181);
  only in workbench it means "use `NLAY_min` / `NLAY_max`" (I:1884). The design's hint text must say which.
- **Silent corrections (design §2).** Complete list: layered and workbench raise `NLAY_max` to `NLAY_min` and lift
  `NLAY_min` to 1 (I:1496, I:1499, I:1888, I:1892); workbench_direct and smooth replace `nlayers < 1` by 30;
  layered/workbench chi2 overwrite `NLAY_max` with the largest draw (I:1513, I:1902); every generator clips resistivity
  to `[max(RHO_min, RHO_threshold), RHO_max]` (section 3); MGS clips the jump count to `nz - 1` (I:2246);
  `save_prior_model` turns `compression=False` into None and drops `compression_opts` for lzf (IO:260, IO:264).
- **Preview at N = 1000 (design §3).** Fine for all six. With `lay_dist='chi2'` and for sharp, the width of the sparse
  model (`/M2`) depends on the largest draw, so the preview's facts line can differ from the run's.
- **Progress units (design §5).** "Percent" (total 100) for workbench_direct, smooth L2, blocky; realizations
  (total N) for layered and workbench; sharp switches from percent to realizations and back (U16).
- **Estimate from the preview (design §5).** Linear in N holds (section 5), but the fixed costs (import, scipy for
  the copula, about 1 s) dominate at N = 1000; subtract a baseline or the estimate overshoots.
- **Default name (design §5)** `PRIOR_<generator>_N<N>.h5`: fine; the library's automatic names (2.3) are never used.

Which generators to surface: upstream's own frontend (`frontend/pages/prior.py`) shows `layered` and
`smooth` / `blocky` / `sharp`, and says `workbench` / `workbench_direct` "stay in the core module for reference but are
no longer surfaced ... the smooth/blocky/sharp generators supersede them". Suggest the same order: layered first,
then smooth, blocky, sharp; workbench and workbench_direct last (U5 and U6 make both risky to expose as they are).
Since `db571a7` both are deprecated (C4, C7) and left out of the upstream API docs: do not offer them.

## 7. Gallery and example presets

Calls at `db571a7`, extracted with an AST walk (the layered table is as at `df8eda6` except the last row; `integrate_priors.py` changed, see below). Gallery = `examples/gallery/` (in the snapshot);
"examples" = other scripts under `examples/`. Values in brackets are the script's variables.

Layered (the only generator used outside `90_other/integrate_priors.py`):

| Preset (suggested name) | Values | Source |
|-------------------------|--------|--------|
| Getting started (1 to 5 layers, wide rho) | `lay_dist='uniform', NLAY_min=1, NLAY_max=5, RHO_min=1, RHO_max=3000` [N = 2,000,000] | gallery `10_getting_started/integrate_getting_started.py:154`, `40_noise/ex_gaussian_modeling_error.py:148` [N 50,000]; examples `integrate_samsoe.py:82`, `integrate_samsoe_simple.py:82`, `integrate_forward_timing.py:89` (all three with `dz=1, z_max=149`) |
| Chi2 layers, 3 dof | `lay_dist='chi2', NLAY_deg=3, RHO_min=1, RHO_max=3000` | gallery `30_data/integrate_dual_data.py:48` [N 25,000], `85_rawmaterial/integrate_rawmaterial_daugaard_dual_prior.py:287` [N 1,000,001]; example `integrate_workflow_soenderfelding.py:51` |
| Chi2 layers, 4 dof | `lay_dist='chi2', NLAY_deg=4, RHO_min=1, RHO_max=3000` | gallery `90_other/integrate_linear_logspace.py:74` [N 200,000], `90_other/integrate_merge_data.py:101` [N 100,000]; examples `integrate_paper_daugaard_frederik.py:277`, `integrate_paper_daugaard_multi.py:285` |
| Daugaard generic | `lay_dist='uniform', NLAY_min=2, NLAY_max=6, RHO_min=5, RHO_max=1000` [N 1,000,005] | gallery `85_rawmaterial/integrate_rawmaterial_daugaard.py:204` |
| Esbjerg | `lay_dist='uniform', NLAY_min=1, NLAY_max=8, RHO_min=1, RHO_max=500` (and a chi2 `NLAY_deg=3` variant, overwritten by the next line) | gallery `90_other/integrate_esbjerg.py:50`, `:51` [N 50,000]; example `integrate_esbjerg_separate_gex.py:45` |
| Fixed 8 layers | `lay_dist='uniform', NLAY_min=8, NLAY_max=8, RHO_min=1, RHO_max=3000` | gallery `45_forward/integrate_forward_backends_runtime.py:39` [N 10,000] |
| Fixed 5 layers | `NLAY_min=5, NLAY_max=5, RHO_min=1, RHO_max=1000` (`NLAY_deg=6` passed but unused) | gallery `45_forward/integrate_forward_effect_on_posterior.py:82` [N 4,000,000] |
| Synthetic 3-layer case | `lay_dist='uniform', z_max=60, NLAY_min=2, NLAY_max=3, RHO_dist='log-uniform', RHO_min=0.8*min(rho), RHO_max=1.25*max(rho)` with `rho = [120, 10, 120]` (so 8 to 150) [N 50,000] | gallery `70_synthetic/integrate_synthetic_case.py:103` |
| Gaussian-noise case | `lay_dist='uniform', z_max=60, NLAY_min=3, NLAY_max=3, RHO_dist='uniform', RHO_min=0.5*min(rho), RHO_max=2*max(rho)` (5 to 240) [N 2,000,000] | gallery `40_noise/integrate_gaussian_noise.py:111`; example `integrate_gaussian_noise_evidence.py:99` |
| Merge-prior set | `lay_dist='uniform', z_max=90, RHO_dist='log-uniform'`, NLAY 3/3 or 6/6, RHO 1 to 50 or 100 to 2000 [N 50,000] | gallery `90_other/integrate_merge_prior.py:58`, `:74`, `:90`, `:106` |
| Chi2, 2 dof | `lay_dist='chi2', NLAY_deg=2, RHO_min=1, RHO_max=3000` | example `integrate_compare_anemone_gaaem_aarhusinv.py:346` |
| Kasper noise | `lay_dist='chi2', NLAY_deg=3, RHO_min=1, RHO_max=1000, save_sparse=False` | example `integrate_kasper_noise.py:154` |
| (no preset suggested) Samsø flight height | `lay_dist='uniform', NLAY_min=2, NLAY_max=6, RHO_min=1, RHO_max=1000, dz=1, z_max=149` [N 100,001] | example `integrate_samsoe_height.py:166` (at `df8eda6` already, missed by the 2026-11-10 walk; close to "Daugaard generic") |

`90_other/integrate_priors.py` (gallery; `N = 10,000`, `z_max = 90`, `dz = 1`, `RHO_min = 1`, `RHO_max = 500`). At
`db571a7` the script has one call per offered generator (the workbench and workbench_direct examples are gone):

| Line (`db571a7`) | Line (`df8eda6`) | Call |
|-----------|------------|------|
| 76 | 75 | `prior_model_layered(lay_dist='uniform', NLAY_min=3, NLAY_max=6, RHO_dist='log-uniform', save_sparse=False)` |
| 93 | 92 | `prior_model_layered(lay_dist='chi2', NLAY_min=3, NLAY_max=8, NLAY_deg=5, RHO_dist='uniform')` (NLAY_min/max unused with chi2) |
| 110 | 109 | `prior_model_layered(lay_dist='uniform', NLAY_min=4, NLAY_max=7, RHO_dist='normal', RHO_mean=100, RHO_std=50)` (RHO bounds not passed: 0.1 to 5000). At `df8eda6` `RHO_MEAN=100`, a swallowed typo; same value as the default |
| 142 | 262 | `prior_model_smooth(nlayers=30, z1=0, corr_length=15.0, sigma_logrho=0.25, RHO_ref=100.0)` |
| 159 | 279 | `prior_model_blocky(nlayers=30, z1=0, blocky_scale=0.3)`. At `df8eda6` also `RHO_ref=100.0` (now unused) |
| 174 | 295 | `prior_model_sharp(z1=0, n_jumps_mean=3.0, RHO_dist='log-uniform')` |

Removed in `db571a7` (`df8eda6` lines): workbench 136 (`lay_dist='uniform', NLAY 3 to 6, 'log-uniform'`), 153
(`p=3, lay_dist='chi2', NLAY_deg=4`), 173 (`RHO_dist='lognormal', RHO_mean=100, RHO_std=60`); workbench_direct 202
(`nlayers=4`), 217 (`nlayers=6, 'chi2', chi2_deg=50`), 231 (`nlayers=10, p=1.5`). No log-normal example remains in the
gallery.

Inside the library: `timing_compute` calls `prior_model_layered(lay_dist='chi2', NLAY_deg=5, z_max=50,
RHO_dist='log-uniform', RHO_min=1, RHO_max=800)` (I:3530, I:3530) and, in a dead branch, `prior_model_workbench(z_max=30,
nlayers=20, RHO_min=..., RHO_max=...)` (I:3535; at `df8eda6` I@df8eda6:3524 with the lowercase, swallowed keys `rho_min`,
`rho_max`). Upstream's frontend calls all six from
`frontend/services/worker.py:115` to `:120` (its pages offer only layered and the smooth family); its form defaults
differ from the signatures (layered `RHO_max` 100, not 5000).

## 8. Upstream notes (drafts, not filed)

Text for one upstream issue ("generic prior generators: validation, docstrings, output layout"), to be filed by the
owner if wanted. Line numbers: upstream `df8eda6`. Each item was checked by reading the code; "(run)" items were
also reproduced.

Status at `db571a7` (section 0; re-checked by reading and, where marked in section 0.1, by running). In this table
and in U24 to U26, `I:n` is `db571a7`. The item texts U1 to U23 describe `df8eda6` with its line numbers; the tags in
their titles repeat the status.

| Item | Status (`db571a7`) | What changed / what is left |
|------|-----------------------|-----------------------------|
| U1 | resolved | All generators accept `'lognormal'` and `'log-normal'` (C1, C8; workbench and `_draw_rho` did already). |
| U2 | resolved | Unknown `lay_dist` and `RHO_dist` raise `ValueError` in layered, workbench and smooth L2 (C2, C5, C9). Blocky still ignores `RHO_dist` silently, now documented. |
| U3 | partly | One definition everywhere, `sigma = RHO_std / RHO_mean`, and the layered `RHO_dist` docstring says "median RHO_mean" (C1). Left: the `RHO_mean` lines still say "Mean resistivity value"; `RHO_mean = 0` gives `ZeroDivisionError` (U25). |
| U4 | partly | Clipping is documented in `doc/prior.rst` ("Values that fall outside this range pile up at the bounds"). Left: no validation (`RHO_min > RHO_max`, `RHO_min <= 0`), no truncation. |
| U5 | open | Workbench `z1 > 0` still writes 0 (run: 19.8 % of `/M1` for `z1=20`); moot for the UI (deprecated, not offered). |
| U6 | resolved | Workbench names end in `.h5`, no `PROPR` typo; direct names start `PRIOR_WB_DIRECT_<nlayers>_N<N>_<RHO_dist>` (C6, C8). Left (minor): no name encodes `z_max`, `dz` or the bounds; smooth L2 not `RHO_dist`. |
| U7 | open | Direct still takes `NLAY_min` / `NLAY_max` and never reads them (deprecated). |
| U8 | open | Direct and workbench still ignore `compression` (run: lzf gave gzip 1); deprecated. |
| U9 | partly | Documented in `doc/prior.rst`; not changed. |
| U10 | open, and now contradicted by the docs | The smooth docstring now says the output layout is "shared with prior_model_layered" and `/M2` holds "the interface depths"; `doc/prior.rst` says the same for all four. The code still writes layer tops (first `z1`) for L2/L1 (run, row 0 `[0, 11.11, 44.44, ...]`) and the column-aligned layout for MGS (unchanged lines I:2237 to I:2240, I:2274). |
| U11 to U18, U20, U22 | open | Unchanged code (U14 guard lines now I:1487, I:1717, I:1866, I:2158; `MULTIPROCESSING.md` lists them). |
| U19 | partly | Both instances fixed (`integrate_priors.py:110` passes `RHO_mean`, C12 `timing_compute` passes `RHO_min` / `RHO_max`); unknown keys are still swallowed. |
| U21 | partly | `RHO_ref` docstring now says "for the L2 prior with RHO_dist='lognormal'" (C9). Left: the `sigma_logrho` docstring still does not say that the copula cancels it (run: `allclose`). |
| U23 | partly | The L2 list dropped `'normal'`; layered `'lognormal'` now works. Left: layered `RHO_max` default 100, `nlayers` / `p` on sharp, and `RHO_ref` on blocky, which L1 no longer reads (`frontend/pages/prior.py:102`). |
| U24 | new | Blocky changed meaning without a new name or option (C10): the same call gives a different prior than at `df8eda6` (seeded `/M1` differs; run: the golden test of section 0.2), and blocky files made before cannot be reproduced with the new library. Ask: mention it in the changelog / release notes. |
| U25 | new | `RHO_mean <= 0` with `'lognormal'`: 0 gives `ZeroDivisionError: division by zero`, `< 0` gives numpy's `ValueError: sigma < 0` (run, layered; `_draw_rho` is shared). Ask: `ValueError` naming `RHO_mean`. |
| U26 | new | `_draw_rho` docstring "Shared helper for the piecewise-constant (Sharp/MGS) prior. Mirrors the distribution ladder used by prior_model_workbench_direct" is stale (C11). Trivial. |

- **U1 [resolved in db571a7] Spelling `'lognormal'` vs `'log-normal'`.** The docstrings of `prior_model_layered` (I:1446) and
  `prior_model_workbench_direct` (I:1681) list `'lognormal'`; the code accepts only `'log-normal'` (I:1543,
  I:1756). Layered then fails with `UnboundLocalError: ... 'rho_all'` (run), direct with `ValueError`. Workbench
  and `_draw_rho` accept both. Ask: accept both everywhere.
- **U2 [resolved in db571a7] Unvalidated choices.** Unknown `lay_dist` gives `UnboundLocalError` on `NLAY` (layered I:1502, workbench
  I:1892) (run); unknown `RHO_dist` is silently log-uniform in workbench (I:1951) and the log-space GP in smooth L2
  (I:2205), including `'normal'` (not a normal law) and `'chi2'` (run). Ask: `ValueError` listing the valid values.
- **U3 [partly resolved in db571a7] Log-normal means two things.** Layered uses `sigma = ln(RHO_std)` (I:1544): `RHO_std < 1` raises `sigma < 0`
  (run), the default 80 gives sigma 4.38 and, after clipping, 25 % of the values on the bounds (run). The others use
  `sigma = RHO_std / RHO_mean` (I:1757, I:1948, I:2046). In both, `RHO_mean` is the median, not the mean the
  docstrings name. Ask: one definition, documented.
- **U4 [partly resolved in db571a7] RHO_min / RHO_max always clip.** All generators clip every draw to `[max(RHO_min, RHO_threshold), RHO_max]`,
  also normal, log-normal and chi2, which piles mass on the bounds (run). `RHO_min > RHO_max` gives a constant
  prior (run); `RHO_min <= 0` with log-uniform raises `OverflowError: Range exceeds valid bounds` (run). Ask:
  validate; document clipping (or truncate by redrawing).
- **U5 Workbench `z1 > 0` writes zero resistivity.** `M_rho` starts as zeros and is filled only where
  `z >= z_single[j]` (I:1921, I:1963 to I:1965); nodes above `z1` stay 0 (run), below `RHO_threshold`.
- **U6 [resolved in db571a7] Automatic names.** Workbench: no `.h5`, typo `PROPR_WB_...` (I:1903, I:1906) (run). Direct: `'_R1_300.h5'`
  (formats the empty `f_prior_h5` into the name, I:1747) (run). No name encodes `z_max`, `dz` or the bounds, smooth L2
  not `RHO_dist`; with `delete_if_exist=True` a second run silently deletes the first file (run).
- **U7 Dead parameters.** `prior_model_workbench_direct` takes and documents `NLAY_min`, `NLAY_max` but never reads
  them.
- **U8 Compression only partly forwarded.** Layered and smooth forward `compression` / `compression_opts`; workbench
  and direct do not (run: lzf ignored). None of the four docstrings mention them.
- **U9 [documented in db571a7] The model index depends on `save_sparse`.** Layered with `save_sparse=False` writes "Number of layers" to
  `/M2` instead of `/M3` (I:1648) (run). Ask: fixed indices, or a documented lookup by `name`.
- **U10 [open; db571a7 docs contradict the code] `/M2` layouts differ and are undocumented.** Layered: interfaces then resistivities, row-packed; workbench
  and smooth L2/L1: layer tops (first is `z1`, last top omitted) then resistivities; MGS: column-aligned at `Lmax-1`
  (I:2262, I:2263) (run). The smooth docstring says the layout "matches prior_model_workbench" and describes
  "interface depths". Ask: one layout, or an attribute (e.g. `encoding`) on `/M2`.
- **U11 Degenerate layers in `/M1`.** In workbench and smooth L2/L1 the last native layer's top is `z_max`, so it
  covers only the bottom node (run); native layers thinner than `dz` vanish (run: 28 of 30). Layered's `/M3` holds
  the nominal count, which exceeds the distinct layers in `/M1` when two interfaces fall in one cell (run: 3 of 50
  rows). Document or fix.
- **U12 `z` passed but not stored.** The generators pass `z=z` to `save_prior_model`, which writes only `x`
  (IO:346 to IO:365). Readers fall back to `x`; harmless, but either store it or drop the argument.
- **U13 No seed.** Add `seed=None` (or `rng`) to all generators; today only `np.random.seed` before the call makes a
  prior reproducible (run).
- **U14 Silent `None` in child processes.** The `MainProcess` guard (I:1486, I:1723, I:1870, I:2153) returns `None`
  without a message. Ask: raise, or an opt-out argument.
- **U15 No provenance.** No root attributes: generator, parameters, library version, seed (run). Ask: write them
  (integrate-ui rule 8; also PLAN §9 ask 4). Also no way to set `clim` / `cmap` for `/M1` (fixed by
  `_resistivity_clim_cmap`).
- **U16 Progress scales differ.** `total` is N in loops but 100 in vectorised branches; MGS mixes both. No cancel hook
  (PLAN §9 ask 3).
- **U17 Workbench prints a tqdm bar at `showInfo=0`** (I:1932, `disable=(showInfo<0)`); the others are silent at 0.
- **U18 Docstring types and ignored options.** `p` documented as int (floats work; the gallery uses 1.5); `NLAY_deg`
  int (float accepted); `lay_dist='chi2'` ignores `NLAY_min`, `NLAY_max` and workbench's `nlayers`, not documented
  (the gallery passes them, `integrate_priors.py:92`, `:153`).
- **U19 [partly resolved in db571a7] Typos swallowed by `**kwargs`.** `integrate_priors.py:109` passes `RHO_MEAN=100`; `timing_compute` (I:3524)
  passes `rho_min`, `rho_max`. Ask: reject unknown keys (the option registry ask, PLAN §9 item 1, would fix this).
- **U20 Wrappers hide the signature.** `prior_model_blocky(**kwargs)` and `prior_model_sharp(**kwargs)` expose no
  options to `inspect` or IDEs, and `regularization` can be overridden (`prior_model_blocky(regularization='MGS')`
  makes a sharp prior, run). Ask: explicit signatures.
- **U21 [partly resolved in db571a7] Smooth L2 copula ignores `sigma_logrho` and `RHO_ref`.** With `RHO_dist` log-uniform / uniform,
  `q = Phi(u / sigma_logrho)` (I:2200) cancels `sigma_logrho`, and `RHO_ref` is unused; the docstring does not say so.
- **U22 Depth order not checked.** Smooth with `z1 > z_max` builds a reversed stack and a constant `/M1` (run); MGS
  draws interfaces in `uniform(z1, z_max)` with `high < low` (run). Ask: `ValueError` unless `0 <= z1 < z_max`.
- **U23 [partly resolved in db571a7] Upstream frontend.** `frontend/pages/prior.py` offers `'lognormal'` for layered (crashes, U1), defaults
  layered `RHO_max` to 100 (signature 5000), and shows `nlayers` and `p` on the sharp form, which MGS ignores.
- **U24 [new] Blocky changed meaning.** See the status table: the top layer is now log-uniform on
  `[RHO_min, RHO_max]` instead of `RHO_ref` (I:2217 to I:2223), with no new option or name; old blocky priors cannot
  be reproduced, and a seeded call gives other values (run). Ask: say so in the release notes.
- **U25 [new] `RHO_mean <= 0` with log-normal.** `_draw_rho` (I:2050) computes `RHO_std / RHO_mean` before numpy:
  `RHO_mean = 0` raises `ZeroDivisionError`, `RHO_mean < 0` `ValueError: sigma < 0` (run). Ask: a `ValueError` that
  names `RHO_mean`.
- **U26 [new] Stale `_draw_rho` docstring** (I:2038 to I:2042): says it serves the Sharp/MGS prior and mirrors
  workbench_direct; it now serves layered, workbench_direct and L1 too, and direct also accepts `'chi2'`.
