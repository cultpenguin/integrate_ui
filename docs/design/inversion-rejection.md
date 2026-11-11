# Inversion page: rejection sampling (`inversion` module, slice 1)

Status: design proposal, 2026-11-11 (ux-architect). Second user of the module-form pattern (`module-form.md`; everything
there holds and is not repeated); reference implementation: the generic prior (`prior-generic.md`, `src/web/src/modules/`).
Follows [ADR-0014](../decisions/ADR-0014-module-outputs-into-the-project.md) (project root, never overwrite, staging,
`integrate_ui_provenance`, seed, Copy as Python on run bars only) and [ADR-0006](../decisions/ADR-0006-forms.md) with its
2026-11-10 amendment. Library: `integrate.integrate_rejection` (pin `df8eda6`, read from `integrate/integrate_rejection.py`).
**Exact fields, defaults, ranges, Advanced membership and presets come from parity-scout's inventory
`docs/parity/modules/inversion-rejection.md` (in progress); marked [inv] below. The inventory wins on any difference.**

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

- `f_data_h5`: `x-widget: file`, role DATA. `f_prior_h5`: `x-widget: file`, roles PRIOR and PRIOR-with-data
  (`prior_data` in the manifest). PRIOR options without any `/D{i}` end with ` (no forward data)`; they stay choosable so
  the page can say why it cannot run. Default: the file the page was opened from, else the newest of each role.
- Both are passed to the library **as project-relative paths, with the worker's working directory = the project root**.
  The library stores them verbatim as `f5_prior` / `f5_data` in the POST file, and `integrate_posterior_stats` (and our
  Explore resolver) open them relative to it; absolute or staging-relative paths would break Explore.
- **Data types table** (new widget `x-widget: data-types`, one row per `/D{i}` of the DATA file; needs an ADR-0006
  vocabulary amendment): `<table>` with caption `Data types in {data file}`; columns `Use` (checkbox) · `/D{i}` + `name`
  attr · `noise_model` and what the file holds (`gaussian, d_std per value` / `gaussian, full Cd` / `multinomial`) ·
  `values` (d_obs columns) · `PRIOR match`. Match = the PRIOR has `/D{id_prior}` (from the DATA file's `/D{i}/id_prior`,
  else `i`, as `load_data` resolves it) with the same number of columns. Text: `/D1, 40 values ✓` or the reason
  (`PRIOR has no /D2.` · `PRIOR /D1 has 38 values, DATA /D1 has 40.`). A row without a match is unchecked and disabled;
  its reason is the checkbox's `aria-describedby`. Sent as `id_use=[…]` (always explicit). Checked rows with no match
  cannot exist, so `load_prior_data` never meets a missing key.
- **Noise is read-only here.** `integrate_rejection` has no noise argument: the likelihood uses `d_std` / `Cd` from the
  DATA file. The table shows it; the group hint says `Noise comes from the DATA file. To change it, make a new DATA file.`
  (Owner question 2.)
- **No usable PRIOR** (no `/D{i}` at all, or no row matches): the form below `Inputs` is replaced by a notice
  (`role=status`, `--color-surface`, kind edge `--color-kind-forward`): heading `This PRIOR has no forward-modelled data`;
  body `{prior} holds prior models (/M1 …) but no data computed from them (/D1). Rejection sampling compares the observed
  data with data computed from every prior model, so it needs those first.` Next step: `The Forward page is not built yet.
  Make the data in Python with integrate.prior_data_gaaem (or prior_data_anemone / prior_data_simpeg), then choose the new
  PRIOR file here.` plus `Choose another PRIOR` (focuses the select). Run, preview and estimate are off. (Owner question 3.)
- `id_prior` override (compare DATA `/D1` with PRIOR `/D2`): an Advanced column `Compare with PRIOR` in the same table,
  a select per row (`as in the DATA file (/D1)` default, then the PRIOR's `/D{j}` with matching width). Sent only when
  changed, as the dict form `id_prior={1: 2}`. [inv: confirm it is worth slice 1.]

## 3. Sampling and temperature

Group `Sampling`: `N_use` (`x-nullable`; on `Library default` the hint says `Uses all {N} realizations of the PRIOR.`; a
larger value is not an error: the library caps it, the hint says `The PRIOR has {N}; larger values use all.`) · `nr`
(posterior realizations kept per sounding, library default 1000; drives the file size).

Group `Temperature` (library terms in labels, docstring hints):
- `autoT` select `1` / `0` (hint: `1 estimates T per sounding from the likelihoods; 0 uses T_base.`) · `T_base`
  (`exclusiveMinimum: 0`, default 1, visible if `autoT` in `0`; hint `T_base = 1 is no annealing.`).
- `One temperature per data type` checkbox, shown only with 2 or more data types in use. On: `autoT` / `T_base` move into
  the data types table as one `T` cell per row (`auto` or a number) and are sent as lists in `id_use` order. Its hint is
  the docstring's warning: `autoT=[1,1] (one T per data type) differs from autoT=1 (one T for all).`
- Advanced [inv]: `T_N_above`, `T_P_acc_level`, `use_N_best`, `normalize_likelihood`, `dtype` (`float32` hint: about 1.7×
  faster, EV and T change by about 1e-7), `parallel`, `Ncpu` (`x-nullable`; library: min(cores, 8)), `backend` (§7),
  `Nbatch` (visible if `backend` in `jax`), `seed` (§7). Never in the form: `progress_callback`, `console_progress`,
  `showInfo` (worker: -1), `updatePostStat` (always the default `True`, §6), `post_dir`, `Nchunks`, `f_post_h5` (the
  output name, `x-app`).

## 4. Which soundings (shared selection model, AGENT.md rule 6)

Group `Soundings`, a custom widget `x-widget: soundings` (ADR-0006 amendment) that becomes `ip_range`. Radio group:
- `All soundings ({Ndp})` (default; `ip_range` not sent).
- `Region on the map ({n} soundings)`: the shared `region` of the DATA file. Disabled until a region exists, hint
  `Draw a lasso or box on the map.` The run inverts exactly the soundings the region holds; when the map is strided the
  hint repeats the data browser's `The map shows every {k}th sounding; the region holds the drawn ones.`
- `Line [select]`: the DATA file's LINE ids; choosing one calls `setLine` (the shared `line`), and a line chosen in the map
  selects this option.
- `Index range [first] [last]`: 0-based file indices, inclusive, as the library's `ip_range`. A form value, not a selection.

The preview pane carries a **map of the DATA file** (viz-dev: the data browser's map component, not a copy) above the
preview results: soundings in the chosen subset drawn in `--color-accent`, others muted; the preview soundings ringed;
lasso / box tools write `setRegion`; a click writes `setFocus`. No private selection anywhere on the page.

In the call text the subset is exact and compact: `ip_range=np.r_[0:120, 340:512]` (runs of consecutive indices;
the call line shortens it to `ip_range=np.r_[0:120, …] (5,120 soundings)`, Copy as Python has all of it).

## 5. Preview: a cheap run on a few soundings

- `x-preview`: the same call with `ip_range` = up to **5 soundings** of the chosen subset (evenly spaced in it; the
  focused sounding replaces the nearest one when it is in the subset), `parallel=False`, the form's `N_use`, `nr`, seed,
  backend, into a private temp folder (never the project; the worker's cwd is still the project root so `f5_prior` /
  `f5_data` resolve, §2). Posterior statistics run as in the real run.
- **Results table** (Tier 2 = numbers read from the preview POST, no new science): one row per preview sounding:
  `sounding` · `LINE` · `T` · `EV` · `CHI2` · `N_UNIQUE` of `nr`. Column hints are the docstring's words (`CHI2`: `reduced
  chi-squared of the posterior samples; about 1 for a good fit`). No colouring by thresholds the library does not define.
  Each row is a button `Show sounding {i}` that sets `focus`.
- **Figures of the focused preview sounding** (Tier 1, render worker, two tabs): `Data fit` =
  `integrate.integrate_plot.plot_data_prior_post(f_post_h5, i_plot=i)` (observed vs prior and posterior data: the first
  thing a geophysicist checks) and `Posterior model` = `plot_post_stats(f_post_h5, i_plot=i, im={model})` with the model
  selector of prior-generic §3. Same figures the finished POST shows, so the preview cannot disagree with the result.
- Caption: the exact preview calls and `Preview: 5 of {n} soundings, not the run.`
- **Timing:** each preview loads the PRIOR's data (`N_use` × values), which dominates. `Auto` starts on; when a preview
  took more than 3 s, `Auto` turns itself off with `role=status` `Auto preview turned off: the last preview took 9 s.`
  `Update` then runs it. Only fields that change the result trigger it (not the output name).

## 6. Estimate, run, progress, cancel, result

- **Estimate** (module-form §5), from the latest preview of the same inputs and `N_use`: `load` (prior data, measured) +
  `n_soundings × t_per_sounding` (serial, measured) ÷ cores + statistics time (measured per sounding). Shown as a range:
  perfect speed-up on `Ncpu` cores to half of it: `About 3–6 min on 8 cores, file about 420 MB, memory about 3.1 GB.`
  Basis: `from the 5-sounding preview, {N_use} × {Ndp} likelihoods.` Memory = prior data of the used types × 2 (the library
  copies it into shared memory) + per-core likelihood arrays; file = `nr` × soundings × 8 B (`/i_use`) + statistics per
  sounding from the preview. Confirm above 10 s or 1 GB; refusals as module-form §5. Limits per field [inv].
- **Progress** from `progress_callback(current, total, info)`, by `info.phase` (constant texts, counts from the callback):
  `initializing` → `Loading the prior data ({N_use} × {values})...` (indeterminate) · `sampling` → `Sampling: {done} of
  {total} soundings` (serial: about 100 steps; parallel: per chunk of soundings; jax: per batch) · `saving` → `Writing the
  result...` · `post_processing` → `Computing posterior statistics...` (indeterminate; no finer report exists) ·
  `completed`. `<progress>` with `aria-valuetext` `{done} of {total} soundings`; elapsed time; `Cancel`.
- **Cancel** stops the whole process tree (the numpy backend runs a `multiprocessing` pool). The worker first gets a
  polite stop so the library's `finally` frees its shared-memory segments (on Linux a hard kill leaves them in
  `/dev/shm`), then a hard kill after 5 s. Staging removed; `Cancelled. Nothing was written.`
- **Output name** (`x-app`): the library's own pattern `POST_{prior stem}_Nu{N_use}_{autoT tag}.h5`
  (`POST_PRIOR_layered_N100000_Nu100000_aT1.h5`), with the *effective* `N_use` (the library would put
  `Nu100000000000` for its default), plus `_sub{n}` for a subset. Updated until the user edits it. Never overwritten:
  the library opens `f_post_h5` with mode `'w'`, so the staging path of ADR-0014 is what protects user files.
- **Opens straight into Explore.** `integrate_rejection` runs `integrate_posterior_stats` itself (`updatePostStat=True`,
  never exposed) and copies geometry from the DATA file, so the file is complete when placed. Done: `Wrote {name} ({MB} MB,
  {time}).` + `Open {name}` → the existing POST view (Explore), focus on its heading; the file list marks it `new`.
- **Subset results**: the library writes a full-length POST: soundings outside `ip_range` have `T`, `EV`, statistics =
  NaN, **but `/i_use` holds random prior indices for them**. Explore must show those soundings as `not inverted in this
  run` (grey, no posterior realizations, no posterior data in the data browser), decided by non-finite `/T`. (Handoff
  core-dev + viz-dev; upstream draft parity-scout.)

## 7. Reproducibility: seed and backend (ADR-0014 extended)

- `seed` (`x-app`, Advanced, as prior-generic §4): `np.random.seed(seed)` immediately before the call. The library draws
  from numpy's global generator for the `N_use` subset of the PRIOR, the sounding shuffle and every posterior draw.
- `backend` (Advanced): `numpy` (default) · `jax` (only when importable in the worker; else the option reads `jax (not
  installed)` and is disabled). **Always passed explicitly** (`backend='numpy'` in the call text), so a
  `REJECTION_BACKEND` set in the user's environment can neither change a run nor make Copy as Python behave differently.
  For `jax` the worker imports `integrate.integrate_rejection_jax` **before** `np.random.seed` (importing jax perturbs
  numpy's random state; parity-scout confirms), and the Copy as Python text does the same import first.
- **Repeatable or not** (read from the code; parity-scout to confirm by test): bit-identical re-runs need numpy with
  `parallel=False` (or `Ncpu=1`). With the parallel pool, workers inherit one random state and soundings reach them in
  scheduling order (Linux fork); on macOS and Windows (spawn) workers are not seeded at all. jax: same key from the seed,
  device rounding may differ. The run bar says which applies: `Repeatable with seed 271828.` or `Not bit-for-bit
  repeatable: parallel sampling.` (Owner question 1.)
- Provenance adds to module-form §5: `backend`, jax version and device (jax), effective `Ncpu`, `parallel`, the
  multiprocessing start method, `repeatable` (true/false), and per input file its project-relative name, size and mtime.

## 8. Error states

| Situation | Where | Text |
|-----------|-------|------|
| No DATA / no PRIOR in the project | Inputs | `No DATA file in this project.` / `No PRIOR file in this project. Use New prior... first.` |
| PRIOR without forward data / no matching type | form | the notice of §2; Run off |
| Width mismatch of one type | table row | `PRIOR /D1 has 38 values, DATA /D1 has 40.` (row disabled) |
| No data type checked | table | `Choose at least one.` |
| Region option without a region, empty range, `last < first`, index ≥ `Ndp` | Soundings | `Draw a lasso or box on the map.` · module-form §3 range texts |
| Library `ValueError` (autoT/T_base length, `T_base <= 0`, `id_prior`) | run bar / preview | ADR-0013 headline + library message (the form should make these unreachable) |
| Not enough memory for the prior data | run bar | module-form §5 refusal, from the estimate |
| All acceptance probabilities zero (library warns, uses random prior samples) | preview row / done text | `{k} soundings fell back to random prior samples (library warning).` from the worker's captured log |
| Cancelled / failed / read-only / not writable | run bar | module-form §5 |

## 9. Accessibility

Module-form §7 applies (focus on heading, Ctrl+Enter = Run, error summary). Additions: the data types table is a real
`<table>` with `<th scope=col>`; each `Use` checkbox is labelled `Use /D1 {name}`. The subset radios form one
`<fieldset>` (`Soundings`); every subset is reachable without a pointer (All, Line, Index range); Region needs the map
(pointer), which is stated in its hint. Preview rows are buttons; the tabs are `role=tablist`. Progress and estimate
texts `role=status`; the no-forward-data notice is a `<section>` with its heading in the page outline, and focus goes to
it only when the user changed the PRIOR. Map colours: accent vs muted plus ring shape (not colour alone). Tokens only.

## 10. Implementer split

- **orchestrator:** ADR-0006 vocabulary amendment (`x-widget: data-types`, `x-widget: soundings`); ADR-0014 addendum
  (provenance fields of §7, output name with `_sub{n}`); owner questions below.
- **parity-scout:** the inventory [inv] (fields, ranges, Advanced, presets from gallery calls); seed tests (serial vs
  parallel vs jax); upstream drafts: random `/i_use` outside `ip_range`, parallel RNG seeding, a `seed` argument.
- **core-dev:** `ModuleSpec` `integrate_rejection`; `GET` input facts (data types, noise, widths, `id_prior`, `N`, `Ndp`,
  LINE ids, match table); worker (cwd = project root, relative inputs, explicit `backend`, jax import before seed,
  polite cancel then kill, phase texts, warning capture); preview job (temp folder, render worker resolves inputs);
  estimate; call text with `np.r_[…]`; output name; provenance; Explore and data routes marking non-finite `/T`.
- **web-dev:** page via the module shell; `DataTypesTable` and `SoundingsChooser` widgets; no-forward-data notice;
  preview table and figure tabs; entry points; auto-preview switch-off.
- **viz-dev:** the DATA map inside the page (subset highlight, preview rings, lasso/box/click through the store);
  `not inverted in this run` in Explore and the data browser.
- **qa:** e2e (keyboard path; small run, cancel with no `/dev/shm` leftovers, `_2` collision, open in Explore; serial
  seed re-run gives identical `/i_use`, `/T`), axe light/dark, visual states, preview p95 on the test project.
- **docs-writer:** `docs/user/` note "Run an inversion".

## 11. Owner questions (open; detailed with examples in the ux-architect report of 2026-11-11)

1. Default: fast parallel runs (not bit-for-bit repeatable) or repeatable one-core runs? (§7)
2. Noise read-only here (changed later on the Add-data page), or a noise step on this page that writes a new DATA file? (§2)
3. PRIOR without forward data: text only, or also a Copy-as-Python snippet of the forward call? (§2)
4. May a run on a subset (lasso, line, range) write a POST file with the other soundings left empty? (§4, §6)
5. Offer the `jax` backend in slice 1 (when installed), or numpy only? (§7)
