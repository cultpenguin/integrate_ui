# Rejection sampler: parameter inventory

Status: source of truth for the `inversion` module's rejection-sampling ModuleSpec (core-dev) and form design
(ux-architect), ROADMAP Phase 4 (owner order: the rejection sampler after the generic prior). Written by
`parity-scout`, 2026-11-11.

Scope: `integrate_rejection` and every function it calls that carries a user option. Listed only (no inventory):
`compute_hypothesis_probability`, `integrate_rejection_em_height`, `em_height_bins` (section 4.9).

| Function | Code (R = `integrate/integrate_rejection.py`, RJ = `integrate/integrate_rejection_jax.py`, I = `integrate/integrate.py`, IO = `integrate/integrate_io.py`, CLI = `integrate/integrate_rejection_cli.py`) |
|----------|-------------------------------------------------------------------|
| `integrate_rejection` | R:32 to R:566 |
| temperature helpers | `_resolve_per_type` R:1026, `_resolve_temperature` R:1068, `_autoT_tag` R:1088, `_temper_sample_stats` R:1120, `logl_T_est` I:124 |
| numpy backend | serial: `integrate_rejection_range` R:1235 to R:1626; parallel: `integrate_posterior_main` R:1630 to R:1786, `integrate_posterior_chunk` R:1790 to R:1871, `create_shared_memory` / `reconstruct_shared_arrays` / `cleanup_shared_memory` R:2416 to R:2558 |
| jax backend | `integrate_rejection_range_jax` RJ:308 to RJ:680, `_auto_Nbatch` RJ:270 |
| likelihoods | `likelihood_gaussian_diagonal` R:1905, `likelihood_gaussian_full` R:2058, `likelihood_multinomial` R:2174, `select_subset_for_inversion` R:1874 |
| readers | `load_data` IO:603, `load_prior_data` IO:373, `get_number_of_datasets` IO:1854 |
| run afterwards by default | `integrate_posterior_stats` I:476 |
| CLI | CLI:1 to CLI:262, console script `integrate_rejection` (`pyproject.toml` `[project.scripts]`) |

`integrate_rejection` and `integrate_posterior_stats` are top-level exports (`integrate/__init__.py` lines 5 and 24),
so `x-source` takes the short form `integrate.integrate_rejection(<arg>)` (ADR-0006).

## How this was verified

- Pin: `integrate_module` `df8eda6f0745375d0f4d4e532fa34d0f1be927c7`, library 1.0.2 (`docs/parity/UPSTREAM.md`). The
  `integrate/` folder of the `../integrate_module` checkout is identical to that commit (`git diff --stat df8eda6 --
  integrate` is empty). Under `examples/` the working tree differs from the commit in one line
  (`85_rawmaterial/integrate_rawmaterial_daugaard.py:76`, the prior size `N`), which no call below depends on; that
  file's call was read from the commit.
- Code: every default, branch, `kwargs.get` / `kwargs.pop` read and every callee was read in the line ranges above.
  The snapshot (`docs/parity/api_snapshot.json`) agrees on the signature and on `kwargs_keys` (`N_chunks`, `N_cpu`,
  `Nbatch`, `Nproc`, `dtype`, `normalize_likelihood`, `post_dir`, `showInfo`, `updatePostStat`); it cannot see the
  keys that `**kwargs` carries on into `integrate_rejection_range`, `integrate_rejection_range_jax` and
  `integrate_posterior_stats` (section 4.2).
- Behaviour: probe scripts ran the installed library in fresh interpreters, in a scratch folder outside both
  repositories, on slices of the example files of `../integrate_module/examples`: PRIOR (prior data) of 10,000 and
  100,000 realizations cut from `PRIOR_DATA_anemone_N1000000.h5` (`/D1` 37 gates TDEM float64, `/D2` altitude, `/M1`
  to `/M4`), the full 1,000,000-realization file read-only, and DATA of 200 and 2,000 soundings cut from `DATA.h5`
  (`/D1` 37 gates, `/D2` altitude, both `gaussian` with `d_std`), plus a 200-sounding copy with a 3-D `Cd` instead of
  `d_std` and one where all 200 soundings are identical. Python 3.13, numpy 2.5.4, h5py 3.16.0, jax 0.12.0.1 (CPU
  device only), one 16-core Linux machine with 61 GB RAM, `REJECTION_BACKEND=jax` in the environment unless stated.
  Statements marked "(run)" were observed; the rest were read from code.
- Gallery calls were extracted with an AST walk over all `.py` files under `examples/`, `integrate/` and `frontend/`,
  so calls spanning several lines are complete.

## 1. Blockers and decisions needed before a form can be built

| ID | What | Why it blocks | Proposed resolution (needs an owner) |
|----|------|---------------|--------------------------------------|
| R-B1 | The two input files depend on each other | `f_prior_h5` must be a PRIOR that holds prior DATA `/D{k}` for every `id_prior` of the used data types (else `KeyError` in `load_prior_data`), with as many columns as the observed `/D{id}/d_obs`; ADR-0006's `x-file` has roles `DATA \| PRIOR \| POST \| FIGURE` and no "PRIOR with prior data" role, and rules compare numbers of one form, not files. | ADR-0006 amendment: a file role `PRIOR_DATA` (a PRIOR with at least one `/D{k}`), and a server-side check in `POST /api/modules/{id}/validate` that pairs every used `/D{id}` with its prior `/D{id_prior}` (exists, same number of columns, noise model known). The picker lists only matching pairs. |
| R-B2 | Options that are lists whose length depends on another field | `id_use` (which data types), and `autoT` / `T_base` per data type (a list in `id_use` order or a dict `{data_id: value}`, R:1026); `id_prior` override (int or dict). ADR-0006 has `multi-choice` with a fixed `enum`, not one filled from the chosen DATA file, and no per-item table. | v1: `id_use` as a multi-choice whose items come from the chosen DATA file (a dynamic `enum`, ADR amendment), `autoT` / `T_base` scalar only (legacy mode, R:1193), no `id_prior` override. Per-data-type temperatures (the Daugaard borehole case, section 7) as a later custom widget "Temperature per data type". |
| R-B3 | `ip_range` is a sounding selection, not a typed value | A list of sounding indices (R:360); the CLI and upstream's frontend take it as text. AGENT.md rule 6: one selection model. | App field (`x-app`) "Soundings: all \| current selection (n)" that the server turns into `ip_range` from the shared selection (`soundings` or `region`); never a text field. Note R-U9: soundings outside `ip_range` get random `i_use` rows, so a partial run needs the UI to read `T` (NaN) as "not inverted". |
| R-B4 | Reproducibility with a seed depends on the backend and on parallelism | No `seed` argument; `np.random.seed(s)` before the call reproduces a run only for: the numpy serial path (`Ncpu=1`), the numpy parallel path when every pool worker gets exactly one chunk (`Nchunks = Ncpu`, the default without a callback), and jax only if jax is imported before the seed (section 2.5) (run). With a `progress_callback` the numpy parallel path uses `4 * Ncpu` chunks and is NOT reproducible (run: 188 of 200 rows equal). The result also changes with `Ncpu` (run). | Owner: the worker always (a) imports `jax` before seeding when the backend is jax, (b) passes `Nchunks = Ncpu` explicitly when it passes a callback, (c) records `Ncpu`, `Nchunks`, backend and seed in the provenance (ADR-0014), and the help text says that the same seed reproduces a run only with the same `Ncpu` and backend. With (b) a seeded run with a callback was repeatable and equal to the run without one (run); the price is coarse progress (one update per worker). Upstream ask R-U1. |
| R-B5 | Correlated random numbers across parallel chunks | Fork-started pool workers inherit the same numpy RNG state, so the n-th sounding of every chunk draws its posterior samples with the same random numbers (run: 200 identical soundings gave 50 distinct `i_use` rows with `Ncpu=4`, 200 with `Ncpu=1` or jax). Per-sounding posteriors are right; joint use across soundings (realization-wise sums, e.g. region volumes or coherent areas in the decision module) inherits a spurious correlation. | Owner: decide whether the UI's default is the numpy parallel path (fast, correlated) or jax / serial (independent). Upstream bug R-U2 (seed each chunk from a `SeedSequence`). |
| R-B6 | Writing a POST into the project | ADR-0014 lets a module run add one file to the project root through `.integrate-ui-staging/<job>/`. The POST stores the input paths exactly as passed (`f5_prior`, `f5_data`, R:544, R:545), the explore resolver reads them relative to the POST's folder, and `integrate_posterior_stats` (run inside the call) opens them relative to the working directory (I:586 to I:598, I:688). | Extend ADR-0014 to the inversion: the worker passes the project-relative names (`PRIOR.h5`, `DATA.h5`) and runs in a private folder where those names are symlinks to the project files (the pattern of `adapter/query_worker.py`), with `f_post_h5` the staging path. Then the attributes are portable and the statistics step finds the files. |
| R-B7 | Cancel leaves shared memory behind | The numpy parallel path copies the prior data into POSIX shared memory (`/dev/shm`, RAM-backed; `create_shared_memory` R:2416) and unlinks it only in a `finally` (R:1740). The jobs cancel with `os.killpg(pid, SIGKILL)` (`jobs/module_jobs.py:175`), which skips the `finally` and kills the resource tracker too: every cancelled parallel run leaves the whole prior data in `/dev/shm` until reboot (run, 2.2; about 300 MB for the 1,000,000-realization example). | Options for core-dev (none tested): (a) cancel with SIGTERM first and a worker handler that raises `KeyboardInterrupt`, so the `finally` runs, then SIGKILL after a grace period; (b) the worker records the `psm_*` names that appear while it runs (racy with parallel jobs); (c) use the serial or jax path for cancellable runs. Upstream ask R-U3 (a cancel hook). |

Not blockers, but the spec must handle them: unknown keyword arguments are swallowed silently (run: `foo=1`); the
documented `progress_callback(current, total, info)` crashes the jax backend (section 4.6); a missing or misspelt
`REJECTION_BACKEND` value silently means numpy (section 2.1); the default `f_data_h5` is a leftover file name
(`'DAUGAAD_AVG_inout.h5'`), so the spec must always pass both files.

## 2. Conventions

### 2.1 How the backend is chosen

`backend` IS an explicit argument (signature, R:50); `REJECTION_BACKEND` is only its fallback:

```python
if backend is None:
    backend = os.environ.get('REJECTION_BACKEND', 'numpy')   # R:208, R:209
...
if backend == 'jax':      # R:423: jax
elif parallel:            # R:445: numpy, multiprocessing pool
else:                     # R:486: numpy, serial (also when Ncpu == 1, R:367)
```

| `backend=` | `REJECTION_BACKEND` | Result (run) |
|------------|---------------------|--------------|
| `None` (default) | `jax` | jax (and jax is imported in the process) |
| `'numpy'` | `jax` | numpy; jax not imported. The argument always wins. |
| `None` | `JAX` (upper case) | numpy, silently (exact string compare) |
| `None` | empty or unset | numpy |
| `'foo'` | any | numpy, silently (no validation) |

- jax is a hard dependency of the library at the pin (`pyproject.toml` `dependencies`), although the docstring says
  "JAX must be installed separately" (R:158). `import integrate` does not import jax (run); the first `backend='jax'`
  call does (R:424), and the module `integrate_rejection_jax` creates `~/.cache/jax_xla_gpu` at import (RJ:76, RJ:77).
- The jax backend runs on the first jax device: on a CPU device the per-sounding sampling is done with numpy
  (`_temper_sample_stats`, RJ:640 to RJ:668); on a GPU everything runs on the device with jax PRNG keys (RJ:486,
  RJ:600). Only the CPU path was run here.
- `parallel`, `Ncpu`, `Nchunks` and `dtype` are ignored by the jax backend; `Nbatch` (kwargs) is read only by it.
- The worker must pass `backend` explicitly (`'numpy'` or `'jax'`) and never rely on the server's environment.

### 2.2 Worker contract

- Run in a fresh interpreter (`subprocess`, as the jobs do), never in a `multiprocessing` child: the call starts with
  `if multiprocessing.current_process().name != 'MainProcess': return None` (R:201) and then writes nothing and
  returns `None` without a message (run, fork and spawn). Section 8, R-U8 (a qa finding).
- Pass `f_prior_h5`, `f_data_h5`, `f_post_h5` and `backend` always (R-B6, 2.1). Pass `showInfo=-1`: at the default 0
  the call prints a timing line to stdout (`if (showInfo>-1)`, R:517), and `integrate_posterior_stats` draws tqdm bars
  on stderr (run). Even at `showInfo=-1` the numpy parallel path draws one tqdm bar per pool worker on stderr, because
  `showInfo` and `console_progress` are not forwarded to the chunks (R:1722, R:1345) (run).
- Pass a `progress_callback` with the signature `(current, total, info=None)`: the numpy paths call it with three
  arguments, the jax backend with two (section 4.6).
- Seed: `np.random.seed(seed)` immediately before the call; for jax, `import jax` before seeding (2.5).
- Never pass a key that is not in the spec (unknown keys are swallowed, and some forwarded keys change the
  statistics step, 4.2).
- Cancel: no cancel hook. Killing the process group stops the run; what it leaves behind is in the table below (run,
  numpy parallel `Ncpu=4`, 100,000 prior realizations, 2,000 soundings, killed about 1 s in):

| Kill | Shared memory segments left in `/dev/shm` | Processes left |
|------|-------------------------------------------|----------------|
| `os.killpg(pid, SIGKILL)` (what `jobs/module_jobs.py` does) | 2 segments, 29.6 MB and 0.4 MB (the prior's `/D1`, `/D2`), until reboot or a manual `unlink` | none |
| `os.kill(pid, SIGKILL)` (main process only) | the same 2 segments | 5 (4 pool workers and the resource tracker) still alive after 3 s |

  A killed run leaves no POST (the file is created only at the end, R:529).

### 2.3 Automatic output name (`f_post_h5=''`)

`os.path.join(post_dir, 'POST_%s_Nu%d_%s.h5' % (prior_stem, N_use, _autoT_tag(autoT)))` (R:265 to R:270), with
`post_dir` from kwargs, default `os.getcwd()` at call time (R:218). `N_use` is the requested value before it is
clamped to the prior size (R:353), so the default gives `Nu100000000000`. `_autoT_tag` (R:1088) gives `aT1` for a
scalar, `aT1-0` for a list, `aTd1-0` for a dict. Run: `POST_PRIOR_10000_Nu100000000000_aT1.h5` in the working
directory for a PRIOR `PRIOR_10000.h5`; with `autoT=[1, 0], N_use=5000, post_dir=<dir>`:
`<dir>/POST_PRIOR_10000_Nu5000_aT1-0.h5`, and `post_dir` must exist (else `FileNotFoundError` at the end, after all
the sampling). The name encodes neither the DATA file nor `id_use` nor `ip_range`: two runs on different DATA files
with the same PRIOR get the same name. An existing file
at the path is overwritten without a warning at `showInfo <= 0` (`h5py.File(f_post_h5, 'w')`, R:529; the message
needs `showInfo > 0`, R:273). The worker never uses the automatic name.

### 2.4 What is written to POST.h5

Written by `integrate_rejection` (R:529 to R:550), shapes for `Ndp` soundings in the DATA file (all of them, also
with `ip_range`), `Ndt = len(id_use)`, `nr` posterior samples (run):

| Dataset | Shape, type | Meaning |
|---------|-------------|---------|
| `/i_use` | `(Ndp, nr)` int64 | index of each posterior sample in the PRIOR (row of `/M*` and `/D*`), already mapped through the `N_use` subset (R:1588). Rows outside `ip_range` are random prior indices (R:384, R-U9). |
| `/T` | `(Ndp,)` float64 | annealing temperature; per-type mode: the largest `T_i`. NaN outside `ip_range`; `inf` set to NaN (R:508). |
| `/T_all` | `(Ndp, Ndt)` | temperature per data type, column k = `/D{id_use[k]}` |
| `/EV` | `(Ndp,)` | log-evidence of all used data types, from the untempered summed log-likelihood (`_logmeanexp`, R:1230) |
| `/EV_all` | `(Ndp, Ndt)` | log-evidence of each data type alone |
| `/EV_post`, `/EV_post_mean` | `(Ndp,)` | always NaN (R:1592 to R:1601, "BUG !!!"; R-U10) |
| `/CHI2` | `(Ndp,)` | combined reduced chi-squared of the posterior samples (`_combined_chi2`, R:1103) |
| `/CHI2_all` | `(Ndp, Ndt)` | reduced chi-squared per data type |
| `/N_UNIQUE` | `(Ndp,)` | number of distinct prior realizations among the `nr` samples (rewritten by the statistics step) |

Root attributes (run): `date_start`, `date_end` (str), `inv_time` (s), `f5_prior`, `f5_data` (the paths exactly as
passed), `N_use` (after clamping), `id_use` (int64 array), `autoT`, `T_base` (float arrays, one value per data type),
`per_type_T` (0/1). Not recorded: `nr` (only as the width of `i_use`), `ip_range`, `id_prior` override, `backend`,
`Ncpu` / `Nchunks`, `normalize_likelihood`, `dtype`, `use_N_best`, `T_N_above`, `T_P_acc_level`, the seed, the library
version (R-U11).

Posterior statistics: with `updatePostStat=True` (the default, R:213) the call runs
`integrate_posterior_stats(f_post_h5, ip_range=ip_range, **kwargs)` at the end (R:556 to R:559). It adds, per model
`/M{k}` of the PRIOR: continuous `Mean`, `LogMean`, `Median`, `Std`, `LogStd`, `HarmonicMean` `(Ndp, nm)` float32;
discrete `Mode`, `Entropy` `(Ndp, nm)` and `P` `(Ndp, nclass, nm)`; and copies `/UTMX`, `/UTMY`, `/LINE`,
`/ELEVATION` from the DATA file (run). Rows outside `ip_range` are NaN. So a separate call is needed only after
`updatePostStat=False`. The statistics step uses `os.cpu_count()` threads regardless of `Ncpu` (it reads `Ncpu` only
from `kwargs`, I:575, and `Ncpu` is a named argument of `integrate_rejection`).

### 2.5 Return value, determinism, errors

- Returns `f_post_h5` as used (relative if a relative or automatic name was used), or `None` in a non-main process.
- Random draws, all from numpy's legacy global state: the `N_use` subset (`np.random.choice(N, N_use,
  replace=False)`, IO:448, only when `N_use < N`), the initial `i_use` (R:384), the chunk shuffle (numpy parallel,
  R:457), one `np.random.choice(N, nr, p=P_acc)` per sounding (R:1207), and on a GPU the jax key seed (RJ:486).
- Reproducibility under `np.random.seed(42)` before the call, two fresh processes each, 10,000 realizations, 200
  soundings, `nr=100` (run):

| Path | Same `i_use` in both processes |
|------|--------------------------------|
| numpy serial (`Ncpu=1`) | yes |
| numpy parallel, `Ncpu=4` or default (8), no callback (`Nchunks = Ncpu`, `Pool.map`) | yes (Linux, fork) |
| numpy parallel, `Ncpu=4`, with a callback (`Nchunks = 4 * Ncpu`, `imap_unordered`, R:451) | **no** (188 of 200 rows) |
| numpy parallel, `Ncpu=4`, with a callback and `Nchunks=4` passed | yes (three processes), and equal to the run without a callback |
| jax (CPU), fresh process each (jax imported inside the call) | yes |
| jax, two calls in ONE process, seed before each | **no**: the first call imports jax, which draws 5 numbers (below) |
| jax, `import jax` before the seed, two calls in one process | yes, and equal to the second call above |
| numpy serial vs parallel `Ncpu=4` vs `Ncpu=8` | three different results |

- jax and the seed (a qa finding, R-U12): `jax/_src/clusters/k8s_cluster.py:36` (jax 0.12.0.1) has a default argument
  `wait=np.logspace(-1, 1, 5) * np.random.rand(5)`, evaluated at import. `np.random.seed(0); import jax;
  np.random.rand()` returns the 6th number of the seed-0 stream (run). `integrate_rejection` imports jax at R:424,
  after the `N_use` subset and the initial `i_use` were drawn and before the sampling, so a seeded jax run depends on
  whether jax was already imported in the process. Fresh interpreters (the job runner) make it stable; a worker
  should still `import jax` before seeding, so that the result does not depend on that.
- On Windows and macOS the pool uses `spawn` (R:1705): the workers start with fresh, unseeded numpy states, so the
  parallel path is never reproducible there (read from code; only Linux was run). On a GPU the jax keys are split per
  batch (RJ:600, RJ:601) and the batch size `Nbatch` is guessed from free device memory (RJ:270), so a GPU run is
  reproducible only with `Nbatch` passed (read from code).
- Validation: `T_base <= 0` and `autoT` / `T_base` lists of the wrong length or dicts with unknown ids raise
  `ValueError` (R:1056, R:1063, R:1084); `id_prior` of another type raises `ValueError` (R:327). Everything else is
  unchecked (section 4.1, "Valid"). Edge cases (run): `id_use=[3]` without `/D3` raises `KeyError`;
  `ip_range=[999]` `IndexError`; `T_N_above >= N_use` `IndexError` (I:156); a missing DATA file
  `FileNotFoundError`; `autoT=2` runs with the fixed `T_base` (T = 1) and stores `autoT` 2; `T_P_acc_level=1`
  silently gives T = 1 (no annealing); `nr=0` (an empty `i_use`), `N_use=0` (means all), `dtype='float16'` and
  `foo=1` run without an error.

## 3. Noise models: how the likelihood is chosen

There is no noise option on the call. The likelihood of each used data type is chosen by the DATA file
(`load_data`, IO:603, and R:1510 to R:1565):

| `/D{id}` attribute `noise_model` | Datasets | Likelihood |
|----------------------------------|----------|------------|
| `'gaussian'` | `Cd` present (takes precedence over `d_std`) | `likelihood_gaussian_full` (R:2058): `Cd` 3-D `(Ndp, nd, nd)` is per sounding (`Cd[ip]`), 2-D `(nd, nd)` is shared by all soundings (R:1518 to R:1521) |
| `'gaussian'` | `d_std` only | `likelihood_gaussian_diagonal` (R:1905), NaN in `d_obs` or `d_std` skips that value |
| `'gaussian'` | neither | `ValueError: Gaussian data type %d has neither d_std or Cd` (R:1537) |
| `'multinomial'` | `d_obs` = class probabilities | `likelihood_multinomial` (R:2174) against the prior's class ids |
| missing (read as `'none'`, IO:689) or any other value | | silently skipped: the data type contributes nothing (L = 0, R:1562 to R:1565; RJ "Unknown noise model: contributes nothing") |

- `/D{id}/i_use` (0/1 per sounding, default all 1, IO:710) switches a data type off for single soundings (e.g. a
  borehole only near its location).
- `/D{id}/id_prior` (default: `id`) names the prior data `/D{k}` it is compared with; the call's `id_prior` overrides
  it without editing the file (R:313 to R:332).
- `normalize_likelihood` (kwargs, default True) adds the Gaussian normalization constant: no effect on `T`, `i_use`,
  `CHI2`; it makes `EV` comparable between soundings and hypotheses (`compute_hypothesis_probability` needs it).
- The noise level itself (`d_std`, `Cd`, modelling error) is written into the DATA file by other functions
  (`write_data_gaussian`, the noise gallery `40_noise/`); a "noise" step in the UI is a DATA-writing module, not an
  option of this call.
- The library's own data figure reads the noise the other way round: `plot_data_prior_post` takes `d_std` first and
  `Cd` only without it (P:3782 to P:3792). A file with both is inverted with `Cd` and plotted with `d_std` (R-U13).

## 4. Inventory

Column "kw" = reachable only through `**kwargs`. "When" = the condition under which the option has an effect.
Help text is the docstring line; "(R-U n)" marks a docstring the code contradicts.

### 4.1 `integrate_rejection`

Signature (R:32): `integrate_rejection(f_prior_h5='prior.h5', f_data_h5='DAUGAAD_AVG_inout.h5', f_post_h5='',
N_use=100000000000, id_use=[], id_prior=None, ip_range=[], nr=1000, autoT=1, T_base=1, Nchunks=0, Ncpu=0,
parallel=True, use_N_best=0, T_N_above=None, T_P_acc_level=None, progress_callback=None, console_progress=None,
backend=None, **kwargs)`. Docstring first line: "Perform probabilistic inversion using rejection sampling."

| Parameter | Default | Type | Valid (code) | Unit | kw | When | Help (docstring) |
|-----------|---------|------|--------------|------|----|------|------------------|
| `f_prior_h5` | `'prior.h5'` | str (path) | a PRIOR with `/D{id_prior}` for every used type (R-B1) and the `/M*` the statistics read | path | | always | "Path to HDF5 file containing prior model and data samples." |
| `f_data_h5` | `'DAUGAAD_AVG_inout.h5'` | str (path) | a DATA file (section 3) | path | | always | "Path to HDF5 file containing observed data for inversion." (R-U14: leftover default) |
| `f_post_h5` | `''` | str (path) | `''` = automatic name (2.3); an existing file is overwritten | path | | always | "Output path for posterior samples. If empty, auto-generated from prior filename." |
| `N_use` | 100000000000 | int | `>= 1`; above the prior size it is clamped (R:353); below it a random subset without replacement is drawn (IO:448), after the whole `/D` arrays were read (IO:459) | realizations | | always | "Maximum number of prior samples to use for inversion." |
| `id_use` | `[]` | list of int (an int is wrapped, R:288) | ids of `/D{id}` in the DATA file; `[]` = `1 .. count` (R:291, so a file with `/D1`, `/D3` fails, R-U15) | | | always | "List of data identifiers to use for inversion. If empty, uses all available data." |
| `id_prior` | None | None, int or dict `{data_id: prior_id}` | else `ValueError` (R:327); dict keys outside `id_use` are ignored (R:320) | | | always | "Override which prior dataset(s) each observed dataset in `id_use` is compared against ..." |
| `ip_range` | `[]` | list or array of int | sounding indices `0 .. Ndp-1`; `[]` = all (R:360); out of range raises in numpy indexing | | | always | "List of data point indices to invert. If empty, inverts all data points." |
| `nr` | 1000 | int | `>= 1` (with replacement, so `nr > N_use` works; `0` runs and writes an empty `i_use`) | samples | | always | "Number of posterior samples to retain per data point." |
| `autoT` | 1 | int, list or dict | scalar: `1` = estimate, anything else = use `T_base` (R:1194: compared with `== 1`, so `2` acts as 0); list per `id_use`, dict `{id: 0/1}` (others 1) | | | always | "Automatic estimation of the annealing temperature (1=enabled, 0=disabled, then T=T_base)." |
| `T_base` | 1 | float, list or dict | `> 0` (R:1083); 1 = no annealing | | | where `autoT` is 0 | "Temperature used when autoT=0 (T_base=1 is no annealing) ..." |
| `Nchunks` | 0 | int | `0` = `Ncpu` (or `min(Ndp_invert, 4*Ncpu)` with a callback, R:447 to R:455); `> Ndp_invert` gives empty chunks | | | numpy parallel | "Number of chunks for parallel processing. If 0, auto-determined." |
| `Ncpu` | 0 | int | `< 1` = `min(cpu_count, 8)` (R:254 to R:258); `1` switches to the serial path (R:367) | processes | | numpy | "Number of CPU cores to use. If 0, auto-determined from system." |
| `parallel` | True | bool | False = serial | | | numpy | "Enable parallel processing if environment supports it." (R-U16: no environment check) |
| `use_N_best` | 0 | int | `0` = off; `> 0`: only the `use_N_best` samples with the smallest UNWEIGHTED squared residual get a likelihood, the rest `-1e15` (R:1977 to R:1981) | samples | | numpy, gaussian; jax only with `Cd` | "Use only the N best-fitting samples (0=disabled)." (R-U17) |
| `T_N_above` | None (= 10) | int | `1 .. N_use - 1` (index `sorted[-N_above-1]`, I:156) | samples | | `autoT` on | "Number of top samples used by `logl_T_est` to estimate the annealing temperature." |
| `T_P_acc_level` | None (= 0.2) | float | `0 < p < 1` (`T = logL_lev / ln p`, floored at 1, I:157 to I:158) | | | `autoT` on | "Target acceptance probability level used by `logl_T_est` ..." |
| `progress_callback` | None | callable | section 4.6 | | | always | "Called as progress_callback(current, total, info_dict)." (R-U5: not for jax) |
| `console_progress` | None | bool | None = `progress_callback is None` | | | numpy serial | "Whether to show console TQDM progress bar." |
| `backend` | None | str or None | `'numpy'`, `'jax'`; None = env (2.1); anything else = numpy | | | always | "Computation backend to use." |

Cross-field: `T_N_above < N_use` (an `lt` rule between two fields of the form; `N_use` clamps to the prior size, so
the server should check against `min(N_use, N)`); `Nchunks <= number of soundings` (advisory).

### 4.2 Options reachable only through `**kwargs`

| Key | Default | Read at | Valid (code) | Effect |
|-----|---------|---------|--------------|--------|
| `showInfo` | 0 | R:212 and every callee | int | `-1` silent (except pool tqdm, 2.2), `0` prints the timing line, `> 0` progress text, `> 1` more |
| `updatePostStat` | True | R:213 | bool | run `integrate_posterior_stats` at the end (2.4) |
| `post_dir` | `os.getcwd()` | R:218 | folder | folder of the automatic name only |
| `Nproc`, `N_cpu` | `Ncpu` | R:215, R:216 | int | aliases of `Ncpu` (`N_cpu` wins over `Nproc`, both over `Ncpu`) |
| `N_chunks` | `Nchunks` | R:217 | int | alias of `Nchunks` |
| `normalize_likelihood` | True | R:223, R:1360, RJ:407 | bool | section 3 |
| `dtype` | `'float64'` | R:225, R:1366 | `'float64'`, `'float32'` (any numpy dtype is accepted; `float16` also runs (run)) | precision of the numpy likelihood; jax ignores it (precision `JAX_ENABLE_X64`) |
| `Nbatch` | None (guess, at most 64, RJ:270) | R:425 (`pop`) | int `>= 1` | jax batch size. With the numpy backend it is NOT popped and reaches `integrate_posterior_stats`, where it is that function's batch size (I:578): same key, two meanings (R-U6) |
| `useRandomData` | True | R:1351, RJ:402 | bool | False leaves `i_use` as indices into the `N_use` subset instead of the PRIOR: wrong rows (internal, never expose). Reaches only the serial and jax paths. |
| `computeKL`, `computeKL_continuous`, `computeKL_discrete` | False | I:581 to I:583 via R:559 | bool | KL divergence datasets `/Mx/KL` in the statistics step |
| `updateGeometryFromData` | True | via R:559 | bool | copy `/UTMX` ... into POST |
| `usePrior` | False | via R:559 | bool | **statistics of random PRIOR samples instead of the posterior** (I:627 to I:633): never expose |

`Ncpu` does not reach the statistics step (2.4). The parallel numpy path forwards none of these to the chunks except
`normalize_likelihood` and `dtype` (R:1722).

### 4.3 Temperature (`autoT`, `T_base`, `T_N_above`, `T_P_acc_level`)

- Legacy mode (both scalars, `per_type_T = 0`): one `T` for the summed log-likelihood `L`, `P_acc = exp((L -
  max L) / T)` (R:1194 to R:1199). `autoT=1`: `T = max(1, logL_lev / ln(T_P_acc_level))` with `logL_lev` the
  `(T_N_above + 1)`-th largest `L - max L` (I:124 to I:158): the temperature at which the `T_N_above` best samples
  have an acceptance probability of at least `T_P_acc_level`. `T >= 1` always.
- Per-type mode (either a list or a dict): `T_i` per data type, `P_acc = exp(L_T - max L_T)` with `L_T = sum L_i /
  T_i` (R:1177 to R:1192). `autoT=[1, 1]` differs from `autoT=1` (docstring R:108 to R:111).
- `EV` always uses the untempered sum; `CHI2` the de-normalized per-type likelihoods of the accepted samples.

### 4.4 Subsets (`N_use`, `id_use`, `id_prior`, `ip_range`)

- `N_use < N` draws a random subset of the PRIOR once per call (all soundings share it) after reading the full `/D`
  arrays (memory, section 5); `i_use` still indexes the PRIOR (mapped back, R:1588).
- `ip_range` limits the soundings sampled AND the statistics; the POST still has `Ndp` rows (R-U9).
- `id_use` order defines the columns of `T_all`, `EV_all`, `CHI2_all` and the order of list-valued `autoT`, `T_base`.

### 4.5 Backends compared

| | numpy serial | numpy parallel | jax (CPU device) |
|-|--------------|----------------|------------------|
| selected by | `Ncpu=1` or `parallel=False` | default | `backend='jax'` |
| processes | 1 | `Ncpu` forked (Linux) / spawned (Windows, macOS) pool workers, prior data in `/dev/shm` | 1 (XLA threads) |
| likelihood precision | `dtype` | `dtype` | float32 |
| `use_N_best` | yes | yes | only for full `Cd` |
| progress | every 1 % of soundings | per finished chunk | per batch, 2 arguments |
| reproducible with a seed (2.5) | yes | only without a callback, or `Nchunks = Ncpu` with a callback (run); correlated chunks (R-B5) | yes (import jax first) |
| stderr at `showInfo=-1` | nothing | one tqdm bar per worker | nothing |

### 4.6 Progress and cancel

`progress_callback` (R:146): "Called as progress_callback(current, total, info_dict)". What it receives (run, 10,000
realizations, 2,000 soundings):

| Path | Calls | `(current, total, info['phase'])` |
|------|-------|-----------------------------------|
| numpy serial | 104 | `(0, 1, 'initializing')`, then 100 x `(j, 2000, 'sampling')`, then `(2000, 2000, 'saving')`, `'post_processing'`, `'completed'` |
| numpy parallel `Ncpu=4` | 20 | `'initializing'`, one `'sampling'` per finished chunk (16 chunks), `'saving'`, `'post_processing'`, `'completed'` |
| jax, callback `(current, total, info)` | 1 | `(0, 1, 'initializing')`, then **`TypeError: callback() missing 1 required positional argument: 'info'`**: the run fails (RJ:671 calls `progress_callback(batch_end, nump)` without `info` and outside a `try`) |
| jax, callback `(current, total)` | 32 | one per batch of 64 soundings, no `info`; the `'initializing'` ... `'completed'` calls of `integrate_rejection` raise `TypeError` inside its own `try` and are dropped |
| numpy, callback `(current, total)` | 0 | every call raises `TypeError` and is swallowed (R:245, R:1462) |

`info` holds `data_point`, `total_points`, `phase`, `status` (R:236 to R:243). The statistics step reports nothing
between `'post_processing'` and `'completed'` (its share of the time: section 5). Callback exceptions are swallowed
on the numpy paths, so a callback cannot cancel the run by raising; there is no cancel hook (R-U3). Cancel = kill the
process group (2.2).

### 4.7 `integrate_posterior_stats` (as called by the sampler)

Signature (I:476): `integrate_posterior_stats(f_post_h5='POST.h5', ip_range=None, **kwargs)`; kwargs `showInfo`,
`usePrior`, `updateGeometryFromData`, `computeKL`, `computeKL_continuous`, `computeKL_discrete`, `Ncpu` (threads,
default `os.cpu_count()`), `Nbatch` (default 64). Called automatically (2.4). As a separate module action it would
need only `f_post_h5` and the KL switches; `usePrior` must never be exposed. It opens `f5_prior` and `f5_data` from the
POST's attributes relative to the working directory (R-B6). Not guarded by the main-process check (run: works in a
`multiprocessing` child).

### 4.8 CLI `integrate_rejection` (CLI:1 to CLI:262)

| Flag | Maps to | CLI default | Function default | Note |
|------|---------|-------------|------------------|------|
| `--prior/-p`, `--data/-d` (required) | `f_prior_h5`, `f_data_h5` | | | checked with `os.path.exists` |
| `--output/-o` | `f_post_h5` | `''` | `''` | |
| `--samples/-n` | `N_use` | 100,000,000 | 100,000,000,000 | different automatic name |
| `--auto-temp/-T [AUTOT]` | `autoT` | **`'0'` (off)** | **1 (on)** | without a value: 1; `1,0,0` or `2:0,3:0` per type (`parse_per_type`, CLI:25) |
| `--temp-base` | `T_base` | `'1'` | 1 | same syntax |
| `--nr` | `nr` | **400** | 1000 | help "Number of resamples for temperature estimation" is wrong: it is the number of posterior samples |
| `--cpus/-c` | `Ncpu` | 0 | 0 | |
| `--no-parallel` | `parallel=False` | | | otherwise `use_parallel()`, which always returns True (I:81) |
| `--chunks` | `Nchunks` | 0 | 0 | |
| `--id-use` | `id_use` | `''` | `[]` | comma list of int |
| `--ip-range` | `ip_range` | `''` | `[]` | **parsed as a list of STRINGS** (CLI:203): every run with it fails with `only integers, slices ... are valid indices` (run, numpy and jax) |
| `--use-n-best` | `use_N_best` | 0 | 0 | |
| `--backend` | `backend` | None | None | `numpy` or `jax` |
| `--verbose/-v` | `showInfo=1` | | | |

Missing: `id_prior`, `T_N_above`, `T_P_acc_level`, `updatePostStat`, `normalize_likelihood`, `dtype`, `Nbatch`, a
seed. A CLI default run differs from a default function call in `autoT` and `nr` (run: the CLI's POST stores
`autoT` [0, 0], has T = 1 everywhere (no annealing) and `i_use` of width 400). The app's "Copy as Python" must use
the function, not the CLI.

### 4.9 Listed only

- `compute_hypothesis_probability(f_post_h5_list, **kwargs)` (R:2561): reads `/EV` of at least two POST files (one per
  hypothesis, same soundings), returns `(P, mode, entropy)` with equal prior probabilities (`logaddexp`); writes
  nothing; kwargs `showInfo`. Needs POSTs from the same DATA, `id_use` and `normalize_likelihood=True`. A Decision
  module entry, separate inventory.
- `integrate_rejection_em_height(...)` (R:670): EM forward per flight-height bin + this sampler; 36 parameters, its
  own `seed=1` (a `default_rng(seed + k)` for simulated heights, R:962), guarded like this one (R:849). Separate
  inventory.
- `em_height_bins(height, n_bins=10, dh_max=20, dh_round=0.5, n_min_bin=200, showInfo=0)` (R:569): binning helper.

## 5. Cost

Measured once per row in a fresh process (import baseline about 120 MB peak RSS), `showInfo=-1`, `nr=1000`,
`updatePostStat=False` unless stated, all soundings, local disk. Prior data: `/D1` 37 gates float64 plus `/D2` one
value; DATA: the same two types (38 values per sounding). jax on the CPU device (no CUDA jaxlib installed).
Indicative only; qa owns budgets. Cells: wall time, peak RSS of the main process (numpy parallel: + the largest pool
worker, whose RSS includes the shared prior data it touches).

| Prior realizations (`N_use`) | Soundings | numpy serial (`Ncpu=1`) | numpy parallel (default: 8 workers) | jax (CPU) |
|-------------------------------|-----------|-------------------------|-------------------------------------|-----------|
| 10,000 | 200 | 0.27 s, 127 MB | 0.27 s, 125 + 98 MB | 0.95 s, 357 MB |
| 10,000 | 2,000 | 2.8 s, 148 MB | 0.82 s, 163 + 116 MB | 2.1 s, 408 MB |
| 100,000 | 200 | 3.7 s, 207 MB | 1.1 s, 179 + 206 MB | 1.7 s, 828 MB |
| 100,000 | 2,000 | 37.4 s, 229 MB | 8.8 s, 206 + 223 MB | 10.6 s, 1,030 MB |
| 1,000,000 | 200 | 50.4 s, 1,015 MB | 14.7 s, 713 + 1,277 MB | 11.8 s, 2,706 MB |
| 1,000,000 | 2,000 | not run | 130.9 s, 731 + 1,302 MB | 118.9 s, 2,729 MB |

- Time grows with `N_use x soundings` (and with the number of data values): about 0.19 us per (realization x
  sounding) serial, 0.044 to 0.065 us with 8 pool workers, 0.053 to 0.059 us with jax on the CPU, plus a fixed part
  (import, reading the prior data; jax compiles for about 1 s). Every run above 300 ms is a job (rule 9).
- `N_use` smaller than the file does not bound the loading memory: the 1,000,000-realization file with
  `N_use=100,000` and 2,000 soundings took 8.7 s but 428 MB in the main process (the 100,000-realization file: 206
  MB), because `load_prior_data` reads all rows first (IO:459, R-U22).
- The statistics step (`updatePostStat=True`, the default) added 0.6 s at 100,000 x 2,000 and 6.3 s at 1,000,000 x
  2,000, but raised the main process's peak to 2,821 MB and 3,669 MB: it reads each `/M{k}` whole (`M_all =
  dataset[:]`) and runs `os.cpu_count()` threads (16 here) of `Nbatch` 64 soundings, peak about `Ncpu * Nbatch * nr *
  nm * 4 bytes * 4` by its own docstring. Its memory therefore depends on the machine's core count, not on the
  sampler's `Ncpu` (R-U6).
- POST size: `i_use` is int64, `soundings x nr x 8` bytes: 16.2 MB for 2,000 soundings at `nr=1000`, 24.0 MB with
  the statistics of four models. For the example DATA (155,820 soundings) `i_use` alone is 1.25 GB (the example
  `POST.h5` is 1.86 GB).
- The example `POST.h5` (155,820 soundings, `N_use` 1,000,000, `id_use` [1]) records `inv_time` 22.0 s, so it was
  most likely made with jax on a GPU (its PRIOR's `/D1` was computed on `device: cuda`); at the CPU rates above the
  same run takes about 2.5 to 3 hours on this machine. The cost estimate must know the device, and the form should
  say which backend and device will run.
- Proposed estimate for the job: `t = t0 + a * N_use * n_soundings * n_values / 38`, with `a` per backend from a short
  calibration run on the user's machine (as the prior page's preview: 10,000 realizations x 200 soundings take under
  1 s), and `RAM = 120 MB + 2 x the bytes of the whole prior data (all rows) + the statistics (formula above)`.

## 6. Cross-field rules and visibility (for the spec)

Rules (ADR-0006 `le` / `lt`): `T_N_above lt N_use` (and the server checks it against the prior size, R-B1). Single
ranges: `N_use >= 1`, `nr >= 1`, `T_base > 0`, `T_N_above >= 1`, `0 < T_P_acc_level < 1` (`exclusiveMinimum: 0`,
`exclusiveMaximum: 1`), `Ncpu >= 0`, `Nchunks >= 0`, `use_N_best >= 0`, `Nbatch >= 1`.

Visibility (`x-visible-if`, one condition each):

| Field | Visible if |
|-------|-----------|
| `T_base` | `autoT in [0]` (legacy mode; per-type mode is R-B2) |
| `T_N_above`, `T_P_acc_level` | `autoT in [1]` |
| `Ncpu`, `dtype`, `use_N_best` | `backend in [numpy]` |
| `Nbatch` | `backend in [jax]` |
| `Nchunks`, `parallel` | do not expose (the worker sets them, R-B4) |

Proposed groups: `Files` (`f_prior_h5`, `f_data_h5`, output name), `Data` (`id_use`, soundings), `Sampling`
(`N_use`, `nr`), `Temperature` (`autoT`, `T_base`, `T_N_above`, `T_P_acc_level`), `Compute` (`backend`, `Ncpu`,
`Nbatch`, `dtype`, `use_N_best`; advanced), `Output` (`updatePostStat`, `computeKL`; advanced), `seed` (`x-app`,
advanced). Never in the form: `progress_callback`, `console_progress`, `showInfo`, `post_dir`, `parallel`, `Nchunks`,
`useRandomData`, `usePrior`, `updateGeometryFromData`, the aliases `Nproc`, `N_cpu`, `N_chunks`. Presented as the
library names them, with the library's defaults, except: `nr` default 1000 (the signature; upstream's frontend uses
100), and `autoT` rendered as a choice "estimated (1) | fixed T_base (0)" (as upstream's frontend,
`frontend/pages/inversion.py:60`).

Default `N_use`: the signature's 100,000,000,000 means "all"; render as nullable ("all realizations", `x-nullable`)
and show the PRIOR's realization count, as upstream's frontend does (`_nuse_field`, `frontend/pages/inversion.py`).

## 7. Gallery and example presets

Calls at the pin (AST walk; values in brackets are the script's variables). Gallery = `examples/gallery/` (in the
snapshot).

| Preset (suggested name) | Values | Source |
|-------------------------|--------|--------|
| Getting started | `autoT=1, T_base=1, N_use=N` [N 2,000,000], `ip_range` a line or all | gallery `10_getting_started/integrate_getting_started.py:223`; `integrate_getting_started_no_forward.py:112` [N_use 100,000] |
| Workflow (strict temperature) | `nr=1000, T_N_above=50, T_P_acc_level=0.2, autoT=1, N_use=N` [N 1,000,000], `id_use` per run | gallery `20_workflow/integrate_workflow.py:341` |
| Daugaard tTEM + boreholes, per-type T | `id_use=[1, boreholes...], nr=1000, T_N_above=50, T_P_acc_level=0.2, autoT=[1, 0, 0, ...]` (tTEM annealed, boreholes T=1) | gallery `85_rawmaterial/integrate_rawmaterial_daugaard.py:309` (needs R-B2) |
| Raw material, joint tTEM + boreholes | `id_use=[1] + boreholes, nr=1000, T_N_above=50, T_P_acc_level=0.2, autoT=1, N_use=200,000` | gallery `85_rawmaterial/integrate_rawmaterial_sdrfelding.py:224`; `integrate_rawmaterial_daugaard_dual_prior.py:570` (`backend='numpy'`), `:577` (`backend='jax'`) |
| Dual data, one type at a time | `Ncpu=8, N_use=100,000, updatePostStat=False, id_use=[1] \| [2] \| [1, 2]` | gallery `30_data/integrate_dual_data.py:172`, `:180`, `:189`, `:198` |
| Synthetic case | `Ncpu=8, use_N_best=0` (else defaults) | gallery `70_synthetic/integrate_synthetic_case.py:121` |
| Gaussian noise | `Ncpu=8` and `Ncpu=8, nr=1000` | gallery `40_noise/integrate_gaussian_noise.py:252`, `:354` |
| Modelling error | `autoT=1, updatePostStat=True` (seven DATA variants) | gallery `40_noise/ex_gaussian_modeling_error.py:190` to `:329` |
| Forward comparison on a line | `ip_range=i_line, autoT=1, T_base=1, id_use=1, id_prior=1, N_use=N` [N 4,000,000] | gallery `45_forward/integrate_forward_effect_on_posterior.py:303` |
| Hypotheses (multi prior) | `parallel=1, autoT=True, T_base=1, N_use` 1,000,000 | gallery `50_hypothesis/integrate_daugaard_multi_prior.py:152`, `:320`; `integrate_daugaard_multi_prior_multi_data.py:174` (`Ncpu=8, nr=1000, id_use`) |
| Esbjerg | `N_use=N` [50,000], `Ncpu=10` | gallery `90_other/integrate_esbjerg.py:74` |
| Linear vs log space | `N_use=N` [200,000] | gallery `90_other/integrate_linear_logspace.py:107`, `:114` |
| Merge data / prior | defaults, `updatePostStat=True`; `autoT=True` | gallery `90_other/integrate_merge_data.py:115`, `:153`; `integrate_merge_prior.py:193` |
| Large dual prior on jax | `id_use=[1], autoT=1, T_base=1, N_use=N, backend='jax'` | gallery `85_rawmaterial/integrate_rawmaterial_daugaard_dual_prior.py:299`, `integrate_rawmaterial_daugaard_org.py:339` |

Other examples (not in the snapshot): `integrate_kasper_noise.py:295` (`ip_range=id_line, autoT=False,
normalize_likelihood=True`), `integrate_gaussian_noise_evidence.py:171` (`normalize_likelihood` on and off),
`integrate_samsoe.py:147` (`id_use=[1], ip_range=ii, backend='jax'`), `integrate_jax_test.py:140` (`Nbatch`,
`backend='jax'`, `updatePostStat=False`), `integrate_paper_daugaard_multi.py:315` (`N_use=2*N_use, autoT, T_base=1,
backend`). Inside the library: `timing_compute` (I:3543, `parallel=1, updatePostStat=False, Ncpu, backend`), the
height-bin loop of `integrate_rejection_em_height` (R:986), the CLI (CLI:231); upstream's frontend
(`frontend/services/worker.py:158`, form `frontend/pages/inversion.py`: `nr` 100, `N_use` = the prior's size,
`id_use`, `ip_range` as text, `Ncpu`, `Nchunks`, `use_N_best`, autoT radio, `backend`, `parallel`).

Every gallery call except one leaves `nr`, `T_N_above`, `T_P_acc_level` at the defaults or uses the `50 / 0.2` pair;
no gallery call passes a `progress_callback` or seeds numpy.

## 8. Upstream notes (drafts, not filed)

Text for one upstream issue ("integrate_rejection: reproducibility, progress, outputs, docstrings"), to be filed by
the owner if wanted. Line numbers: upstream `df8eda6`. "(run)" items were reproduced (section "How this was
verified").

Reproducibility and parallelism:

- **R-U1 No seed.** Add `seed=None` (or `rng`) to `integrate_rejection` (and `integrate_rejection_em_height`, which
  already has a `seed` for its simulated heights, R:962). Today only `np.random.seed` before the call works, with the
  limits of 2.5 (run).
- **R-U2 Forked pool workers share one random stream.** `integrate_posterior_main` forks `Ncpu` workers (R:1708,
  R:1720) that all inherit the parent's numpy state; each chunk then draws its `np.random.choice` (R:1207) from the
  same sequence. Run: 200 identical soundings, `Ncpu=4`: 50 distinct `i_use` rows (one per position in a chunk)
  instead of 200; `Ncpu=1` and jax: 200. Posterior samples of different soundings are therefore correlated, which
  biases any realization-wise combination across soundings. With a callback (`Nchunks = 4 * Ncpu`, `imap_unordered`) a
  worker takes several chunks in a timing-dependent order, so a seeded run is not repeatable (run: 188 of 200 rows
  equal); with `spawn` (Windows, macOS) the workers are unseeded. Ask: draw
  `np.random.SeedSequence(seed).spawn(Nchunks)` in the parent, pass one child seed per chunk, and use
  `np.random.default_rng(child)` in `integrate_rejection_range`. That makes the result independent of `Ncpu`,
  scheduling and start method, and fixes the correlation.
- **R-U12 Importing jax shifts numpy's global stream** (qa finding, verified). `jax/_src/clusters/k8s_cluster.py:36`
  (jax 0.12.0.1) evaluates `np.random.rand(5)` in a default argument at import: `np.random.seed(0); import jax;
  np.random.rand()` returns the 6th number of the seed-0 stream (run). `integrate_rejection` imports
  `integrate_rejection_jax` (and so jax) lazily at R:424, after the `N_use` subset (IO:448) and the initial `i_use`
  (R:384) were drawn, so with `REJECTION_BACKEND=jax` (or `backend='jax'`) a seeded run in a process that has not yet
  imported jax differs from the same run after jax was imported (run: two seeded calls in one process differ; with
  `import jax` first they agree). Ask: import the jax module before any draw, or (better) R-U1; and report the import
  side effect to jax.
- **R-U3 No cancel hook; a kill leaks shared memory.** Callback exceptions are swallowed (R:245, R:1462), so the
  callback cannot stop a run, and the parallel path's `/dev/shm` segments are unlinked only in a `finally` (R:1740)
  that SIGKILL skips (2.2, run). Ask: a `should_stop()` callable (or a callback return value) checked per sounding /
  chunk / batch, which ends the pool and cleans up.
- **R-U8 Silent `None` outside the main process** (qa finding, verified). `if multiprocessing.current_process().name
  != 'MainProcess': return None` in `integrate_rejection` (R:201), `integrate_rejection_em_height` (R:849),
  `prior_data_gaaem` (`gaaem_forward.py:460`), `prior_data_simpeg` (`simpeg_forward.py:513`), `prior_data_anemone`
  (`anemone_forward.py:1200`), `prior_model_layered`, `prior_model_workbench_direct`, `prior_model_workbench`,
  `prior_model_smooth` (I:1486, I:1723, I:1870, I:2153; so also `prior_model_blocky`, `prior_model_sharp`). In a
  `multiprocessing` child (fork or spawn) they return `None`, write nothing and print nothing (run:
  `integrate_rejection`, `prior_model_layered`). Not guarded, and working in a child (run):
  `integrate_posterior_stats`. Upstream's own frontend renames its child process to `"MainProcess"` to get past the
  guard. Ask: raise a `RuntimeError` naming the function, or, as `forward_simpeg` does (`simpeg_forward.py:415`), only
  skip the pool and run serially in a child. (Same as prior inventory U14.)

Progress, output and side channels:

- **R-U5 The jax backend breaks the documented callback.** `progress_callback(current, total, info_dict)` (R:147) is
  passed raw to the jax backend (R:438), which calls `progress_callback(batch_end, nump)` without `info` and outside a
  `try` (RJ:670, RJ:671): a callback with the documented signature makes the run fail with `TypeError` (run). A
  two-argument callback works for jax but is never called by the numpy paths (their `TypeError` is swallowed, run).
  Ask: wrap the jax call like `update_progress` (three arguments, `phase='sampling'`, in a `try`).
- **R-U6 `**kwargs` are forwarded to the statistics step.** R:559 passes all remaining kwargs to
  `integrate_posterior_stats`: `usePrior=True` silently turns the stored "posterior" statistics into prior statistics
  (I:627), and `Nbatch` means the jax batch size with `backend='jax'` (popped, R:425) but the statistics batch size
  with numpy. `Ncpu` is not forwarded (the statistics use `os.cpu_count()` threads). Ask: an explicit `stats_kwargs=`
  (or a whitelist) and pass `Ncpu`.
- **R-U7 Output at `showInfo` 0 and -1.** The timing line prints at `showInfo=0` (`if (showInfo>-1)`, R:517); the
  numpy pool workers draw a tqdm bar each on stderr even at `showInfo=-1` (R:1722 forwards neither `showInfo` nor
  `console_progress`; R:1345 defaults it to True) (run); `integrate_posterior_stats` draws tqdm bars at its default
  `showInfo=0` (run). Ask: silent at `showInfo <= 0`, `console_progress` forwarded.
- **R-U9 Soundings outside `ip_range` get random posterior indices.** `i_use_all = np.random.randint(0, N, (Ndp, nr))`
  (R:384, R:1761) is only overwritten for the inverted soundings; the others keep random prior indices, so a reader of
  `/i_use` gets prior samples labelled as posterior (run: row 5 of a run with `ip_range=[0, 1, 2]` is non-zero; `T`,
  `N_UNIQUE` and the statistics are NaN there). Ask: fill with `-1` or store `ip_range`.
- **R-U10 `/EV_post` and `/EV_post_mean` are always NaN** (R:1592 "BUG !!!", RJ:451 "not computed"), but are written
  and documented as values (R:1316 to R:1319). Ask: compute or remove.
- **R-U11 No provenance for the run.** The POST records `N_use`, `id_use`, `autoT`, `T_base`, the two input paths and
  dates, not `nr` (only implicit), `ip_range`, the `id_prior` override, `backend`, `Ncpu` / `Nchunks`,
  `normalize_likelihood`, `dtype`, `use_N_best`, `T_N_above`, `T_P_acc_level`, a seed or the library version. Ask:
  write them (PLAN §9 ask 4).

Validation, defaults and docstrings:

- **R-U13 `plot_data_prior_post` and noise from `Cd`** (qa finding, verified). With a 3-D `Cd`, `d_std =
  np.sqrt(np.diag(Cd[i_plot]))` (P:3787, P:3788) is 1-D, and the ±2σ lines index it as `d_std[i_plot, :]` (P:3826,
  P:3827, P:3839, P:3840) inside a bare `except: pass`, so the figure silently has no ±2σ lines (run: two ±2σ lines
  with `d_std`, none with the same noise as a 3-D `Cd = diag(d_std**2)`; the sampler gives the same `T` for both
  files). With a 2-D `Cd`, `d_std = np.sqrt(Cd)` (P:3790) takes the square root of every matrix element and the lines
  use row `i_plot` of it: wrong values, or none when `i_plot >= nd`. It reads `d_std` before `Cd` (P:3782), the
  sampler `Cd` before `d_std` (R:1516). Ask: `d_std = np.sqrt(np.diag(Cd[i_plot] if Cd.ndim == 3 else Cd))` as one
  row, the same precedence as the sampler, and no bare `except`.
- **R-U14 Default `f_data_h5='DAUGAAD_AVG_inout.h5'`** (R:33), a leftover file name (`integrate_rejection_em_height`
  uses `'DATA.h5'`). Ask: make both files required.
- **R-U15 `id_use=[]` assumes ids `1 .. count`.** R:291 builds `np.arange(1, Ndt_total + 1)` from
  `get_number_of_datasets(f_data_h5)` (a count), so a DATA file with `/D1` and `/D3` fails on `/D2`. Ask:
  `get_number_of_datasets(f_data_h5, return_ids=True)`.
- **R-U16 `parallel` and `Ncpu` docstrings.** "Enable parallel processing if environment supports it" (R:133): there
  is no check (`use_parallel` always returns True, I:81). "If 0, auto-determined from system" (R:130): it is
  `min(cpu_count, 8)` (R:254 to R:258). Neither says that the result depends on `Ncpu` (2.5), or that `parallel`,
  `Ncpu`, `Nchunks`, `dtype` are ignored by `backend='jax'`.
- **R-U17 `use_N_best` is not "best-fitting".** It keeps the samples with the smallest UNWEIGHTED squared residual
  `sum((D - d_obs)**2)` (R:1970 to R:1979, `select_subset_for_inversion` R:1900), not the smallest misfit relative to
  `d_std`; for EM data spanning decades the early gates decide. The jax diagonal kernel ignores it (RJ:550), the
  multinomial likelihood too. Ask: select by the weighted misfit, document where it applies.
- **R-U18 Docstrings.** "JAX must be installed separately" (R:158): jax is a hard dependency. The jax backend computes
  likelihoods in float32 regardless of `dtype` (documented) and the docstring does not say that results differ from
  numpy's. `integrate_rejection_range`: "N_use ... Default is 1000" (R:1268, the signature says None) and
  "progress_callback ... Called with (current, total)" (R:1296, the code passes three arguments).
- **R-U19 CLI.** `--ip-range` is parsed into a list of strings (CLI:203), so every run with it fails (run); `--nr`
  defaults to 400 with the help "Number of resamples for temperature estimation" (CLI:115 to CLI:119; it is the number
  of posterior samples, default 1000 in the function); `--auto-temp` defaults to off (CLI:95 to CLI:98) while the
  function defaults to on; `--samples` defaults to 100,000,000 (the function 100,000,000,000, so the automatic names
  differ). Missing: `--id-prior`, `--T-N-above`, `--T-P-acc-level`, `--no-post-stat`, `--seed`.
- **R-U20 Unchecked choices.** `backend` and `REJECTION_BACKEND` other than exactly `'jax'` silently mean numpy (run:
  `'foo'`, `'JAX'`); `autoT=2` silently means "fixed" (R:1194, `== 1`); a data type whose `noise_model` attribute is
  missing or unknown silently contributes nothing (R:1562, RJ "Unknown noise model"); unknown keyword arguments are
  swallowed (run). Ask: `ValueError` listing the valid values.
- **R-U21 Output file.** An existing `f_post_h5` is overwritten without a message at `showInfo <= 0` (R:273, R:529).
  The automatic name (R:270) encodes neither the DATA file nor `id_use` / `ip_range`, and uses the requested `N_use`
  before clamping (`Nu100000000000` by default).
- **R-U22 Memory of the `N_use` subset.** `load_prior_data` reads every row of each `/D` and then takes the subset
  (`f_prior[...][:][idx]`, IO:459), so `N_use` does not bound the memory of loading (section 5). Ask: read the sorted
  `idx` rows only (h5py accepts an increasing index list), or in blocks.
