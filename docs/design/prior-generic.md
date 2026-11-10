# Prior page: the generic prior (`prior` module, slice 1)

Status: design contract, 2026-11-10 (ux-architect). Owner decision 2026-11-10: Phase 4 starts with a GUI for the generic
prior generators of `integrate_module` (pin `df8eda6`, 1.0.2). It is the first user of the module-form pattern
(`module-form.md`); everything said there holds here and is not repeated. **Exact field lists, defaults, units, ranges and
presets come from parity-scout's verified inventory `docs/parity/modules/prior-generic.md`** (written in parallel); where
this contract names fields it names families and examples, and the inventory wins on any difference.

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
  preview writes nothing to the project) but the run bar says `This project is open read-only; nothing can be written.`
- Selection model (rule 6): the page reads and sets no selection.

## 2. Generator choice

The module choice row (module-form §1) is a `Generator` select; each option is one library function and has its own
`ModuleSpec` (`id` = function name). Option text = the function name; the hint below = its docstring's first sentence.

| Generator (`x-source` root) | Family (docstring) | Typical fields (inventory decides) |
|-----------------------------|--------------------|-----------------------------------|
| `integrate.prior_model_layered` | random number of layers on a regular `dz` grid | `lay_dist`, `NLAY_min`, `NLAY_max`, `NLAY_deg` (visible if `chi2`), `dz`, `z_max`, `save_sparse` |
| `integrate.prior_model_workbench` | layers thickening with depth (`p`), random count | as layered + `z1`, `p`, `nlayers`, `chi2_deg` |
| `integrate.prior_model_workbench_direct` | same number of layers in every model | `nlayers`, `p`, `z1`, `z_max` |
| `integrate.prior_model_smooth` | vertical correlation (Workbench Smooth, L2) | `corr_length`, `sigma_logrho`, `RHO_ref`, `nlayers`, `p` |
| `integrate.prior_model_blocky` | wrapper of `smooth` with `regularization='L1'` | as smooth + `blocky_scale` (no `regularization` field: the wrapper fixes it) |
| `integrate.prior_model_sharp` | wrapper of `smooth` with `regularization='MGS'` | as smooth + `n_jumps_mean` |

- **Default:** `prior_model_layered` (the generator of nearly all library examples).
- **Groups** (`x-group`, proposed in module-form §2), in this order: `Layers`, `Depth grid`, `Resistivity`
  (`RHO_dist`, `RHO_min`, `RHO_max`, `RHO_mean`/`RHO_std` visible if `normal`/`lognormal`, ...), `Regularization`
  (smooth family only), `Size and output` (`N`, output name). Candidates for Advanced: `RHO_threshold`, `save_sparse`,
  `chi2_deg`, the `**kwargs` `compression` / `compression_opts`, `seed`. Never in the form: `showInfo` and
  `progress_callback` (the worker owns them); `f_prior_h5` is the Output field (`x-file {role: PRIOR, direction: out}`,
  `x-via-kwargs`).
- **Switching generator** keeps every value whose field name and type exist in the new spec and are valid there; all
  others take the new defaults. Status (`role=status`): `prior_model_workbench: kept 7 values, 4 are its defaults.`
  The previous generator's values are remembered for the session.
- **Silent corrections made honest:** `prior_model_layered` quietly sets `NLAY_max = NLAY_min` when smaller and
  `NLAY_min = 1` when below 1. The spec states these as `minimum: 1` and the rule `NLAY_min ≤ NLAY_max`, so the values
  shown are the values the library uses (the inventory lists every such correction).
- **Sentinels** the library uses (`nlayers=0` = "use NLAY_min/NLAY_max", or "30" for workbench_direct) are plain numbers;
  the hint carries the docstring's sentence. No special widget.
- **Presets** (module-form §4) from the library examples, e.g. `chi2, NLAY_deg 3, 1–3000 Ω·m`
  (`integrate_workflow_soenderfelding.py`), `uniform 1–8 layers, 1–500 Ω·m` (`gallery/90_other/integrate_esbjerg.py`),
  `uniform 1–5 layers` (`integrate_samsoe.py`). The list and the exact values come from the inventory.

## 3. Live preview

- **What:** `x-preview = {params: {N: 1000}, figure: "integrate.integrate_plot.plot_prior_stats"}`. A `module_preview`
  job runs the chosen generator with the form's values and `N = 1000` into a private temp file, then renders the library's
  own `plot_prior_stats(f_prior_h5, im=<model>, nr=100)` of that file (Tier 1, the render worker of the PRIOR file view).
  It is the same figure the user sees for the finished PRIOR, so the preview cannot disagree with the result's view.
- **Model selector** above the figure: the models of the preview file (`/M1 Resistivity` default, `/M2 sparse - ...`,
  `/M3 Number of layers`, from their `name` attributes). Changing it re-renders the figure only (no new sample).
- **Facts line** under the selector, from the preview file: `/M1 Resistivity: 91 values per model (z 0–90 m) · /M3
  Number of layers: 1 value`. Shapes and names only, read by the backend.
- **Timing:** debounce 600 ms after the last valid change; last wins (the running preview job is cancelled); `Auto`
  default on. Budget: preview p95 ≤ 3 s on the CI machine at N = 1000 (qa measures). The backend caches previews by
  (generator, params, seed), so going back to earlier values is instant.
- **Caption** (module-form §6): `integrate.prior_model_layered(..., N=1000, f_prior_h5=<temp>)` ·
  `integrate.integrate_plot.plot_prior_stats(f_prior_h5, im=1, nr=100)` · `Preview: 1,000 realizations, not the run.`
- **Tier 2 (not in slice 1).** If the Tier-1 preview misses its budget, slice 2 adds a viz-dev view of the preview's raw
  `/M1` realizations vs depth (the `reals` panel's data, PRIOR `clim`/`cmap`), with a golden test against the `reals`
  panel of `plot_prior_stats` on the same file (rule 2). Histograms stay Tier 1 (binning is the library's).

## 4. Seed (reproducibility)

The generators have no seed argument; they draw from numpy's global generator. Proposal: an Advanced field `seed`
(`x-app: true`, integer 0 to 2³²−1), filled with a random value when the page opens and shown; the worker calls
`numpy.random.seed(seed)` right before the library call (preview and run). The seed is in the provenance and in Copy as
Python (`import numpy as np; np.random.seed(…)`). The 1,000 preview realizations are NOT the first 1,000 of the run (the
library draws in N-sized blocks). parity-scout drafts an upstream request for a `seed`/`rng` argument. **Owner question 3.**

## 5. Run: writes a PRIOR into the project

- **Request:** `{kind: "module", module: "prior_model_layered", params, output: "PRIOR_….h5"}`; the inventory's ranges
  bound `N` (proposed maximum 2,000,000, the size of the largest library example; the estimate guards cost, not the cap).
- **Estimate** (module-form §5): seconds, file bytes and peak memory **extrapolated linearly in N from the latest preview
  of the same values** (the preview job measures them); without one, the estimate runs that preview first. Refused when the
  file needs more than the free disk space or the memory more than the available memory. Confirm above 10 s or 1 GB.
- **Progress:** the library's `progress_callback(current, total, {phase, status})`: realizations for some generators and
  phases, percent for others (`workbench_direct`, parts of `smooth`); the server passes `total` and a unit, the bar shows
  `{status}` as its text. Cancel kills the worker; nothing is left in the project.
- **Write path** (needs an ADR amending ADR-0010, which today allows writes only under `decisions/`):
  the output name is reserved in the project root with `O_CREAT|O_EXCL` before the job starts (so two runs or a file that
  appears meanwhile cannot collide); the library writes into a staging file on the same filesystem (a hidden folder the
  scan ignores) because it deletes an existing target itself (`save_prior_model(..., delete_if_exist=True)`); on success
  the worker adds the provenance and the server `os.replace`s staging onto the reservation; on failure or cancel both are
  removed. Never overwrites a file the run did not create. `serve --read-only` and the jobs switch refuse it.
- **Name:** suggested by the backend as `PRIOR_<generator>_N<N>.h5` with the next free `_2`, `_3`…, updated with the
  generator and N until the user edits the name (then left alone). Collision texts: module-form §3. A file that appears
  between the check and the start: the start answers 409 and the run bar shows the same text with `Use {name_2}`.
- **Provenance** (rule 8): root attribute `integrate_ui_provenance` (JSON text) in the written file, with the fields of
  module-form §5. **Owner question 4** (attribute in the library's file, or a sidecar JSON).

## 6. After the run

`Wrote PRIOR_layered_N100000.h5 (41 MB, 6 s).` (example numbers) + `Open PRIOR_layered_N100000.h5`. The file list rescans; the new file
appears in the PRIOR group with a `new` badge (`.badge--prior`, this session only). `Open` selects it: the existing PRIOR
file view (inspector with the provenance under the attributes, `plot_prior_stats` with the model selector); focus goes to
the file view's heading. The Prior page keeps its values for a next run.

## 7. Error states

| Situation | Where | Text |
|-----------|-------|------|
| Invalid values | form | module-form §3; no preview, no estimate |
| Preview failed (`library_error`) | preview pane | `The preview could not be made.` + library message (ADR-0013); Run still possible |
| Preview timed out / out of memory | preview pane | the `JOB_FAILURE` texts; `Update` retries |
| Name taken / not a plain name | Output field | module-form §3 |
| Not enough disk / memory | run bar | module-form §5 "refused" |
| Read-only project, jobs off | run bar | module-form §5 "refused" |
| Run failed | run bar | headline by `error_code` + library message; `Nothing was written.` |
| Cancelled | run bar | `Cancelled. Nothing was written.` |
| Library unavailable | page | the app's `INTEGRATE library unavailable` line; the page shows no form |
| Spec missing for the pinned library | page | `This library version has no {fn}.` (spec route 404) |

## 8. Implementer split

- **orchestrator:** the ADR for the module write path (amends ADR-0010); the ADR-0006 amendment for `x-group`, `x-presets`,
  `x-preview`, `x-app`; the owner questions below.
- **parity-scout:** `docs/parity/modules/prior-generic.md` (fields, defaults, units, ranges, visibility, presets with their
  example lines); ledger rows `planned` → `covered`; upstream drafts: a seed argument; the default names of
  `prior_model_workbench` without `.h5` and with the typo `PROPR_WB_UNIFORM` (no effect on us: we always pass `f_prior_h5`).
- **core-dev:** the six `ModuleSpec`s from the inventory; `GET /api/modules`, `GET /api/modules/{id}`; `POST
  /api/modules/{id}/call` (server validation, call line, Python text, suggested free name; no job); job kinds
  `module_preview` and `module` with estimate, worker (seed, `progress_callback`, cancel), write path, provenance;
  backend tests incl. the shared rule vectors, nothing written on cancel/failure, collision race, read-only, the call text
  equals the call made.
- **web-dev:** the generic `SpecForm` renderer and widgets (module-form §2–4, §7), the module page shell and run bar
  (`useJobSlot`, lifted to project level), the preview pane (Tier-1 image, model selector), the entry points, after-run open.
- **viz-dev:** nothing in slice 1 (Tier-2 preview only if slice 2 is triggered, §3).
- **qa:** e2e (keyboard-only path of module-form §7; small run, cancel, collision; open the result), axe in light and dark,
  visual states (pristine, errors, Advanced open, confirm, running, failed, done), perf (preview p95, form render time).
- **docs-writer:** `docs/user/` note "Create a prior" (generators, preview, cost, where the file goes, provenance).

## 9. Owner questions (also in the hand-off)

1. **Copy as Python for module actions?** Rule 10 requires it for actions; you removed it from views. Proposal: on module run
   bars only (module-form §5).
2. **New files in the project:** the run writes `PRIOR_….h5` into the project ROOT (never overwriting), a second write path
   next to `decisions/` (ADR amending ADR-0010). Root, or a subfolder such as `priors/`?
3. **Seed:** the worker seeds numpy's global generator with a recorded seed (§4), plus an upstream request. Agreed?
4. **Provenance:** an attribute added to the library-written PRIOR file, or a sidecar `PRIOR_….h5.provenance.json`?
