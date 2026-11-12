# Prior page: the generic prior (`prior` module, slice 1)

Status: design contract, 2026-11-10 (ux-architect); owner decisions of 2026-11-10 folded in
([ADR-0014](../decisions/ADR-0014-module-outputs-into-the-project.md) and the "Amendment 2026-11-10" of
[ADR-0006](../decisions/ADR-0006-forms.md)). Owner decision 2026-11-10: Phase 4 starts with a GUI for the generic prior
generators of `integrate_module` (pin `db571a7`, 1.0.2). It is the first user of the module-form pattern
(`module-form.md`); everything said there holds here and is not repeated. **Exact field lists, defaults, units, ranges,
visibility and presets come from parity-scout's verified inventory
[`docs/parity/modules/prior-generic.md`](../parity/modules/prior-generic.md)** (§4 per function, §6 rules and visibility,
§6.1 groups, §7 presets); this contract follows it, and the inventory wins on any difference.

## 1. Where it lives (entry point)

There is no Pipeline home yet. Today the app is one project view: the file list (`H5Browser`, groups PRIOR / DATA /
POSTERIOR) on the left and the selected file's view (`section.inspection`) on the right (`ProjectView.tsx`).

- **Entry:** a `New prior...` button (`.button`) in two places: the project header next to `Close project`, and the
  PRIOR group heading of the file list (shown even when the group is empty, so an empty folder offers it).
  Later the same page opens from the Pipeline home's Prior lane and the palette command `New prior...`.
- **The page replaces the file view** in the right area (wide layout, `project-body--wide`); the file list stays. The file
  list marks no file as selected while the page is open. Choosing a file leaves the page; its values, preview and a running
  job are kept for the session (module-form §5), and `New prior...` brings it back as it was. `Close` (top right of the
  page) returns to the file that was selected before, or to the empty view.
- **Read-only project** (`can_save` false, `serve --read-only`) or jobs switched off: the page opens and previews (the
  preview writes nothing to the project); Run is hidden and the run bar says
  `This project is open read-only; nothing can be written.` (ADR-0014 "Switches"). The folded Python (`Show Python`, with Copy as Python inside) stays
  available.
- Selection model (rule 6): the page reads and sets no selection.

## 2. Generator choice

The module choice row (module-form §1) is a `Generator` select; each option is one library function with its **own
`ModuleSpec`** (`id` = function name; ADR-0006 amendment: one spec per library function). Option text = the function
name; the hint below = its docstring's first sentence.

**Offered (owner, ADR-0014), in this order:**

| Generator (`x-source` root) | Family (docstring) | Fields (inventory §4, §6) |
|-----------------------------|--------------------|---------------------------|
| `integrate.prior_model_layered` | random number of layers on a regular `dz` grid | `lay_dist`, `NLAY_min`/`NLAY_max` (visible if `lay_dist` in `uniform`), `NLAY_deg` (visible if `chi2`), `save_sparse`; `z_max`, `dz`; `RHO_dist` (`log-uniform`, `uniform`, `normal`, `lognormal`), `RHO_min`, `RHO_max`, `RHO_mean`/`RHO_std` (visible if `RHO_dist` in `normal`, `lognormal`), `RHO_threshold` |
| `integrate.prior_model_smooth` | vertical correlation (L2) | `nlayers`, `p`; `z1`, `z_max`, `dz`; `RHO_dist` (`lognormal`, `log-uniform`, `uniform`), `RHO_min`, `RHO_max`, `RHO_threshold`; `corr_length`, `sigma_logrho`/`RHO_ref` (visible if `RHO_dist` in `lognormal`) |
| `integrate.prior_model_blocky` | wrapper of `smooth` with `regularization='L1'` | `nlayers`, `p`; `z1`, `z_max`, `dz`; `RHO_min`, `RHO_max`, `RHO_threshold` (no `RHO_dist` and no `RHO_ref`: L1 uses neither; the top layer is log-uniform on [`RHO_min`, `RHO_max`]); `blocky_scale` |
| `integrate.prior_model_sharp` | wrapper of `smooth` with `regularization='MGS'` | `z1`, `z_max`, `dz`; `RHO_dist` (`log-uniform`, `uniform`, `normal`, `lognormal`), `RHO_min`, `RHO_max`, `RHO_mean`/`RHO_std` (visible if `normal`, `lognormal`), `RHO_threshold`; `n_jumps_mean` |

All four share `Size and output`: `N`, the output name, `compression`, `compression_opts` (visible if `gzip`), `seed`.

- **Left out:** `prior_model_workbench` and `prior_model_workbench_direct`, deprecated upstream at `db571a7`
  (inventory §0.1 C4, C7: `DeprecationWarning`, superseded by smooth/blocky/sharp and layered). Upstream's own frontend
  and API docs no longer surface them either.
- **Log-normal (inventory §0, C1):** layered offers `lognormal` with median `RHO_mean` and log-std
  `RHO_std/RHO_mean` (the same definition as sharp); `RHO_mean` and `RHO_std` are visible for `normal` and `lognormal`.
  `RHO_mean` hint adds `For 'lognormal' it is the median.`, `RHO_std` hint adds
  `For 'lognormal' the log-standard deviation is RHO_std / RHO_mean.`
- **Enum strings, one vocabulary:** `'lognormal'` everywhere it is offered (layered, smooth, sharp), the docstrings'
  spelling; `'log-normal'` is the library's alias and is never offered. Smooth (L2) offers `lognormal`, `log-uniform`,
  `uniform` only (the library rejects anything else, C9).
- **Blocky (C10):** no `RHO_ref` field (L1 no longer reads it). `RHO_min` / `RHO_max` hints add
  `The top layer is drawn log-uniform on [RHO_min, RHO_max].`
- **`RHO_dist` default for smooth and sharp:** the branch's native value (`'lognormal'` for smooth, `'log-uniform'` for
  sharp) instead of the library's `None`; it gives the same result (inventory §6.1) and keeps `x-visible-if` simple.
- **Default generator:** `prior_model_layered` (the generator of nearly all library examples).
- **Groups** (`x-group`, ADR-0006 amendment), in this order, each spec showing only its own fields:
  `Layers` (`lay_dist`, `NLAY_min`, `NLAY_max`, `NLAY_deg`, `nlayers`, `p`, `save_sparse`) · `Depth grid` (`z1`, `z_max`,
  `dz`) · `Resistivity` (`RHO_dist`, `RHO_min`, `RHO_max`, `RHO_mean`, `RHO_std`, `RHO_threshold`) · `Regularization`
  (smooth family: `corr_length`, `sigma_logrho`, `RHO_ref` (smooth only), `blocky_scale`, `n_jumps_mean`; `RHO_ref` is the process
  centre, not a bound) · `Size and output` (`N`, output name, `compression`, `compression_opts`, `seed`).
- **Advanced** (`x-advanced`, inventory §6): `RHO_threshold`, `save_sparse`, `compression`, `compression_opts`, `p`, `z1`,
  `dz`, `seed`. `z_max` stays visible. Inside the Advanced details the same group legends repeat (module-form §2).
- **Never in the form:** `showInfo` and `progress_callback` (the worker passes `showInfo=-1` and its own callback),
  `regularization` (fixed by each spec), `f_prior_h5` as a field (the app's output name, `x-app`, fills it; the worker
  always passes it explicitly). The spec builder never passes a key that is not in the spec (all four swallow unknown keys).
- **Switching generator** switches the spec and keeps every value whose field name and type exist in the new spec and
  are valid there; all others take the new defaults. Status (`role=status`, example numbers): `prior_model_smooth:
  kept 6 values, 9 are its defaults.` The previous generator's values are remembered for the session.
- **`N` limit (owner):** `maximum: 2000000`. Above it the field error `Must be at most 2,000,000.` and the hint
  `integrate-ui makes priors of at most 2,000,000 realizations; for more, use Copy as Python.` (The library examples go up
  to 4,000,000, inventory B5; the cap is the owner's, not the library's.) The cost estimate (§5) guards time and size
  below the cap.
- **Silent corrections made honest** (inventory §6.1): layered quietly raises `NLAY_max` to `NLAY_min` and lifts
  `NLAY_min` to 1; the spec states `minimum: 1` and the rule `NLAY_min le NLAY_max`, so the values shown are the values
  used. `RHO_min` and `RHO_max` are hard clip bounds for every draw (U4): their hints end with
  `Also a hard clip bound: values outside are set to the bound.` `RHO_threshold`'s hint says the effective minimum is
  `max(RHO_min, RHO_threshold)`.
- **Sentinel `nlayers`** (smooth, blocky): the library's default `0` means 30. The spec uses `minimum: 1`, default `30`
  (the same result), and the hint says `The library default 0 means 30.` No special widget.
- **Rules** (`ModuleSpec.rules`, inventory §6): `NLAY_min le NLAY_max` (layered; skipped while `lay_dist` is `chi2`,
  because the fields are hidden), `RHO_min lt RHO_max` (all), `z1 lt z_max` (smooth family), `dz lt z_max` (layered,
  smooth family). Single-field ranges as inventory §6 (`RHO_min > 0` unconditional: stricter than the library for
  `uniform`, harmless). A rule with a hidden field or a field on "Library default" is not evaluated (ADR-0006 amendment).

### Presets (module-form §4)

From inventory §7, values exactly as listed there. A preset sets only fields of its generator's spec and never `N`, the
seed or the output name; the hint under the preset select shows the source and the source's N (`From
gallery/90_other/integrate_esbjerg.py:50, N = 50,000 there.`).

- **layered:** `Getting started (1 to 5 layers, wide rho)`, `Chi2 layers, 3 dof`, `Chi2 layers, 4 dof`,
  `Daugaard generic`, `Esbjerg` (the uniform call), `Fixed 8 layers`, `Fixed 5 layers`, `Synthetic 3-layer case`,
  `Gaussian-noise case`, `Chi2, 2 dof`, `Kasper noise`, and the three layered calls of
  `gallery/90_other/integrate_priors.py` (lines 76, 93, 110). The `Merge-prior set` (four variants of one script) is
  not offered.
- **smooth / blocky / sharp:** one each, `gallery/90_other/integrate_priors.py` lines 142, 159, 174 (with that script's
  `z_max = 90`, `dz = 1`, `RHO_min = 1`, `RHO_max = 500`).

## 3. Live preview

- **What:** `x-preview = {params: {N: 1000}, figure: "integrate.integrate_plot.plot_prior_stats"}`. A `module_preview`
  job runs the chosen generator with the form's values, the form's seed and `N = 1000` into a private temp file (never
  the project), then renders the library's own `plot_prior_stats(f_prior_h5, im=<model>, nr=100)` of that file (Tier 1,
  the render worker of the PRIOR file view). It is the same figure the user sees for the finished PRIOR, so the preview
  cannot disagree with the result's view.
- **Model selector** above the figure: the models of the preview file by their `name` attributes (`/M1 Resistivity`
  default, `sparse - depth-resistivity`, `Number of layers`); the index of "Number of layers" depends on `save_sparse`
  (U9), so the selector lists names, never assumes `/M3`. Changing it re-renders the figure only (no new sample).
- **Facts line** under the selector, from the preview file: `/M1 Resistivity: 91 values per model (z 0–90 m) · /M3
  Number of layers: 1 value`. Shapes and names only, read by the backend. With `lay_dist='chi2'` and for sharp the width
  of the sparse model depends on the largest draw, so the line adds `(width varies with the sample)` there.
- **Timing:** debounce 600 ms after the last valid change; last wins (the running preview job is cancelled); `Auto`
  default on. Budget: preview p95 ≤ 3 s on the CI machine at N = 1000 (qa measures). The backend caches previews by
  (generator, params, seed), so going back to earlier values is instant.
- **Caption** (module-form §6, folded per ADR-0016): visible `Library calls: integrate.prior_model_layered,
  integrate.integrate_plot.plot_prior_stats` + closed `Show Python` (`aria-label="Show Python for the preview"`, no Copy
  button) holding `integrate.prior_model_layered(..., N=1000, f_prior_h5=<temp>)` and
  `integrate.integrate_plot.plot_prior_stats(f_prior_h5, im=1, nr=100)`; visible: `Preview: 1,000 realizations, not the
  run.`
- **Tier 2 (not in slice 1).** If the Tier-1 preview misses its budget, slice 2 adds a viz-dev view of the preview's raw
  `/M1` realizations vs depth (the `reals` panel's data, PRIOR `clim`/`cmap`), with a golden test against the `reals`
  panel of `plot_prior_stats` on the same file (rule 2). Histograms stay Tier 1 (binning is the library's).

## 4. Seed (reproducibility) — decided 2026-11-10 (ADR-0014)

- The generators have no seed argument; they draw from numpy's global generator. The form has the field `seed` under
  Advanced, group `Size and output` (`x-app: true`, `type: integer`, 0 to 2³²−1). Hint:
  `Set by integrate-ui, not a library argument. The same seed and values give the same prior with this library version.`
- **Default:** a new random integer when the page opens and after each finished run; editable. A seed the user typed is
  kept until the user changes it (it is not replaced after a run).
- The worker calls `np.random.seed(seed)` immediately before the library call (preview and run). The seed is saved in the
  provenance (§5) and appears in Copy as Python as `np.random.seed(<seed>)`.
- The 1,000 preview realizations are NOT the first 1,000 of the run (the library draws in N-sized blocks); the preview
  caption says `not the run`.
- parity-scout's upstream request for a `seed` argument (inventory U13) is drafted, not filed.

## 5. Run: writes a PRIOR into the project root — decided 2026-11-10 (ADR-0014)

- **Request:** `{kind: "module", module: "prior_model_layered", params, output: "PRIOR_….h5"}`; `params` includes `seed`.
  The server re-validates against the spec (`N ≤ 2,000,000`, rules) and refuses with the field texts of module-form §3.
- **Estimate** (module-form §5): seconds, file bytes and peak memory **extrapolated linearly in N from the latest preview
  of the same values** (the preview job measures them), after subtracting the fixed start-up cost (import, scipy for the
  smooth copula, about 1 s; inventory §6.1), else it overshoots. Without a preview, the estimate runs that preview first.
  Refused when the file needs more than the free disk space or the memory more than the available memory. Confirm above
  10 s or 1 GB.
- **Progress:** the library's `progress_callback(current, total, {phase, status})`. Units (inventory §6.1): realizations
  for layered; percent for smooth and blocky (three coarse steps); sharp switches between percent and realizations. The
  server passes `total` and a unit per report, the bar shows `{status}` as its text and never assumes one scale. Cancel
  kills the worker; nothing is left in the project.
- **Where the file goes (owner):** the project **root**, next to the DATA and POST files; no subfolder. A new file only,
  **never an overwrite**.
- **Write path** (ADR-0014): the worker runs the library call in a fresh interpreter with `f_prior_h5` = a fresh staging
  path inside the project, `.integrate-ui-staging/<job id>/out.h5`, so the library's own delete-if-exist can only hit a
  file the job made. After success and provenance, the server reserves the final name with `O_CREAT|O_EXCL|O_NOFOLLOW`
  and `os.replace`s the finished file onto it. On cancel, failure or server restart the job's staging folder is removed;
  the file scan ignores `.integrate-ui-staging/` and the server cleans leftovers at startup.
- **Name:** suggested by the backend as `PRIOR_<generator>_N<N>.h5` (e.g. `PRIOR_layered_N100000.h5`), updated with the
  generator and N until the user edits the stem (then left alone). Same slug rules as ADR-0010; texts in module-form §3.
  If the name is taken when the file is placed, the server appends `_2`, `_3`, …; the done text then names the file it
  wrote and adds `{name} already existed.`
- **Provenance (owner): inside the h5.** After the library call the worker adds the root attribute
  `integrate_ui_provenance` (JSON text) with the fields of module-form §5; nothing else in the library-written file
  changes. No sidecar file.
- **Copy as Python (owner; folded 2026-11-12, ADR-0016):** the run bar shows `Library call: integrate.{generator}` and a
  closed `Show Python` disclosure; inside it the `<pre>` shows, and its `Copy as Python` copies, the backend's text, the
  same text stored in the provenance's call field. Example:

  ```python
  import numpy as np
  import integrate

  np.random.seed(2718281828)
  integrate.prior_model_layered(
      lay_dist="chi2",
      NLAY_deg=4,
      RHO_min=1,
      RHO_max=3000,
      N=100000,
      f_prior_h5="PRIOR_layered_N100000.h5",
  )
  ```

  The output name is the project-relative final name (run it in the project folder), never the staging path.

## 6. After the run

`Wrote PRIOR_layered_N100000.h5 (41 MB, 6 s).` (example numbers) + `Open PRIOR_layered_N100000.h5`. The file list
rescans; the new file appears in the PRIOR group with a `new` badge (`.badge--prior`, this session only). `Open` selects
it: the existing PRIOR file view (inspector with `integrate_ui_provenance` shown under the attributes, `plot_prior_stats`
with the model selector); focus goes to the file view's heading. The Prior page keeps its values for a next run and gets
a new seed (§4).

## 7. Error states

| Situation | Where | Text |
|-----------|-------|------|
| Invalid values (incl. `N` above 2,000,000) | form | module-form §3; no preview, no estimate |
| Preview failed (`library_error`) | preview pane | `The preview could not be made.` + library message (ADR-0013); Run still possible |
| Preview timed out / out of memory | preview pane | the `JOB_FAILURE` texts; `Update` retries |
| Name taken / not a plain name | Output field | module-form §3 |
| Not enough disk / memory | run bar | module-form §5 "refused" |
| Read-only project, jobs off | run bar | module-form §5 "refused"; Run hidden |
| Project folder not writable (403) | run bar | `This project folder is not writable; nothing can be written.` |
| Run failed | run bar | headline by `error_code` + library message; `Nothing was written.` |
| Cancelled | run bar | `Cancelled. Nothing was written.` |
| Library unavailable | page | the app's `INTEGRATE library unavailable` line; the page shows no form |
| Spec missing for the pinned library | page | `This library version has no {fn}.` (spec route 404) |

## 8. Implementer split

- **orchestrator:** done (ADR-0014; ADR-0006 amendment 2026-11-10).
- **parity-scout:** done: `docs/parity/modules/prior-generic.md`. Next: ledger rows of the four offered generators
  `planned` → `covered` when shipped, workbench and workbench_direct `excluded(deprecated upstream at db571a7)`; upstream drafts (seed U13, the rest of §8 of the inventory).
- **core-dev:** the four `ModuleSpec`s from the inventory (groups, Advanced, visibility, rules, presets, `x-preview`,
  `x-app` seed and output name, `N` maximum 2,000,000); `GET /api/modules`, `GET /api/modules/{id}`; `POST
  /api/modules/{id}/call` (server validation, the function name for the `Library call` label, Python text, suggested free name; no job); job kinds
  `module_preview` and `module` with estimate, worker (seed, `showInfo=-1`, `progress_callback`, cancel), staging write
  path and provenance (ADR-0014); backend tests per ADR-0014 "Consequences" plus the shared rule vectors and "the call
  text equals the call made".
- **web-dev:** the generic `SpecForm` renderer and widgets (module-form §2–4, §7), the module page shell and run bar
  (`useJobSlot`, lifted to project level) with the folded Python (`Show Python`, `Copy as Python` inside), the preview
  pane (Tier-1 image, model selector), the entry points, after-run open.
- **viz-dev:** nothing in slice 1 (Tier-2 preview only if slice 2 is triggered, §3).
- **qa:** e2e (keyboard-only path of module-form §7; small run, cancel, collision `_2`; open the result; seed re-run gives
  identical `/M*`), axe in light and dark, visual states (pristine, errors, Advanced open, confirm, running, failed,
  done), perf (preview p95, form render time).
- **docs-writer:** `docs/user/` note "Create a prior" (generators, preview, seed, cost, the file in the project root,
  provenance, Copy as Python).

## 9. Owner questions: decided 2026-11-10 (ADR-0014)

All four questions of the first draft are answered and folded in above: Copy as Python on module run bars only (§5,
module-form §5); new files in the project root, never overwriting (§5); seed field under Advanced, applied with
`np.random.seed` and saved (§4); provenance as the attribute `integrate_ui_provenance` inside the h5 (§5). No open
owner question remains in this contract.
