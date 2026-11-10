# Generic prior: parameter inventory

Status: source of truth for the `prior` module's generic-prior ModuleSpecs (core-dev) and form design (ux-architect),
ROADMAP Phase 4 (owner order 2026-11-10: generic prior first). Written by `parity-scout`, 2026-11-10.

Scope: the six generic prior generators of the pinned library and the helpers they call with user options.
geoprior1d (spreadsheet prior) is a separate inventory.

| Function | Code (I = `integrate/integrate.py`, IO = `integrate/integrate_io.py`) |
|----------|-------------------------------------------------------------------|
| `prior_model_layered` | I:1418 to I:1664 |
| `prior_model_workbench_direct` | I:1666 to I:1802 |
| `prior_model_workbench` | I:1805 to I:2024 |
| `prior_model_smooth` | I:2050 to I:2330 |
| `prior_model_blocky` | I:2333 to I:2336 (wrapper of `prior_model_smooth`, `regularization='L1'`) |
| `prior_model_sharp` | I:2339 to I:2342 (wrapper of `prior_model_smooth`, `regularization='MGS'`) |
| helpers | `_report_progress` I:1388, `_resistivity_clim_cmap` I:1403, `_clip_rho` I:2027, `_draw_rho` I:2033, `save_prior_model` IO:174 to IO:370 |

All six are top-level exports (`integrate/__init__.py` lines 44 to 49), so `x-source` takes the short form
`integrate.prior_model_layered(<arg>)` (ADR-0006).

## How this was verified

- Pin: `integrate_module` `df8eda6f0745375d0f4d4e532fa34d0f1be927c7`, library 1.0.2 (`docs/parity/UPSTREAM.md`). The
  `integrate/` folder of the `../integrate_module` checkout is identical to that commit (`git diff --stat df8eda6 --
  integrate` is empty). Its working tree has local edits under `examples/`, so gallery calls were read from the
  commit (`git show df8eda6:<file>`), not from the working tree.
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
| B1 | A range that depends on another field's value | `prior_model_layered(RHO_std)` with `RHO_dist='log-normal'` | The code uses `sigma=np.log(RHO_std)` (I:1544): `RHO_std < 1` raises `ValueError: sigma < 0` (run), `RHO_std = 1` gives a constant `RHO_mean`. With `'normal'` any `RHO_std >= 0` is valid. ADR-0006 has no conditional range and `x-rules` only has `le`/`lt` between two fields. | Either (a) leave `'log-normal'` out of the layered form until upstream fixes U3, or (b) amend ADR-0006 with a conditional single-field rule (`{kind: "ge", field, value, if: {field, in}}`). Recommendation: (a). |
| B2 | Visibility that depends on two fields | `prior_model_workbench`: `NLAY_min` / `NLAY_max` apply only when `lay_dist='uniform'` AND `nlayers <= 0`; one form for `prior_model_smooth` with all three `regularization` values: `RHO_mean`/`RHO_std` apply only when `regularization='MGS'` AND `RHO_dist` is normal or log-normal | `x-visible-if` takes one `{field, in}` (ADR-0006). | Avoid it: one spec per library entry point (`smooth` = L2, `blocky`, `sharp`, each with `regularization` fixed), and do not expose `nlayers` in the workbench form (it is the same as `NLAY_min = NLAY_max`, I:1879). Then every condition below is a single `{field, in}`. |
| B3 | Rules on hidden fields | `NLAY_min <= NLAY_max` only matters when `lay_dist='uniform'`; `RHO_min > 0` only for log-uniform draws | ADR-0006 `x-rules` are unconditional. `docs/design/module-form.md` §2 says a hidden field is not sent (so the library default applies), and §3 says rules are checked when either field changes; neither says whether a rule with a hidden field is checked. | ADR-0006 amendment: a rule is skipped while either field is hidden by `x-visible-if` (consistent with "not sent"). |
| B4 | Writing the PRIOR into the project | all six | ADR-0010 allows exactly one write path (`decisions/`); jobs write only to their private temp folder. A generated PRIOR must land in the project folder. | ADR (amend ADR-0010): the job writes `f_prior_h5` as an absolute path in its temp folder, then the server moves it into the project with the same reserve-and-`os.replace` rules (never overwrite). |
| B5 | Upper bounds | `N`, `NLAY_max`, `NLAY_deg`, `chi2_deg`, `nlayers`, `z_max / dz`, `n_jumps_mean` | The code has no upper bounds; the real limits are time, memory and file size (section 5). | No `maximum` in the schema except `N`; the cost estimate (rule 9) warns, the job checks a memory cap. `docs/design/prior-generic.md` §5 proposes `N <= 2,000,000` as "the size of the largest library example"; the largest at the pin is **4,000,000** (gallery `45_forward/integrate_forward_effect_on_posterior.py:26`, layered), then 2,000,000 (`10_getting_started/integrate_getting_started.py:148`, `40_noise/integrate_gaussian_noise.py:103`). Owner/ux-architect: cap at 4,000,000 to match the examples, or keep 2,000,000 and say so. |
| B6 | A seed | all six | The library has no `seed` / `rng` argument; every draw uses numpy's legacy global state. Reproducible output needs `np.random.seed(s)` in the worker before the call (verified: identical `/M1` for all six (run)). | Decide whether the UI offers a "seed" field that the worker applies (orchestration, no new science) and records in provenance; upstream ask U13. |

Not blockers, but the spec must handle them: the documented choice `'lognormal'` crashes `prior_model_layered` and
`prior_model_workbench_direct` (use the code's spellings, section 3); unknown keyword arguments are swallowed
silently by all six (the spec builder must never pass a key that is not in the spec); the default output names of
`prior_model_workbench` and `prior_model_workbench_direct` are broken (always pass `f_prior_h5`).

## 2. Conventions shared by all six generators

### 2.1 Options reachable only through `**kwargs`

Read with `kwargs.get` or `in kwargs` in the bodies (layered I:1491 to I:1493, I:1606 to I:1609; direct I:1728 to
I:1730; workbench I:1876 to I:1878; smooth I:2158 to I:2160, I:2277 to I:2280).

| Key | Default | Type | Valid (code) | Read by | Effect |
|-----|---------|------|--------------|---------|--------|
| `f_prior_h5` | `''` | str (path) | any path whose folder exists, else h5py `FileNotFoundError` (run) | all | Output file. `''` (any length < 1) gives an automatic name (table 2.3), relative to the process's working directory. An existing file at this path is deleted first (2.4). |
| `showInfo` | `0` | int | any int | all | Verbosity. `> 0` prints, `> 1` prints more; layered shows a tqdm bar when `> 0`; workbench shows a tqdm bar on stderr unless `showInfo < 0` (I:1932). Passed on to `save_prior_model` (`> 1` prints, `> 2` dumps its kwargs). |
| `progress_callback` | `None` | callable `(current, total, info)` | callable or None; exceptions inside it are swallowed (I:1397 to I:1400) | all | `info = {'phase': 'generating' \| 'saving' \| 'completed', 'status': str}`. layered, workbench and the MGS loop report about 100 times with `total = N`; direct, smooth L2 and L1 report only `0/100`, `80/100`, `100/100`. MGS mixes both scales (`0/100`, then `i/N`, then `80/100`, `100/100`). |
| `compression` | not passed (save_prior_model default `'gzip'`) | str or None | `'gzip'`, `'lzf'`, `None`, `False` (= None) (IO:260); other strings fail in h5py | layered, smooth (so blocky, sharp) | HDF5 filter of every `/M*` dataset (run: gzip 9, lzf and None all observed). Silently ignored by workbench and direct (run: `compression='lzf'` gave gzip 1). |
| `compression_opts` | not passed (save_prior_model default `1`) | int | `1` to `9` for gzip; ignored for lzf (IO:264) | layered, smooth (so blocky, sharp) | gzip level. |

For `prior_model_blocky` and `prior_model_sharp` the signature is `(**kwargs)`, so every option of
`prior_model_smooth` (section 4.4) is kwargs-only for them.

Any other key is accepted and ignored by all six (run: `RHO_MEAN=3` for layered and `foo=3` for blocky gave no
error). The gallery has such typos (U19).

### 2.2 Worker contract (what the job must do around the call)

- Run in a fresh interpreter (`subprocess.Popen`, as `jobs/registry.py` does today). All six start with
  `if multiprocessing.current_process().name != 'MainProcess': return None` (I:1486, I:1723, I:1870, I:2153): in a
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
| layered | `lay_dist='uniform'` | `'PRIOR_UNIFORM_NL_%d-%d_%s_N%d.h5' % (NLAY_min, NLAY_max, RHO_dist, N)` (after the NLAY corrections, 4.1) | I:1505 | omits `z_max`, `dz`, RHO bounds |
| layered | `lay_dist='chi2'` | `'PRIOR_CHI2_NF_%d_%s_N%d.h5' % (NLAY_deg, RHO_dist, N)` | I:1511 | same |
| workbench_direct | uniform, log-uniform | `'_R%g_%g.h5' % (RHO_min, RHO_max)` (run: `_R1_300.h5`) | I:1747, I:1751 | leading `_`, no `N`, no layer count |
| workbench_direct | normal, log-normal | `'_R%g_%g.h5' % (RHO_mean, RHO_std)` | I:1755, I:1759 | same |
| workbench_direct | chi2 | `'_deg%d.h5' % chi2_deg` | I:1763 | same |
| workbench | `lay_dist='chi2'` | `'PRIOR_WB_CHI2_NF_%d_%s_N%d.h5' % (NLAY_deg, RHO_dist, N)` | I:1896 | |
| workbench | uniform, `NLAY_min == NLAY_max` | `'PRIOR_WB_UNIFORM_%d_N%d_%s' % (n, N, RHO_dist)` | I:1903 | no `.h5` suffix (run) |
| workbench | uniform, range | `'PROPR_WB_UNIFORM_%d-%d_N%d_%s' % (NLAY_min, NLAY_max, N, RHO_dist)` | I:1906 | typo `PROPR`, no `.h5` (run) |
| smooth L2 | | `'PRIOR_SMOOTH_L%g_S%g_N%d.h5' % (corr_length or 0, sigma_logrho, N)` | I:2208 | omits `RHO_dist`: the copula and the log-space prior get the same name |
| smooth L1 (blocky) | | `'PRIOR_BLOCKY_B%g_N%d.h5' % (blocky_scale, N)` | I:2214 | |
| smooth MGS (sharp) | | `'PRIOR_SHARP_K%g_%s_N%d.h5' % (n_jumps_mean, RHO_dist or 'log-uniform', N)` | I:2267 | |

Two runs with different `z_max`, `dz` or RHO bounds get the same automatic name, and the second deletes the first
(2.4).

### 2.4 What is written

All writes go through `save_prior_model` (IO:174). The first call (`/M1`) passes `delete_if_exist=True`
(I:1625, I:1794, I:1991, I:2295): an existing file at `f_prior_h5` is deleted with `os.remove`, whatever it holds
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
Library readers fall back to `x` (e.g. I:2406, `gaaem_forward.py:547`), so this is harmless (U12).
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
- Validation is almost absent: bad choices crash with `UnboundLocalError` (layered, workbench) or `ValueError`
  (direct, smooth), or are silently replaced (workbench `RHO_dist`, smooth L2 `RHO_dist`); bad numbers fail inside
  numpy or produce a degenerate prior without an error (section 3, section 6). The form must validate.

## 3. `RHO_dist`: accepted values and their meaning, per function

| Value | layered | workbench | workbench_direct | smooth L2 | blocky (L1) | sharp (MGS, `_draw_rho`) |
|-------|---------|-----------|------------------|-----------|-------------|--------------------------|
| `None` | crash | silent log-uniform | `ValueError` | **default**: log-space GP | ignored | **default**: log-uniform |
| `'log-uniform'` | **default** | **default** | **default** | Gaussian copula, log-uniform marginal | ignored | log-uniform |
| `'uniform'` | yes | yes | yes | Gaussian copula, uniform marginal | ignored | yes |
| `'normal'` | yes | yes | yes | same as `'lognormal'` (log-space GP, NOT a normal law) | ignored | yes |
| `'log-normal'` | yes, `sigma = ln(RHO_std)` | yes, `sigma = RHO_std/RHO_mean` | yes, `sigma = RHO_std/RHO_mean` | log-space GP | ignored | yes, `sigma = RHO_std/RHO_mean` |
| `'lognormal'` (the docstrings' spelling) | **crash** `UnboundLocalError` (run) | yes | **`ValueError`** (run) | log-space GP | ignored | yes |
| `'chi2'` | crash | yes, `chisquare(chi2_deg)` used as Ω·m | yes | log-space GP | ignored | `ValueError` (run) |
| anything else | crash | silent log-uniform (run) | `ValueError` (run) | log-space GP (run) | ignored | `ValueError` (run) |

Parameters that each draw uses (code):

| Draw | Formula | Uses |
|------|---------|------|
| log-uniform | `exp(uniform(ln RHO_min, ln RHO_max))` | `RHO_min`, `RHO_max`; `RHO_min <= 0` raises `OverflowError: Range exceeds valid bounds` (run) |
| uniform | `uniform(RHO_min, RHO_max)` | `RHO_min`, `RHO_max` |
| normal | `normal(RHO_mean, RHO_std)` | `RHO_mean`, `RHO_std` (`>= 0`) |
| log-normal, layered | `lognormal(mean=ln RHO_mean, sigma=ln RHO_std)` (I:1544) | `RHO_mean` (the median, not the mean), `RHO_std` as a geometric factor, `>= 1` (B1) |
| log-normal, others | `lognormal(mean=ln RHO_mean, sigma=RHO_std/RHO_mean)` (I:1757, I:1948, I:2046) | `RHO_mean` (the median), `RHO_std > 0` |
| chi2 (workbench, direct) | `chisquare(df=chi2_deg)` | `chi2_deg > 0`; the value IS the resistivity in Ω·m (mean `chi2_deg`) |

After every draw, in all six: `rho = max(rho, RHO_threshold)`, then `clip(rho, max(RHO_min, RHO_threshold),
RHO_max)` (layered I:1554 to I:1558, direct I:1769 to I:1773, workbench I:1957 to I:1961, `_clip_rho` I:2027).
So `RHO_min` and `RHO_max` are ALWAYS hard clip bounds, also for normal, log-normal and chi2, where the docstrings
present them as uniform-only. Clipping piles probability mass on the bounds instead of truncating: layered with
`RHO_dist='log-normal'` and its defaults (`RHO_std=80`, so sigma 4.38) put 5.7 % of all values at exactly 0.1 and
18.9 % at exactly 5000 (run, N = 2000). With `RHO_min > RHO_max`, numpy's clip makes every value `RHO_max` (run).

## 4. Per-function inventory

Column "kw" = reachable only through `**kwargs`. "When" = the condition under which the parameter has an effect
(the `x-visible-if` candidate). Help text is the docstring line, quoted; "(U n)" marks a docstring that the code
contradicts. Units: depths in m, resistivity in Ω·m (stored unit string `'ohmm'`).

### 4.1 `prior_model_layered`

Signature: `prior_model_layered(lay_dist='uniform', dz=1, z_max=90, NLAY_min=3, NLAY_max=6, NLAY_deg=6,
RHO_dist='log-uniform', RHO_min=0.1, RHO_max=5000, RHO_mean=100, RHO_std=80, N=100000, save_sparse=True,
RHO_threshold=0.001, **kwargs)`. Docstring first line: "Generate a prior model with layered structure."

Model: per realization a layer count (uniform integer or ceil of a chi-square draw), `n-1` interface depths drawn
uniformly in `[0, z_max)` (no minimum thickness, I:1534), one resistivity per layer; rasterised onto the regular
grid (each interface snaps to the first grid node at or below it, I:1536).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` (0 writes empty datasets (run); a float fails in `randint`) | count | | always | "Number of prior models to generate." |
| `lay_dist` | `'uniform'` | str | `'uniform'`, `'chi2'`; anything else: `UnboundLocalError` on `NLAY` (run) | | | always | "Distribution of the number of layers. Options are 'chi2' and 'uniform'." |
| `dz` | 1 | float | `> 0` (0: `ZeroDivisionError` (run)) | m | | always | "Depth discretization step." Real spacing is `z_max / (nz - 1)`, at most `dz` (run: `dz=4, z_max=90` gives 24 nodes, 3.91 m) |
| `z_max` | 90 | float | `> 0` | m | | always | "Maximum depth in m." Top of the half-space cell |
| `NLAY_min` | 3 | int | `>= 1` (values `< 1` become 1, I:1498) | count | | `lay_dist='uniform'` | "Minimum number of layers." |
| `NLAY_max` | 6 | int | `>= NLAY_min` (smaller becomes `NLAY_min`, I:1495) | count | | `lay_dist='uniform'` | "Maximum number of layers." For chi2 it is overwritten by `max(NLAY)` (I:1512) |
| `NLAY_deg` | 6 | float | `> 0` (`ValueError: df <= 0` (run)); the file name formats it with `%d` | | | `lay_dist='chi2'` | "Degrees of freedom for chi-square distribution. Only applicable if lay_dist is 'chi2'." Layer count = `ceil(chisquare(NLAY_deg))`, mean about `NLAY_deg + 0.5`, unbounded (run: `NLAY_deg=3`, N=50 gave 1 to 11) |
| `RHO_dist` | `'log-uniform'` | str | `'log-uniform'`, `'uniform'`, `'normal'`, `'log-normal'` (section 3) | | | always | "Distribution of resistivity within each layer. Options are 'log-uniform', 'uniform', 'normal', and 'lognormal'." (U1: `'lognormal'` crashes) |
| `RHO_min` | 0.1 | float | `> 0` for log-uniform; `< RHO_max` | Ω·m | | always (clip bound) | "Minimum resistivity value." (U4: also a clip bound) |
| `RHO_max` | 5000 | float | `> RHO_min` | Ω·m | | always (clip bound) | "Maximum resistivity value." |
| `RHO_mean` | 100 | float | `> 0` for log-normal | Ω·m | | `RHO_dist` in normal, log-normal | "Mean resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." (U3: the median for log-normal) |
| `RHO_std` | 80 | float | normal: `>= 0`; log-normal: `>= 1` (B1) | Ω·m (normal); factor (log-normal) | | `RHO_dist` in normal, log-normal | "Standard deviation of resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." (U3) |
| `save_sparse` | True | bool | | | | always | "Whether to save the sparse representation (M2: depth-resistivity pairs) to the HDF5 file." (U9: False moves "Number of layers" to `/M2`) |
| `RHO_threshold` | 0.001 | float | `> 0` sensible; effective lower bound is `max(RHO_min, RHO_threshold)` | Ω·m | | always | "Minimum physical resistivity threshold in Ohm·m. ... clamped to this value." |
| `f_prior_h5` | `''` | str | 2.1 | path | kw | always | "Path to the prior model file in HDF5 format. Default is ''." |
| `showInfo` | 0 | int | 2.1 | | kw | always | "Level of verbosity for output." |
| `progress_callback` | None | callable | 2.1 | | kw | always | not documented |
| `compression` | (`'gzip'`) | str/None | 2.1 | | kw | always | not documented (forwarded to `save_prior_model`) |
| `compression_opts` | (1) | int | 2.1 | | kw | `compression='gzip'` | not documented |

Cross-field: `NLAY_min <= NLAY_max` (`le`; the code silently raises `NLAY_max` instead); `RHO_min < RHO_max` (`lt`);
`RHO_min > 0` when log-uniform (B3); `dz <= z_max` is not required (`z_max < dz` gives 2 nodes) but a `lt` rule
`dz < z_max` is a sensible guard.

Writes: `/M1`, `/M2` (sparse, if `save_sparse`), then Number of layers (`/M3`, or `/M2` without sparse); 2.4.
`/M3` holds the nominal count `n`; two interfaces in one grid cell give fewer distinct layers in `/M1` (run: 3 of 50
rows). Returns the path.

### 4.2 `prior_model_workbench`

Signature: `prior_model_workbench(N=100000, p=2, z1=0, z_max=100, dz=1, lay_dist='uniform', nlayers=0, NLAY_min=3,
NLAY_max=6, NLAY_deg=5, RHO_dist='log-uniform', RHO_min=1, RHO_max=300, RHO_mean=180, RHO_std=80, chi2_deg=100,
RHO_threshold=0.001, **kwargs)`. Docstring: "Generate a prior model with increasingly thick layers."

Model: per realization a layer count `n` (uniform or chi2), layer tops at `z1 + (z_max - z1) * linspace(0, 1, n)**p`
(fixed for a given `n`, I:1939), one resistivity per layer, rasterised onto the regular grid. Loop in Python over N
(slowest generator, section 5).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` | count | | always | "Number of prior models to generate." |
| `p` | 2 | float | `> 0` (0 puts every top at `z_max`); `p > 1` thickening, `p < 1` thinning downwards | | | always | "Power parameter for thickness increase." (docstring says int; floats work) |
| `z1` | 0 | float | `0` only, in practice: `z1 > 0` leaves resistivity **0** above `z1` in `/M1` (run, U5); `< z_max` | m | | always | "Minimum depth value." |
| `z_max` | 100 | float | `> z1` | m | | always | "Maximum depth value." |
| `dz` | 1 | float | `> 0` | m | | always | "Depth discretization step." |
| `lay_dist` | `'uniform'` | str | `'uniform'`, `'chi2'`; else `UnboundLocalError` (run) | | | always | "Distribution of the number of layers. Options are 'chi2' and 'uniform'." |
| `nlayers` | 0 | int | `> 0` sets `NLAY_min = NLAY_max = nlayers` (I:1879); `<= 0` off | count | | `lay_dist='uniform'` (ignored for chi2) | "Number of layers. If greater than 0, sets both NLAY_min and NLAY_max to this value." |
| `NLAY_min` | 3 | int | `>= 1` (corrected, I:1887) | count | | `lay_dist='uniform'` and `nlayers <= 0` (B2) | "Minimum number of layers." |
| `NLAY_max` | 6 | int | `>= NLAY_min` (corrected, I:1883) | count | | same | "Maximum number of layers." |
| `NLAY_deg` | 5 | float | `> 0` | | | `lay_dist='chi2'` | "Degrees of freedom for chi-square distribution. Only applicable if lay_dist is 'chi2'." (run: `NLAY_deg=4` gave 1 to 13 layers) |
| `RHO_dist` | `'log-uniform'` | str | `'log-uniform'`, `'uniform'`, `'normal'`, `'log-normal'`, `'lognormal'`, `'chi2'`; anything else silently log-uniform (I:1951) | | | always | "Distribution of resistivity within each layer. Options are 'log-uniform', 'uniform', 'normal', 'lognormal', and 'chi2'." |
| `RHO_min` | 1 | float | `> 0` for log-uniform; `< RHO_max` | Ω·m | | always (clip) | "Minimum resistivity value." |
| `RHO_max` | 300 | float | `> RHO_min` | Ω·m | | always (clip) | "Maximum resistivity value." |
| `RHO_mean` | 180 | float | `> 0` | Ω·m | | `RHO_dist` in normal, log-normal, lognormal | "Mean resistivity value. Only applicable if RHO_dist is 'normal' or 'lognormal'." |
| `RHO_std` | 80 | float | `>= 0` | Ω·m | | same | "Standard deviation of resistivity value. ..." (log-normal: `sigma = RHO_std/RHO_mean`) |
| `chi2_deg` | 100 | float | `> 0` | Ω·m (mean) | | `RHO_dist='chi2'` | "Degrees of freedom for chi2 distribution. Only applicable if RHO_dist is 'chi2'." |
| `RHO_threshold` | 0.001 | float | `> 0` | Ω·m | | always | as layered |
| `f_prior_h5`, `showInfo`, `progress_callback` | | | 2.1 | | kw | | `f_prior_h5`, `showInfo` documented; callback not |

Not honoured: `compression`, `compression_opts` (U8). Cross-field: `NLAY_min <= NLAY_max`, `RHO_min < RHO_max`,
`z1 < z_max`. Writes `/M1`, `/M2`, `/M3` (2.4); the last layer (top at `z_max`) covers only the bottom node of `/M1`
(run: change points at nodes 12, 45, 100 for 4 layers; U11). Returns the path; the automatic name has no `.h5`
(2.3).

### 4.3 `prior_model_workbench_direct`

Signature: `prior_model_workbench_direct(N=100000, RHO_dist='log-uniform', z1=0, z_max=100, nlayers=0, p=2,
NLAY_min=3, NLAY_max=6, RHO_min=1, RHO_max=300, RHO_mean=180, RHO_std=80, chi2_deg=100, RHO_threshold=0.001,
**kwargs)`. Docstring: "Generate a prior model with increasingly thick layers. All models have the same number of
layers!"

Model: one fixed geometric layer stack (`z1 + (z_max - z1) * linspace(0, 1, nlayers)**p`), i.i.d. resistivity per
layer; `/M1` IS the native stack (no regular grid). Fully vectorised (fastest generator).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` | count | | always | "Number of prior models to generate." |
| `RHO_dist` | `'log-uniform'` | str | `'uniform'`, `'log-uniform'`, `'normal'`, `'log-normal'`, `'chi2'`; else `ValueError` (I:1765) | | | always | "... Options are 'log-uniform', 'uniform', 'normal', 'lognormal', and 'chi2'." (U1: `'lognormal'` raises) |
| `z1` | 0 | float | `>= 0`, `< z_max`; shifts all tops, but the forward reads only thicknesses (2.4) | m | | always | "Minimum depth value." |
| `z_max` | 100 | float | `> z1` | m | | always | "Maximum depth value." Top of the last layer (half-space) |
| `nlayers` | 0 | int | `>= 1`; `< 1` means 30 (I:1736) | count | | always | "Number of layers. Default is 0 (uses 30 if less than 1)." |
| `p` | 2 | float | `> 0` (gallery uses 1.5) | | | always | "Power parameter for thickness increase." |
| `NLAY_min` | 3 | int | **never read** | | | never | "Minimum number of layers." (U7) |
| `NLAY_max` | 6 | int | **never read** | | | never | "Maximum number of layers." (U7) |
| `RHO_min` | 1 | float | `> 0` for log-uniform; `< RHO_max` | Ω·m | | always (clip) | "Minimum resistivity value." |
| `RHO_max` | 300 | float | `> RHO_min` | Ω·m | | always (clip) | "Maximum resistivity value." |
| `RHO_mean` | 180 | float | `> 0` | Ω·m | | normal, log-normal | "Mean resistivity value. ..." |
| `RHO_std` | 80 | float | `>= 0` | Ω·m | | normal, log-normal | "Standard deviation of resistivity value. ..." |
| `chi2_deg` | 100 | float | `> 0`; file name uses `%d` | Ω·m (mean) | | `RHO_dist='chi2'` | "Degrees of freedom for chi2 distribution. ..." |
| `RHO_threshold` | 0.001 | float | `> 0` | Ω·m | | always | as layered |
| `f_prior_h5`, `showInfo`, `progress_callback` | | | 2.1 | | kw | | |

Not honoured: `compression`, `compression_opts`. Writes only `/M1` `(N, nlayers)` with `x` = the geometric tops
(2.4); no sparse, no layer count. Progress: three coarse steps. Returns the path (automatic name broken, 2.3).

### 4.4 `prior_model_smooth`

Signature: `prior_model_smooth(N=100000, regularization='L2', z1=0, z_max=100, dz=1, nlayers=0, p=2,
corr_length=15.0, sigma_logrho=0.25, blocky_scale=0.25, n_jumps_mean=3.0, RHO_dist=None, RHO_ref=100.0, RHO_min=1,
RHO_max=300, RHO_mean=180, RHO_std=80, RHO_threshold=0.001, **kwargs)`. Docstring: "Generate a prior model with a
vertical regularization prior, reproducing the Aarhus Workbench Smooth / Blocky / Sharp 1D model types as sample
ensembles."

Model by `regularization`:

- `'L2'` (Smooth): native stack of `nlayers` geometric layers (as workbench_direct); log-resistivity is a Gaussian
  process with covariance `sigma_logrho**2 * exp(-|z_i - z_j| / corr_length)` about `ln(RHO_ref)` (Cholesky, I:2194).
  With `RHO_dist` `'log-uniform'` / `'uniform'` the per-layer marginal is swapped by a Gaussian copula to
  (log-)uniform on `[RHO_min, RHO_max]`, keeping the correlation (I:2196 to I:2204).
- `'L1'` (Blocky): same stack; log-resistivity is `ln(RHO_ref)` plus a cumulative sum of Laplace increments with
  scale `blocky_scale` (first increment 0, I:2210 to I:2212).
- `'MGS'` (Sharp): `K ~ Poisson(n_jumps_mean)` interfaces (clipped to `nz - 1`), depths uniform in `[z1, z_max]`,
  `K+1` resistivities from `_draw_rho` (I:2234 to I:2264). Loop in Python over N.

`/M1` resamples the native model onto the regular grid `z = linspace(0, z_max, nz)` (L2/L1: each node takes the
native layer whose top is at or above it, I:2220).

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `N` | 100000 | int | `>= 1` | count | | always | "Number of prior models to generate." |
| `regularization` | `'L2'` | str | `'L2'`, `'L1'`, `'MGS'`; else `ValueError` (I:2162) | | | always | "Vertical prior type: 'L2' (default), 'L1' or 'MGS'." |
| `z1` | 0 | float | `>= 0`, `< z_max` (`z1 > z_max` runs and gives nonsense (run), U22) | m | | always | "Top depth of the native layer stack." (MGS: lower bound of interface depths) |
| `z_max` | 100 | float | `> z1` | m | | always | "Maximum depth value." |
| `dz` | 1 | float | `> 0` | m | | always | "Thickness of the regular /M1 output grid." |
| `nlayers` | 0 | int | `>= 1`; `< 1` means 30 (I:2176) | count | | L2, L1 | "Number of layers in the native geometric stack (L2 / L1). Default is 0 (uses 30). Ignored for regularization='MGS'." |
| `p` | 2 | float | `> 0` | | | L2, L1 | "Power parameter for the geometric thickness increase (L2 / L1)." |
| `corr_length` | 15.0 | float or None | any; `<= 0` or None means i.i.d. layers (I:2189) | m | | L2 | "Vertical correlation length (m) ... `<= 0` gives uncorrelated (i.i.d.) layers." |
| `sigma_logrho` | 0.25 | float | `>= 0` (0 runs: constant `RHO_ref`) | ln(Ω·m) | | L2 and `RHO_dist` not in (log-uniform, uniform) | "Prior standard deviation of log-resistivity (natural log). Analogous to the Workbench BetaV ..." (U21: no effect with the copula) |
| `blocky_scale` | 0.25 | float | `>= 0` | ln(Ω·m) | | L1 | "Laplace scale of the per-interface log-resistivity increment. Only used for regularization='L1'." |
| `n_jumps_mean` | 3.0 | float | `>= 0` (`ValueError: lam < 0` (run)) | count | | MGS | "Poisson mean number of sharp interfaces. Only used for regularization='MGS'." |
| `RHO_dist` | None | str or None | L2: section 3 (open set; offer `'lognormal'`, `'log-uniform'`, `'uniform'`); MGS: `'log-uniform'`, `'uniform'`, `'normal'`, `'log-normal'`, `'lognormal'` (else `ValueError`); L1: ignored | | | L2, MGS | "Per-layer / per-segment resistivity marginal. None (default) uses each branch's native form ..." |
| `RHO_ref` | 100.0 | float | `> 0` | Ω·m | | L2 with log-space GP; L1 | "Reference resistivity used as the process mean (in log space) for the L2 and L1 priors." (the median, not the mean) |
| `RHO_min` | 1 | float | `> 0` for log-uniform; `< RHO_max` | Ω·m | | always (clip; marginal bound for copula and MGS uniform draws) | "Hard resistivity clip bounds in Ohm.m." |
| `RHO_max` | 300 | float | `> RHO_min` | Ω·m | | always | same |
| `RHO_mean` | 180 | float | `> 0` | Ω·m | | MGS and `RHO_dist` in normal, log-normal, lognormal | "Parameters for 'normal' / 'lognormal' inter-jump draws (MGS)." |
| `RHO_std` | 80 | float | `>= 0` | Ω·m | | same | same |
| `RHO_threshold` | 0.001 | float | `> 0` | Ω·m | | always | "Minimum physical resistivity threshold in Ohm.m applied before clipping." |
| `f_prior_h5` | `''` | str | 2.1 | path | kw | always | "Output path. Default is '' (auto-generated from the parameters)." |
| `showInfo` | 0 | int | 2.1 | | kw | always | "Verbosity level." |
| `progress_callback`, `compression`, `compression_opts` | | | 2.1 | | kw | always | not documented |

Effective parameters per branch (the "When" column as a matrix; `x` = has an effect):

| Parameter | L2, `RHO_dist` None / lognormal / normal | L2, log-uniform / uniform (copula) | L1 (blocky) | MGS (sharp) |
|-----------|----|----|----|----|
| `nlayers`, `p` | x | x | x | |
| `corr_length` | x | x | | |
| `sigma_logrho` | x | | | |
| `RHO_ref` | x | | x | |
| `blocky_scale` | | | x | |
| `n_jumps_mean` | | | | x |
| `RHO_dist` | x | x | | x |
| `RHO_mean`, `RHO_std` | | | | normal / log-normal only |
| `RHO_min`, `RHO_max`, `RHO_threshold`, `N`, `z1`, `z_max`, `dz` | x | x | x | x |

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
- Effective parameters: blocky = column L1 of the matrix above (11 + 2.1); sharp = column MGS (11 + 2.1). The rest
  is silently ignored.

### 4.7 Helpers

| Helper | Signature | User options it carries | Notes |
|--------|-----------|-------------------------|-------|
| `_draw_rho` (I:2033) | `(RHO_dist, size, RHO_min, RHO_max, RHO_mean, RHO_std)` | `RHO_dist` and the four RHO values, from `prior_model_smooth` (MGS only) | Accepts `'uniform'`, `'log-uniform'`, `'normal'`, `'log-normal'`, `'lognormal'`; else `ValueError`. Docstring says it "mirrors the distribution ladder used by prior_model_workbench_direct", but direct rejects `'lognormal'` and accepts `'chi2'`. |
| `_clip_rho` (I:2027) | `(rho, RHO_threshold, RHO_min, RHO_max)` | the clip bounds | `max(rho, thr)` then `clip(max(RHO_min, thr), RHO_max)`; the same two lines are inlined in layered, workbench, direct. |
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
`RHO_mean > 0`, `RHO_std >= 0`, `RHO_threshold > 0`, `compression_opts` 1 to 9. `RHO_min > 0` is required only for
log-uniform draws; making it unconditional is stricter than the library (uniform allows 0) but harmless.

Visibility (`x-visible-if`), one condition each when the specs follow B2:

| Field | layered | workbench | direct | smooth (L2) | blocky | sharp |
|-------|---------|-----------|--------|-------------|--------|-------|
| `NLAY_min`, `NLAY_max` | `lay_dist in [uniform]` | `lay_dist in [uniform]` | do not expose | | | |
| `NLAY_deg` | `lay_dist in [chi2]` | `lay_dist in [chi2]` | | | | |
| `RHO_mean`, `RHO_std` | `RHO_dist in [normal]` (B1 drops log-normal) | `RHO_dist in [normal, log-normal]` | `RHO_dist in [normal, log-normal]` | do not expose | do not expose | `RHO_dist in [normal, log-normal]` |
| `chi2_deg` | | `RHO_dist in [chi2]` | `RHO_dist in [chi2]` | | | |
| `sigma_logrho`, `RHO_ref` | | | | `RHO_dist in [lognormal]` | `RHO_ref` always | |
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
  process centre, not a bound.
- **Enum strings are the code's spellings, per function** (section 3). The design's "visible if `normal`/`lognormal`"
  must be `'log-normal'` for layered and workbench_direct (`'lognormal'` crashes them, U1); workbench and sharp accept
  both, so offer only `'log-normal'` there too, for one vocabulary. Smooth L2 is the exception: offer `'lognormal'`
  (the docstring's default name for the log-space GP), `'log-uniform'`, `'uniform'`, and not `'normal'` (same as
  `'lognormal'`, misleading, U2).
- **`RHO_dist=None` (smooth, sharp).** Render with `x-nullable` ("Library default"), or set the spec default to the
  branch's native value (`'lognormal'` for smooth, `'log-uniform'` for sharp), which gives the same result (I:2170,
  I:2171). The second is simpler and keeps `x-visible-if` on `RHO_dist` working.
- **Sentinels (design §2).** `nlayers = 0` means 30 in workbench_direct AND in the smooth family (I:1736, I:2176);
  only in workbench it means "use `NLAY_min` / `NLAY_max`" (I:1879). The design's hint text must say which.
- **Silent corrections (design §2).** Complete list: layered and workbench raise `NLAY_max` to `NLAY_min` and lift
  `NLAY_min` to 1 (I:1495, I:1498, I:1883, I:1887); workbench_direct and smooth replace `nlayers < 1` by 30;
  layered/workbench chi2 overwrite `NLAY_max` with the largest draw (I:1512, I:1897); every generator clips resistivity
  to `[max(RHO_min, RHO_threshold), RHO_max]` (section 3); MGS clips the jump count to `nz - 1` (I:2235);
  `save_prior_model` turns `compression=False` into None and drops `compression_opts` for lzf (IO:260, IO:264).
- **Preview at N = 1000 (design §3).** Fine for all six. With `lay_dist='chi2'` and for sharp, the width of the sparse
  model (`/M2`) depends on the largest draw, so the preview's facts line can differ from the run's.
- **Progress units (design §5).** "Percent" (total 100) for workbench_direct, smooth L2, blocky; realizations
  (total N) for layered and workbench; sharp switches from percent to realizations and back (U16).
- **Estimate from the preview (design §5).** Linear in N holds (section 5), but the fixed costs (import, scipy for
  the copula, about 1 s) dominate at N = 1000; subtract a baseline or the estimate overshoots.
- **Default name (design §5)** `PRIOR_<generator>_N<N>.h5`: fine; the library's automatic names (2.3) are never used.

Which generators to surface: upstream's own frontend (`frontend/pages/prior.py` at the pin) shows `layered` and
`smooth` / `blocky` / `sharp`, and says `workbench` / `workbench_direct` "stay in the core module for reference but are
no longer surfaced ... the smooth/blocky/sharp generators supersede them". Suggest the same order: layered first,
then smooth, blocky, sharp; workbench and workbench_direct last (U5 and U6 make both risky to expose as they are).

## 7. Gallery and example presets

Calls at the pin, extracted with an AST walk. Gallery = `examples/gallery/` (in the snapshot); "examples" = other
scripts under `examples/`. Values in brackets are the script's variables.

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

`90_other/integrate_priors.py` (gallery; `N = 10,000`, `z_max = 90`, `dz = 1`, `RHO_min = 1`, `RHO_max = 500`), one
preset per generator:

| Line | Call |
|------|------|
| 75 | `prior_model_layered(lay_dist='uniform', NLAY_min=3, NLAY_max=6, RHO_dist='log-uniform', save_sparse=False)` |
| 92 | `prior_model_layered(lay_dist='chi2', NLAY_min=3, NLAY_max=8, NLAY_deg=5, RHO_dist='uniform')` (NLAY_min/max unused with chi2) |
| 109 | `prior_model_layered(lay_dist='uniform', NLAY_min=4, NLAY_max=7, RHO_dist='normal', RHO_MEAN=100, RHO_std=50)` (`RHO_MEAN` is a typo, swallowed; `RHO_mean` stays 100 by coincidence; RHO bounds 0.1 to 5000) |
| 136 | `prior_model_workbench(z1=0, lay_dist='uniform', NLAY_min=3, NLAY_max=6, RHO_dist='log-uniform')` |
| 153 | `prior_model_workbench(p=3, z1=0, lay_dist='chi2', NLAY_deg=4, NLAY_min=2, NLAY_max=5, RHO_dist='log-uniform')` (NLAY_min/max unused) |
| 173 | `prior_model_workbench(p=2, z1=0, lay_dist='uniform', NLAY_min=3, NLAY_max=5, RHO_dist='lognormal', RHO_mean=100, RHO_std=60)` (bounds default 1 to 300) |
| 202 | `prior_model_workbench_direct(nlayers=4, p=2, z1=0, RHO_dist='log-uniform')` |
| 217 | `prior_model_workbench_direct(nlayers=6, p=2, z1=0, RHO_dist='chi2', chi2_deg=50)` (bounds default 1 to 300) |
| 231 | `prior_model_workbench_direct(nlayers=10, p=1.5, z1=0, RHO_dist='log-uniform')` |
| 262 | `prior_model_smooth(nlayers=30, z1=0, corr_length=15.0, sigma_logrho=0.25, RHO_ref=100.0)` |
| 279 | `prior_model_blocky(nlayers=30, z1=0, blocky_scale=0.3, RHO_ref=100.0)` |
| 295 | `prior_model_sharp(z1=0, n_jumps_mean=3.0, RHO_dist='log-uniform')` |

Inside the library: `timing_compute` calls `prior_model_layered(lay_dist='chi2', NLAY_deg=5, z_max=50,
RHO_dist='log-uniform', RHO_min=1, RHO_max=800)` (I:3519) and, in a dead branch, `prior_model_workbench(z_max=30,
nlayers=20, rho_min=..., rho_max=...)` (I:3524; lowercase keys, swallowed). Upstream's frontend calls all six from
`frontend/services/worker.py:115` to `:120`; its form defaults differ from the signatures (layered `RHO_max` 100,
not 5000).

## 8. Upstream notes (drafts, not filed)

Text for one upstream issue ("generic prior generators: validation, docstrings, output layout"), to be filed by the
owner if wanted. Line numbers: upstream `df8eda6`. Each item was checked by reading the code; "(run)" items were
also reproduced.

- **U1 Spelling `'lognormal'` vs `'log-normal'`.** The docstrings of `prior_model_layered` (I:1446) and
  `prior_model_workbench_direct` (I:1681) list `'lognormal'`; the code accepts only `'log-normal'` (I:1543,
  I:1756). Layered then fails with `UnboundLocalError: ... 'rho_all'` (run), direct with `ValueError`. Workbench
  and `_draw_rho` accept both. Ask: accept both everywhere.
- **U2 Unvalidated choices.** Unknown `lay_dist` gives `UnboundLocalError` on `NLAY` (layered I:1502, workbench
  I:1892) (run); unknown `RHO_dist` is silently log-uniform in workbench (I:1951) and the log-space GP in smooth L2
  (I:2205), including `'normal'` (not a normal law) and `'chi2'` (run). Ask: `ValueError` listing the valid values.
- **U3 Log-normal means two things.** Layered uses `sigma = ln(RHO_std)` (I:1544): `RHO_std < 1` raises `sigma < 0`
  (run), the default 80 gives sigma 4.38 and, after clipping, 25 % of the values on the bounds (run). The others use
  `sigma = RHO_std / RHO_mean` (I:1757, I:1948, I:2046). In both, `RHO_mean` is the median, not the mean the
  docstrings name. Ask: one definition, documented.
- **U4 RHO_min / RHO_max always clip.** All generators clip every draw to `[max(RHO_min, RHO_threshold), RHO_max]`,
  also normal, log-normal and chi2, which piles mass on the bounds (run). `RHO_min > RHO_max` gives a constant
  prior (run); `RHO_min <= 0` with log-uniform raises `OverflowError: Range exceeds valid bounds` (run). Ask:
  validate; document clipping (or truncate by redrawing).
- **U5 Workbench `z1 > 0` writes zero resistivity.** `M_rho` starts as zeros and is filled only where
  `z >= z_single[j]` (I:1921, I:1963 to I:1965); nodes above `z1` stay 0 (run), below `RHO_threshold`.
- **U6 Automatic names.** Workbench: no `.h5`, typo `PROPR_WB_...` (I:1903, I:1906) (run). Direct: `'_R1_300.h5'`
  (formats the empty `f_prior_h5` into the name, I:1747) (run). No name encodes `z_max`, `dz` or the bounds, smooth L2
  not `RHO_dist`; with `delete_if_exist=True` a second run silently deletes the first file (run).
- **U7 Dead parameters.** `prior_model_workbench_direct` takes and documents `NLAY_min`, `NLAY_max` but never reads
  them.
- **U8 Compression only partly forwarded.** Layered and smooth forward `compression` / `compression_opts`; workbench
  and direct do not (run: lzf ignored). None of the four docstrings mention them.
- **U9 The model index depends on `save_sparse`.** Layered with `save_sparse=False` writes "Number of layers" to
  `/M2` instead of `/M3` (I:1648) (run). Ask: fixed indices, or a documented lookup by `name`.
- **U10 `/M2` layouts differ and are undocumented.** Layered: interfaces then resistivities, row-packed; workbench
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
- **U19 Typos swallowed by `**kwargs`.** `integrate_priors.py:109` passes `RHO_MEAN=100`; `timing_compute` (I:3524)
  passes `rho_min`, `rho_max`. Ask: reject unknown keys (the option registry ask, PLAN §9 item 1, would fix this).
- **U20 Wrappers hide the signature.** `prior_model_blocky(**kwargs)` and `prior_model_sharp(**kwargs)` expose no
  options to `inspect` or IDEs, and `regularization` can be overridden (`prior_model_blocky(regularization='MGS')`
  makes a sharp prior, run). Ask: explicit signatures.
- **U21 Smooth L2 copula ignores `sigma_logrho` and `RHO_ref`.** With `RHO_dist` log-uniform / uniform,
  `q = Phi(u / sigma_logrho)` (I:2200) cancels `sigma_logrho`, and `RHO_ref` is unused; the docstring does not say so.
- **U22 Depth order not checked.** Smooth with `z1 > z_max` builds a reversed stack and a constant `/M1` (run); MGS
  draws interfaces in `uniform(z1, z_max)` with `high < low` (run). Ask: `ValueError` unless `0 <= z1 < z_max`.
- **U23 Upstream frontend.** `frontend/pages/prior.py` offers `'lognormal'` for layered (crashes, U1), defaults
  layered `RHO_max` to 100 (signature 5000), and shows `nlayers` and `p` on the sharp form, which MGS ignores.
