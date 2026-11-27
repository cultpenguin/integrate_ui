# Inversion page: rejection sampling (`inversion` module, slice 1)

Status: design contract, 2026-11-11 (ux-architect); owner decisions of 2026-11-11 folded in
([ADR-0015](../decisions/ADR-0015-inversion-runs.md) and the ADR-0006 "Amendment 2026-11-11"). Second user of the
module-form pattern (`module-form.md`; everything there holds and is not repeated); reference implementation: the generic
prior (`prior-generic.md`, `src/web/src/modules/`). Follows [ADR-0014](../decisions/ADR-0014-module-outputs-into-the-project.md)
(project root, never overwrite, staging, `integrate_ui_provenance`, seed, Copy as Python on run bars only), extended to
POST output by ADR-0015, and [ADR-0006](../decisions/ADR-0006-forms.md) with its 2026-11-10 and 2026-11-11 amendments.
Library: `integrate.integrate_rejection` (pin `db571a7`, library 1.0.2). **Fields, ranges, defaults, Advanced membership,
presets, backend facts, progress phases and cost come from parity-scout's verified inventory
`docs/parity/modules/inversion-rejection.md` (cited as "inv §n", code as R:/RJ:/I:/IO: lines there). The inventory wins
on any difference.** Tokens: `docs/design/tokens.json` only; no new token. Amended 2026-11-12: Python code folded behind
`Show Python` ([ADR-0016](../decisions/ADR-0016-python-code-folded.md), `module-form.md` §5 "Folded Python").

## 1. Entry points

- `Run inversion...` (`.button`) in: the project header (next to `New prior...`); the DATA file view header (DATA preset);
  the PRIOR file view header (PRIOR preset). Later: Pipeline home, palette command `Run inversion...`.
- The page replaces the file view as the Prior page does (prior-generic §1: file list stays, values and a running job are
  kept for the session, `Close` returns to the previous file). Read-only project or jobs off: page and preview work, Run
  hidden, `This project is open read-only; nothing can be written.`
- Opened from a DATA file view, the page keeps that file's shared selection (region, line, focus; §4): same file, same
  sounding order. Choosing another DATA file in the page clears the selection (`clear()`, as any file change does).

## 2. Inputs: DATA + PRIOR with forward-modelled data

Group `Inputs`, first in the form:

- `f_data_h5`: `x-widget: file`, role DATA. `f_prior_h5`: `x-widget: file`, roles PRIOR (the backend marks which PRIORs
  hold forward-modelled data `/D{k}`). PRIOR options without any `/D{k}` end with ` (no forward data)`; they stay
  choosable so the page can say why it cannot run. Default: the file the page was opened from, else the newest of each
  role. Both are always passed (the library's default `f_data_h5` is a leftover name, inv R-U14).
- Both are passed **as project-relative names** (`PRIOR.h5`, `DATA.h5`). The library stores them verbatim as `f5_prior` /
  `f5_data` (R:544, R:545) and its statistics step opens them relative to the working directory (I:586 to I:598), so the
  worker runs in its staging folder, where those names are symlinks to the project files, and the finished POST is moved
  into the root, where the same names resolve for Explore (ADR-0015, inv R-B6).

### 2.1 Data types table (`x-widget: "data_types"`, ADR-0006 amendment 2026-11-11)

One row per `/D{i}` of the DATA file; a real `<table>`, caption `Data types in {data file}`. The use checkbox, the
read-only noise and the PRIOR match are facts served by the backend (cross-file facts are not rules, ADR-0006); the
temperature columns are `x-per-type: {source: "data_types"}` fields (one value per row), shown only as §2.2 says.
Columns:

| Column | Content |
|--------|---------|
| `Use` | checkbox, labelled `Use /D{i} {name}`; sent as `id_use=[…]`, always explicit (so a file with `/D1`, `/D3` works, inv R-U15) |
| `Data type` | `/D{i}` + the `name` attribute |
| `Noise` (read-only) | from the DATA file, as the library chooses the likelihood (inv §3): `gaussian, d_std per value` · `gaussian, Cd per sounding` (3-D `Cd`) · `gaussian, Cd shared` (2-D `Cd`) · `multinomial`. `Cd` wins over `d_std` when both exist (R:1516); the cell then says `gaussian, Cd (d_std also present, not used)` |
| `Values` | number of `d_obs` columns; when `/D{i}/i_use` switches the type off at some soundings: `40 values, at 312 of 5,120 soundings` |
| `PRIOR match` | the PRIOR has `/D{k}` with `k` = the DATA file's `/D{i}/id_prior`, else `i` (as `load_data` resolves it, R:313 to R:332), with the same number of columns: `/D1, 40 values ✓`, else the reason |
| `Temperature` | select `Auto` (default) / `Fixed`; the row's `1` / `0` of `autoT` (how it is sent: §2.2) |
| `T_base` | number, default 1, `exclusiveMinimum: 0`; enabled only when the row is `Fixed` (with `Auto` the library does not read it); the row's value of `T_base` (§2.2) |

- **A row cannot be used** (checkbox unchecked and disabled, the reason is its `aria-describedby`, shown in the
  `PRIOR match` or `Noise` cell): `PRIOR has no /D2.` · `PRIOR /D1 has 38 values, DATA /D1 has 40.` · `No noise_model
  attribute: the library would skip this type silently.` (missing or unknown `noise_model` contributes nothing, R:1562,
  inv R-U20) · `Gaussian noise without d_std or Cd: the library cannot use this type.` (R:1537). Checked rows that the
  library cannot read therefore cannot exist (R-B1).
- **Noise is read-only here** (owner, ADR-0015). `integrate_rejection` has no noise argument. Group hint: `Noise comes
  from the DATA file. To make the noise larger for a data type, use a fixed temperature: T_base acts like noise std ×
  √T_base.`
- **Temperature per row** (when the columns are shown, §2.2). Hints, constant texts:
  - `Auto`: `T is estimated for each sounding (T ≥ 1), so that the T_N_above best prior samples are accepted with at least
    T_P_acc_level.` (I:124 to I:158)
  - `Fixed`, Gaussian rows: `Like noise std × √T_base. T_base = 1: the noise as in the file.` plus the live value when
    `T_base ≠ 1`: `T_base = 9: noise std × 3.` (`√T_base` with 3 significant digits).
  - `Fixed`, multinomial rows: `The likelihood is divided by T_base. T_base = 1: as in the file.` (there is no noise std
    to scale).
- `id_prior` override (compare DATA `/D1` with PRIOR `/D2` without editing the file): **not in slice 1** (inv R-B2 v1).
  The DATA file's own `/D{i}/id_prior` is honoured by the match column.

### 2.2 One temperature by default (owner, ADR-0015 "One temperature by default")

The library has two temperature modes: a scalar `autoT` gives ONE temperature for the summed likelihood of all data
types; a list gives each type its own temperature (`autoT=[1, 1]` differs from `autoT=1`, docstring). The page follows
the gallery: one automatic temperature unless the user asks for more.

**DATA file with 2 or more data types** (`/D{i}` rows in the table, checked or not):

- **Switch** `Separate temperature per data type`: a native checkbox with `role="switch"`, **default off**,
  `aria-controls` the table. **Place:** inside the data types widget, directly above the table (under the group hint,
  before the caption), so the columns it reveals come after it on screen and in focus order.
- **Off** (default): the `Temperature` and `T_base` columns are not rendered. Hint under the switch (`hint`,
  `aria-describedby`): `One temperature for all data types, estimated for each sounding (T ≥ 1) from their summed
  likelihood (autoT=1).` Sent: scalar `autoT=1`, `T_base=1`.
- **On:** the two columns appear with the per-row texts of §2.1; values the user set are kept while the page is open
  when the switch goes off and on again (not sent while off). Hint under the switch: `Each data type gets its own
  temperature (the library's per-type mode, autoT=[…]). This differs from one temperature for all types (autoT=1).`
  Sent: `autoT` and `T_base` as lists in `id_use` order (checked rows only), also when every row is `Auto`.
- Equal fixed temperatures for all types are reached with the switch on, every row `Fixed` and the same `T_base` (the
  per-type sum of `L_i / T` equals `L_sum / T`); there is no separate "one fixed temperature" control.
- Turning the switch changes no other field; focus stays on the switch; the table's caption (its accessible name)
  gains ` (temperature per data type)` while on.

**DATA file with one data type:** no switch (nothing to separate). The single row shows the `Temperature` and `T_base`
columns as in §2.1 (Fixed with `T_base` is the way to scale its noise). Sent as scalars: `autoT=1, T_base=1` (Auto) or
`autoT=0, T_base=9` (Fixed 9); for one type a scalar and a one-element list mean the same, and the scalar keeps the
library's file tag (`aT1`, `aT0`).

**Keyboard order** in `Inputs`: DATA select → PRIOR select → switch (2+ types only) → per row, in table order: `Use`
→ `Temperature` → `T_base` (the last two only when shown; `T_base` is skipped while disabled) → the next group.

**The call text** (inside the run bar's `Show Python` disclosure, ADR-0016; visible label `Library call:
integrate.integrate_rejection`; `Copy as Python` copies the same text) shows exactly what is sent, always explicit (never
the library defaults by omission):

| Case | Call text |
|------|-----------|
| 2+ types, switch off | `autoT=1, T_base=1` |
| 2+ types, switch on (row 1 Auto, row 2 Fixed 9) | `autoT=[1, 0], T_base=[1, 9]` |
| one type, Auto / Fixed 9 | `autoT=1, T_base=1` / `autoT=0, T_base=9` |

The output name's tag follows the sent value (§6: `aT1` for a scalar, `aT1-0` for a list). The library stores the
`autoT` / `T_base` attributes as per-type arrays in both modes (R:548), so the POST alone cannot tell them apart; the
provenance records `temperature: "one" | "per_type"` with the values as sent (§7).

### 2.3 PRIOR without forward-modelled data (owner: text only, ADR-0015)

No `/D{k}` at all, or no row matches: the form below `Inputs` is replaced by a notice (`<section>`, `role=status`,
`--color-surface`, kind edge `--color-kind-forward`): heading `This PRIOR has no forward-modelled data`; body `{prior}
holds prior models (/M1 …) but no data computed from them (/D1). Rejection sampling compares the observed data with data
computed from every prior model, so it needs those first.` Next step: `The Forward page is not built yet. Make the data in
Python with integrate.prior_data_gaaem (or prior_data_anemone or prior_data_simpeg), then choose the new PRIOR file
here.` plus `Choose another PRIOR` (focuses the select). No Copy as Python snippet (ADR-0014: run bars only). Run,
preview and estimate are off.

## 3. Sampling, compute and Advanced

Group `Sampling`:

- `N_use`: `x-nullable`, `minimum: 1`. `Library default` = all: hint `Uses all {N} realizations of the PRIOR.` (the
  signature's 100,000,000,000 means "all"). A larger value is not an error: the library clamps it (R:353), hint `The PRIOR
  has {N}; larger values use all.` Smaller values draw a random subset once for all soundings (IO:448); hint `Fewer
  realizations do not lower the memory of loading: the library reads all {N} first.` (R-U22)
- `nr`: default 1000, `minimum: 1`; hint `Posterior samples kept per sounding. The file stores {Ndp} × nr indices: about
  {MB} MB.` (`Ndp` = all soundings of the DATA file, also for a subset run, §6).

Group `Compute` (not Advanced):

- **Backend, read-only line** (owner, ADR-0015): jax whenever it is importable in the worker, else numpy. Text: `Backend:
  jax {version} on {device}` (`CPU`, or the GPU's name) · `Backend: numpy (jax not installed), {n} cores` · `Backend:
  numpy (jax not installed), one core` (Repeatable on). Always passed explicitly (`backend='jax'` / `backend='numpy'` in
  the call text), so `REJECTION_BACKEND` in the user's environment never changes a run (inv §2.1). Not a choice in the
  form; recorded in the provenance.

Advanced (one `More options` disclosure; groups keep their legends):

| Field | Spec | Visible if | Hint |
|-------|------|------------|------|
| `Repeatable (one core, slower)` | checkbox, default off; on sends `parallel=False` | backend numpy | `One core: the same seed gives the same result on any computer. Off: {n} cores, about 3–4× faster.` |
| `Ncpu` | `x-nullable`, `minimum: 1`; default `Library default: min(cores, 8) = {n} on this computer` (R:254 to R:258) | backend numpy, Repeatable off | `The result depends on the number of cores: the same seed with another Ncpu gives another result.` |
| `dtype` | `float64` (default) · `float32` | backend numpy | `float32 halves the memory of the likelihoods; results change slightly.` |
| `use_N_best` | `minimum: 0`, default 0 (off) | backend numpy | `Only the N samples with the smallest UNWEIGHTED squared residual get a likelihood (not weighted by the noise).` (R-U17) |
| `Nbatch` | `x-nullable`, `minimum: 1`; default `Library default: chosen from free device memory, at most 64` (RJ:270) | backend jax | `Soundings per batch. On a GPU, set it to make a run repeatable.` |
| `T_N_above` | `x-nullable`, `minimum: 1`, default `Library default (10)`; rule `lt` the realizations used, checked against `min(N_use, N)` | `autoT` 1 anywhere (switch off, or a shown row `Auto`) | docstring: `Number of top samples used to estimate the annealing temperature.` Error: `Must be smaller than the realizations used ({n}).` |
| `T_P_acc_level` | `x-nullable`, `exclusiveMinimum: 0`, `exclusiveMaximum: 1`, default `Library default (0.2)` | `autoT` 1 anywhere (switch off, or a shown row `Auto`) | docstring: `Target acceptance probability level used to estimate the temperature.` |
| `normalize_likelihood` | checkbox, default on | always | `Keep on to compare evidence (EV) between soundings and hypotheses; compute_hypothesis_probability needs it. No effect on T or the samples.` |
| `computeKL` | checkbox, default off (statistics step, I:581) | always | `Also compute the KL divergence between prior and posterior for every model (/M{k}/KL).` |
| `seed` | `x-app`, as prior-generic §4 | always | §7 |

With jax, Advanced shows the line `jax runs are repeatable with the seed; Repeatable (one core) applies to numpy only.` in
place of the numpy-only fields.

Never in the form (inv §6): `progress_callback`, `console_progress`, `showInfo` (worker: -1), `parallel` (only through
Repeatable), `Nchunks` (worker: `= Ncpu`, §7), `post_dir`, `updatePostStat` (always `True`, so the result opens in
Explore, §6), `useRandomData`, `usePrior`, `updateGeometryFromData`, the aliases `Nproc`, `N_cpu`, `N_chunks`,
`id_prior` (slice 1), `f_post_h5` (the output name, `x-app`).

### 3.1 Presets (module-form §4; inv §7)

A preset sets only Sampling, Temperature and Advanced fields; never the files, `Use`, the soundings, the seed or the
output name; `N_use = N` in a source leaves `N_use` at `Library default`. A scalar `autoT` in the source turns the switch of
§2.2 off (with one type: sets the row); a per-type list turns it on and sets rows in table order. The hint under the select names the source (`From
gallery/20_workflow/integrate_workflow.py:341.`).

| Preset | Sets | Source |
|--------|------|--------|
| `Getting started` | one temperature (switch off) | `10_getting_started/integrate_getting_started.py:223` |
| `Workflow (strict temperature)` | `nr` 1000, `T_N_above` 50, `T_P_acc_level` 0.2, one temperature (switch off) | `20_workflow/integrate_workflow.py:341` |
| `Raw material, joint tTEM + boreholes` | `N_use` 200,000, `nr` 1000, `T_N_above` 50, `T_P_acc_level` 0.2, one temperature (switch off) | `85_rawmaterial/integrate_rawmaterial_sdrfelding.py:224` |
| `Daugaard tTEM + boreholes, per-type T` | `nr` 1000, `T_N_above` 50, `T_P_acc_level` 0.2, switch on, row 1 `Auto`, other rows `Fixed` with `T_base` 1 | `85_rawmaterial/integrate_rawmaterial_daugaard.py:309` |
| `Dual data` | `N_use` 100,000, `Ncpu` 8 | `30_data/integrate_dual_data.py:172` |
| `Synthetic case` | `Ncpu` 8, `use_N_best` 0 | `70_synthetic/integrate_synthetic_case.py:121` |
| `Esbjerg` | `Ncpu` 10 | `90_other/integrate_esbjerg.py:74` |

Not offered: calls that only restate defaults (noise, modelling error, merge, linear vs log), the forward comparison
(`45_forward/...:303`, needs `id_prior`), the multi-prior hypotheses (a decision workflow, not part of the Ask tab yet) and `backend='jax'` calls (the
backend is not a form value). `Ncpu` is ignored with jax; applying such a preset says so: `Applied "Esbjerg": 1 value
changed (Ncpu is not used with jax).`

## 4. Which soundings (shared selection model, AGENT.md rule 6; owner: subset runs allowed)

Group `Soundings`, `x-widget: "soundings"` (ADR-0006 amendment 2026-11-11): the value comes from the shared selection,
never typed as free text (R-B3); the server receives file sounding indices and builds `ip_range`. A `<fieldset>` of radios:

- `All soundings ({Ndp})` (default; `ip_range` not sent).
- `Region on the map ({n} soundings)`: the shared `region` of the DATA file. Disabled until a region exists, hint
  `Draw a lasso or box on the map.` The run inverts exactly the soundings the region holds; when the map is strided the
  hint repeats the data browser's `The map shows every {k}th sounding; the region holds the drawn ones.`
- `Line [select]`: the DATA file's LINE ids; choosing one calls `setLine` (the shared `line`), and a line chosen in the map
  selects this option.
- `Index range [first] [last]`: 0-based file indices, inclusive. A form value, not a selection.

Any choice other than All shows under the fieldset (`hint`): `Only these {n} soundings are inverted. The file still has
all {Ndp}; the others are marked "not inverted in this run" in Explore and the Data tab.`

The preview pane carries a **map of the DATA file** (viz-dev: the data browser's map component, not a copy) above the
preview results: soundings in the chosen subset drawn in `--color-accent`, others muted; the preview soundings ringed;
lasso / box tools write `setRegion`; a click writes `setFocus`. No private selection anywhere on the page.

In the call text the subset is exact and compact: `ip_range=np.r_[0:120, 340:512]` (runs of consecutive indices), in
full both in the opened `Show Python` and in the copy; nothing is shortened (the former shortened call line is retired
by ADR-0016: the visible label names only the function).

## 5. Preview: a cheap run on a few soundings

- `x-preview`: the same call with `ip_range` = up to **5 soundings** of the chosen subset (evenly spaced in it; the
  focused sounding replaces the nearest one when it is in the subset), the form's `N_use`, `nr`, seed, temperatures and
  the page's backend; numpy previews run with `parallel=False` (5 soundings; also gives the serial rate for §6). Written
  into a private temp folder (never the project) that holds symlinks to the two inputs, as the run (§2). The statistics
  run as in the real run.
- **Results table** (Tier 2 = numbers read from the preview POST, no new science): one row per preview sounding:
  `sounding` · `LINE` · `T` · `EV` · `CHI2` · `N_UNIQUE` of `nr`. Column hints are the docstring's words (`CHI2`: `reduced
  chi-squared of the posterior samples; about 1 for a good fit`; `T`: `one temperature for all data types; with
  Separate temperature per data type: the largest T of the types`). No colouring by thresholds the library does not define. Each row is a button `Show sounding {i}` that sets
  `focus`. `/EV_post` is not shown (always NaN, R-U10).
- **Figures of the focused preview sounding** (Tier 1, render worker, two tabs): `Data fit` =
  `integrate.integrate_plot.plot_data_prior_post(f_post_h5, i_plot=i)` and `Posterior model` =
  `plot_post_stats(f_post_h5, i_plot=i, im={model})` with the model selector of prior-generic §3. Same figures the
  finished POST shows, so the preview cannot disagree with the result. When a used type's noise is a `Cd`, the Data fit
  caption adds `The library figure draws no ±2σ lines for noise given as Cd.` (R-U13).
- Caption (folded, module-form §6): visible `Library calls: integrate.integrate_rejection,
  integrate.integrate_plot.{plot_data_prior_post | plot_post_stats}` (the figure of the active tab) + `Show Python`
  (`aria-label="Show Python for the preview"`, no Copy button) holding the exact preview calls; visible:
  `Preview: 5 of {n} soundings, not the run.`
- **Timing:** each preview loads the PRIOR's data (all rows, R-U22), which dominates; jax adds about 1 s of compilation.
  `Auto` starts on; when a preview took more than 3 s, `Auto` turns itself off with `role=status` `Auto preview turned
  off: the last preview took 9 s.` `Update` then runs it. Only fields that change the result trigger it (not the output
  name).

## 6. Estimate, run, progress, cancel, result

- **Estimate** (module-form §5; inv §5): `t = t_load + a × N_use × n_soundings × n_values / 38`, with `t_load` and the
  serial rate `a` measured by the latest preview of the same inputs and `N_use`, and per backend: numpy serial `a`;
  numpy parallel `a ÷ (0.35 × Ncpu)` to `a ÷ (0.55 × Ncpu)` (measured: 0.19 µs serial, 0.044 to 0.065 µs on 8 workers
  per realization × sounding); jax `a` as measured by the jax preview, plus 1 s compilation. Plus the statistics step
  (measured per sounding in the preview). Shown as a range: `About 3–6 min with jax on CPU, file about 420 MB, memory
  about 3.1 GB.` Basis: `from the 5-sounding preview, {N_use} × {n_soundings} likelihoods.`
  - Memory = 120 MB + 2 × the bytes of the used types' prior data, all rows (shared-memory copy; `N_use` does not lower
    it) + the statistics step, `os.cpu_count() × 64 × nr × nm × 4 B × 4` (it uses every core of the machine, R-U6).
  - File = `Ndp × nr × 8 B` (`/i_use` has a row for every sounding, also in a subset run) + the statistics of the
    preview per sounding × `Ndp`. Example in the hint when large: `155,820 soundings × nr 1000 = 1.25 GB of indices.`
  - Confirm above 10 s or 1 GB; refusals as module-form §5 (memory, disk, read-only).
- **Progress** from `progress_callback(current, total, info=None)` (the worker's signature accepts both the numpy
  three-argument and the jax two-argument calls, inv §4.6, R-U5), by `info["phase"]` (no `info` = `sampling`):
  | Phase | Text | Steps (inv §4.6) |
  |-------|------|------------------|
  | `initializing` | `Loading the prior data ({N_use} × {values})...` (indeterminate) | once |
  | `sampling` | `Sampling: {done} of {total} soundings` | numpy serial: about 100 (every 1 %); numpy parallel: one per core (`Nchunks = Ncpu`, so coarse); jax: one per batch (≤ 64 soundings) |
  | `saving` | `Writing the result...` | once |
  | `post_processing` | `Computing posterior statistics...` (indeterminate; the library reports nothing finer) | once |
  | `completed` | (the done state) | once |

  `<progress>` with `aria-valuetext` `{done} of {total} soundings`; elapsed time; `Cancel`. With numpy parallel, the hint
  under the bar: `Progress updates once per core ({n} steps).`
- **Run bar: repeatable or not** (owner, ADR-0015; inv §2.5, R-B4). One `hint` line next to the `Library call` label, by case:
  | Case | Text |
  |------|------|
  | numpy, Repeatable on | `Repeatable: seed {seed}, numpy, one core.` |
  | numpy parallel, Linux | `Repeatable with seed {seed} only with the same backend, {n} cores and library version.` |
  | numpy parallel, macOS / Windows | `Not repeatable: parallel workers on this system start without the seed. Tick Repeatable (one core, slower) under More options.` |
  | jax on CPU, or on a GPU with `Nbatch` set | `Repeatable with seed {seed}, jax on {device}.` |
  | jax on a GPU, `Nbatch` at the default | `Not repeatable: jax on the GPU chooses its batch size from free memory. Set Nbatch under More options.` |

  **Correlation note** (numpy parallel only; ADR-0015 "Known issue", R-B5, R-U2), a second `hint` line: `Parallel numpy
  runs share random numbers between cores: each sounding's posterior is right, but sums over many soundings (such as
  region volumes) look more certain than they are. Repeatable (one core) avoids this.` The same sentence is stored in the
  provenance (`notes`) so the Ask tab can show it later.
- **Cancel** (ADR-0015, R-B7): a polite stop first so the library's `finally` frees its shared memory, then a
  process-group kill after 5 s; the server then removes the job's `/dev/shm` segments. Staging removed (a killed run
  writes no POST, R:529); `Cancelled. Nothing was written.`
- **Output name** (`x-app`): the library's pattern `POST_{prior stem}_Nu{N_use}_{autoT tag}.h5` with the *effective*
  `N_use` (not the library's `Nu100000000000`) and the tag of the `autoT` sent (§2.2: `aT1` scalar, `aT1-0` list,
  `_autoT_tag` R:1088),
  plus `_sub{n}` for a subset run (`POST_PRIOR_N100000_Nu100000_aT1-0_sub120.h5`). Updated until the user edits it. The
  pattern names neither the DATA file nor `id_use`, so collisions are common: ADR-0014's `_2` suffix, never overwritten
  (the library opens `f_post_h5` with mode `'w'`; staging protects user files).
- **Opens straight into Explore.** `integrate_rejection` runs `integrate_posterior_stats` itself (`updatePostStat=True`,
  never exposed) and copies the geometry from the DATA file, so the file is complete when placed. Done: `Wrote {name}
  ({MB} MB, {time}).` + `Open {name}` → the POST view (Explore), focus on its heading; the file list marks it `new`.
- **Subset results** (owner: allowed). The library writes a full-length POST: outside `ip_range`, `/T`, `/EV`, `/CHI2`,
  `/N_UNIQUE` and the statistics are NaN, but `/i_use` holds random prior indices (R:384, R-U9). They are shown as **not
  inverted in this run** (§8), never as posteriors.

## 7. Reproducibility: seed, backend, provenance (ADR-0014 extended by ADR-0015)

- `seed` (`x-app`, Advanced, as prior-generic §4): `np.random.seed(seed)` immediately before the call. The library draws
  from numpy's global generator for the `N_use` subset, the initial `/i_use`, the chunk shuffle and every posterior draw
  (inv §2.5).
- jax: the worker imports jax **before** `np.random.seed` (importing jax draws from numpy's global state, R-U12); the
  Copy as Python text does the same (`import jax` line first).
- numpy parallel: the worker passes `Nchunks=Ncpu` explicitly because it passes a callback (with the library's
  `4 × Ncpu` chunks a seeded run is not repeatable, inv §2.5).
- Provenance adds to module-form §5: `backend`, jax version and device (jax), `parallel`, effective `Ncpu`, `Nchunks`,
  `Nbatch`, the multiprocessing start method, `repeatable` (true/false, as the run bar said), the seed, the subset (as
  index runs; the library does not record `ip_range`, R-U11), `id_use`, `temperature` (`"one"` / `"per_type"`) with `autoT` / `T_base` as sent (scalars or lists, §2.2), the
  correlation
  note when it applied, and per input file its project-relative name, size and mtime.

## 8. "Not inverted in this run" (Explore and the Data tab)

A POST of a subset run has rows for every sounding; those outside the run must never look like posteriors.

- **Derivation (backend, ADR-0015 "Which soundings count as not inverted"):** for a POST written by integrate-ui (it
  carries `integrate_ui_provenance`), the subset recorded there decides: `not_inverted` = every row outside the recorded
  index runs; no recorded subset = every sounding inverted. For any other POST (made in Python, or the provenance
  missing or unreadable) the fallback is `not_inverted = ~np.isfinite(/T)` over all `Ndp` rows. The fallback is not a
  guarantee: the library also turns an infinite `T` into NaN (R:508), so an inverted sounding can read as not inverted.
  A POST with neither a recorded subset nor a non-finite `/T` has no such soundings: nothing in this section is shown. The backend serves it once per POST with the file
  facts (`ExploreSummary`, `DataSummary`): `inverted_source` (`provenance` / `T`; null when nothing is not inverted),
  `n_not_inverted` (the file's count), `not_inverted` (the indices as ascending, disjoint, merged half-open runs
  `[start, stop)`, e.g. `[[0, 120], [512, 5120]]`) and `not_inverted_truncated` (true when there are more than 10,000
  runs: only the first 10,000 are sent; `n_not_inverted` stays the full count). Every route and job that reads `/i_use`
  or the statistics (posterior data, region posterior, 3D, Ask probability, percentile, region and volume) skips those rows
  and returns how many it skipped (`n_not_inverted` on its result). The browser never reads `/i_use` rows itself to
  decide. Runs that do not hold together (out of range, unsorted, overlapping, a count that disagrees) draw nothing as
  not inverted: those soundings are NaN and show as missing values.
- **Counts** in every text below use thousands separators (`1,234`).
- **Constant texts:**
  - Tooltip / readout: `Not inverted in this run. Sounding {i} was outside the soundings chosen for {POST name}, so it has
    no posterior: T, EV and the statistics are empty, and its stored samples are random prior samples, not shown.`
  - File-level line (`role=status`, `hint` style, under the POST view's tab bar, on Explore and Data): `This run
    inverted {n} of {Ndp} soundings; the other {k} are shown as not inverted.`
  - Legend entry: `Not inverted in this run ({k})`.
  - With the `/T` fallback, the file-level line adds: ` Decided from non-finite T values (no integrate-ui record of the
    run's soundings).`
  - With `not_inverted_truncated`, the file-level line adds (`{j}` = the stop of the last run sent): ` Only the
    not-inverted soundings before sounding {j} are marked (they form more than 10,000 runs); later ones show as missing
    values.` Soundings from `{j}` on are drawn as values (whether they were inverted cannot be told; a NaN shows as the
    missing colour), and region counts that cannot tell say `At least {k}` (below).
- **Style (tokens only, not colour alone):** three no-value states must stay apart:
  | State | Map point | Section column / cell |
  |-------|-----------|-----------------------|
  | value NaN in an inverted sounding (existing) | filled disk, `noDataRgb` (`--color-text-muted`) | solid `--color-text-muted` |
  | gap (existing, explore-profile) | — | transparent, `--color-surface` shows |
  | **not inverted in this run** | **hollow ring**, 1.5 px `--color-text-muted`, no fill, same radius as data points, drawn beneath the inverted points | **hatched**: `--color-surface` with 1 px `--color-text-muted` lines at 45°, 6 px apart, over the column's cells (terrain-following as other cells) |

  `--color-text-muted` on `--color-surface` is about 7:1 in light and dark (≥ 3:1 for non-text, WCAG 1.4.11).
- **Explore map:** hollow rings as above whatever the colour source (`Mean`, `T`, `CHI2`...); the colour bar's range is
  computed from inverted soundings only (they are the only finite values anyway); legend entry under the colour bar
  with a ring swatch. Hover gives the tooltip; the soundings stay selectable (focus, region, line: the selection model
  is unchanged; the mask is file data, not selection).
- **Explore section:** hatched columns; the section summary adds `{k} of {n} soundings not inverted in this run.`
- **Explore sounding (focus on a not-inverted sounding):** the posterior panels draw nothing and show a `viz-notice`
  (`role=status`) with the tooltip text; the focus readout shows `not inverted in this run` where it shows `T, CHI2`.
- **Explore region** (explore-region): statistics already skip NaN rows; the region summary adds `{k} of the region's
  soundings were not inverted in this run and are left out.` (prefixed `At least ` when the truncated runs cannot tell
  for some of the region); with none inverted the panel says `No sounding of this region was inverted in this run.`
  instead of plots.
- **Data tab** (data-browser): the map as Explore's; the focus readout as above. One data plot: for a not-inverted focus,
  no layer 3 (posterior predicted data) and the caption's posterior sentence becomes `No posterior data: sounding {i}
  was not inverted in this run.`; prior sample and observed data stay. Region mode: layer 3 from inverted soundings only,
  caption `Posterior data from {m} soundings; {k} of the region's soundings were not inverted in this run.` (`m` ≥ 1).
  When no layer 3 is left (`m` = 0), it replaces `None of the region's soundings has posterior predicted data.` with:
  every region sounding not inverted (`k` = region size): `No posterior data: no sounding of this region was inverted
  in this run.`; else `No posterior data: {k} of the region's soundings were not inverted in this run, and none of the
  others has posterior predicted data.`
- **Ask** (formerly Decision, ADR-0018; `ask.md` §4.4) (probability, percentile and region: `QueryResult.n_not_inverted`,
  the percentile job's count, `RegionResult.n_not_inverted`; volume:
  `VolumeResult.n_not_inverted`), shown under the step's result summary as `hint` text, only when `k` > 0:
  - probability, percentile and region: `{k} soundings were not inverted in this run and are left out.` (`k` = 1: `1 sounding was
    not inverted in this run and is left out.`)
  - volume: `{k} soundings of the region were not inverted in this run and are left out.` (`k` = 1: `1 sounding of the
    region was not inverted in this run and is left out.`). The plural form is also the report's line (`jobs/record.py`).
  - The probability map draws these soundings as hollow rings (as Explore), never as P = 0.
  - Before a run (Ask: in the confirm / starting / running status; 3D: appended to the estimate line), when the
    POST has not-inverted soundings: `{k} soundings were not inverted in this run and will be left out.` (`k` = 1: `1
    sounding was not inverted in this run and will be left out.`). After the run the result sentences above replace it.
  - The P summary counts inverted soundings only: `{a} of {n − n_not_inverted} soundings above 0.5` (the denominator is
    never the file's `Ndp` when some soundings were not inverted).
- **3D view** (view-3d, `Voronoi3dMeta.n_not_inverted`): under the caption, `hint` text, only when `k` > 0: the
  probability/region sentence above. They are left out of the prisms (no cell is built for them).
- **409s of subset runs** (the backend's `detail`, constant; the UI keys on it and shows its own text, `role=alert`, in
  place of the step's generic 409 text):
  | `detail` | Where | UI text |
  |----------|-------|---------|
  | `no sounding was inverted in this run` | Ask probability / percentile / region / volume | `No sounding of {POST name} was inverted in this run, so there is no posterior to ask.` |
  | `no sounding was inverted in this run` | 3D build (estimate or start; of the chosen soundings, after `Every Nth`) | `None of the chosen soundings was inverted in this run, so there is no model to build.` |
  | `the seed was not inverted in this run` | Ask region (Next steps, coherent area) | `The seed sounding was not inverted in this run: pick a seed among the inverted soundings (not the hollow rings).` |
- **Keyboard and screen readers:** the map's arrow keys still reach these soundings; the readout (`aria-live`) announces
  the tooltip text. The hatch and ring are decorative; the text carries the meaning.

## 9. Error states

| Situation | Where | Text |
|-----------|-------|------|
| No DATA / no PRIOR in the project | Inputs | `No DATA file in this project.` / `No PRIOR file in this project. Use New prior... first.` |
| PRIOR without forward data / no usable type | form | the notice of §2.3; Run off |
| Width mismatch, missing `/D{k}`, unknown noise model, Gaussian without `d_std`/`Cd` | table row | the reasons of §2.1 (row disabled) |
| No data type checked | table | `Choose at least one.` |
| Region option without a region, empty range, `last < first`, index ≥ `Ndp` | Soundings | `Draw a lasso or box on the map.` · module-form §3 range texts |
| `T_N_above` not below the realizations used | field | `Must be smaller than the realizations used ({n}).` |
| Library `ValueError` (autoT/T_base length, `T_base <= 0`) | run bar / preview | ADR-0013 headline + library message (the form makes these unreachable) |
| Not enough memory for the prior data | run bar | module-form §5 refusal, from the estimate |
| All acceptance probabilities zero (library warns, uses random prior samples) | preview row / done text | `{k} soundings fell back to random prior samples (library warning).` from the worker's captured log |
| Cancelled / failed / read-only / not writable | run bar | module-form §5 |

## 10. Accessibility

Module-form §7 applies (focus on heading, Ctrl+Enter = Run, error summary). Additions: the data types table is a real
`<table>` with `<th scope=col>`; each `Use` checkbox is labelled `Use /D{i} {name}`, each `Temperature` select `Temperature
for /D{i}`, each `T_base` input `T_base for /D{i}`, with its hint as `aria-describedby`. The `Separate temperature per
data type` switch (2+ types) is a native checkbox with `role="switch"`, before the table in focus order, its hint as
`aria-describedby` (§2.2). The subset radios form one
`<fieldset>` (`Soundings`); every subset is reachable without a pointer (All, Line, Index range); Region needs the map
(pointer), which its hint states. Preview rows are buttons; the tabs are `role=tablist`. Progress, estimate and the
repeatability line `role=status`; the no-forward-data notice is a `<section>` with its heading in the page outline, and
focus goes to it only when the user changed the PRIOR. Tab order of the run bar and preview: as module-form §7 (the
`Show Python` summaries take the place of `Copy as Python`, which follows its summary once opened). Map colours: accent vs muted plus ring shape (not colour alone).
Tokens only.

## 11. Implementer split

- **core-dev:** `ModuleSpec` `integrate_rejection` from the inventory (fields of §3, presets of §3.1, `x-per-type`
  temperatures and the one/per-type switch with scalar vs list sending of §2.2, `x-widget: "data_types"` /
  `"soundings"`); input facts route (data types, noise per type, `/D{i}/i_use`
  coverage, widths, `id_prior`, `N`, `Ndp`, LINE ids, match table, backend and device the worker will use); worker
  (staging cwd with symlinks, relative inputs, explicit `backend`, `import jax` before the seed, `Nchunks=Ncpu`,
  `showInfo=-1`, callback `(current, total, info=None)`, polite cancel then kill and `/dev/shm` cleanup, phase texts,
  warning capture); preview job; estimate; call text with `np.r_[…]` and scalar/list temperatures; output name;
  provenance (with `temperature`); the `not_inverted` facts (provenance first, `/T` fallback) and the `/i_use` skipping
  in every route (§8).
- **web-dev:** page via the module shell; `DataTypesTable` (with the switch and Temperature/T_base cells) and `SoundingsChooser`
  widgets; backend line; Repeatable field; no-forward-data notice; preview table and figure tabs; run bar repeatability
  and correlation lines; entry points; auto-preview switch-off; the file-level line of §8.
- **viz-dev:** the DATA map inside the page (subset highlight, preview rings, lasso/box/click through the store); the
  not-inverted ring, hatch, legend entries, readout and notices of §8 in Explore (map, section, sounding, region) and the
  Data tab.
- **qa:** e2e (keyboard path; small run, cancel with no `/dev/shm` leftovers, `_2` collision, open in Explore; seeded
  re-runs give identical `/i_use`, `/T` for Repeatable numpy and for jax on CPU; a subset run shows the not-inverted
  state with the counts of §8), axe light/dark, visual states (three no-value states side by side), preview p95.
- **docs-writer:** `docs/user/` note "Run an inversion" (temperature as the way to vary noise; repeatable runs; subset
  runs).

## 12. Owner questions

Decided 2026-11-11, ADR-0015:

1. Default cores: parallel; `Repeatable (one core, slower)` under Advanced; the run bar says whether a run is repeatable
   (§6, §7).
2. Noise: read-only per data type; varied through per-row `Temperature` Auto/Fixed and `T_base` (§2.1).
3. PRIOR without forward data: text only (§2.3).
4. Subset runs: allowed, `_sub{n}`, "not inverted in this run" in Explore and the Data tab (§4, §6, §8).
5. Backend: jax when installed, else numpy; shown on the page and recorded (§3, §7).
6. One temperature by default: with 2+ data types scalar `autoT=1, T_base=1`; the switch `Separate temperature per
   data type` (default off, hidden with one type) reveals the per-row columns, sent as lists (§2.2).
7. Not inverted: the provenance's recorded subset decides for POSTs integrate-ui wrote; a non-finite `/T` otherwise,
   as a fallback (§8).

No open owner questions on this page.
