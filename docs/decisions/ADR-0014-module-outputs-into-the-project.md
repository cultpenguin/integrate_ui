# ADR-0014: Module runs write their output files into the project

Status: Accepted 2026-11-10 (owner decisions of the same day, asked with examples; amends ADR-0010, which allowed
writes only below `decisions/`). First user: the generic prior (`docs/design/prior-generic.md`,
`docs/design/module-form.md`, inventory `docs/parity/modules/prior-generic.md`).

## Context

Phase 4 lets the user create library files from the GUI, starting with a PRIOR from a generic prior generator. The
library writes the file itself (`f_prior_h5=`), deletes any existing file at that path first (`delete_if_exist=True`),
has no seed argument, and returns `None` without writing when called inside a `multiprocessing` child. ADR-0010 made
`POST /api/project/decisions` the only write path, below `decisions/` only.

## Decision (owner answers 2026-11-10 marked "owner")

- **Second write path: module runs.** A finished module job (first: a generic prior) adds ONE new file to the project
  **root** (owner), next to the DATA and POST files. Nothing else changes: viewing, scanning, figures and previews stay
  read-only, and decisions keep their own folder.
- **Never overwrite.** The default name comes from the module (prior: `PRIOR_<generator>_N<N>.h5`); the user may edit
  the stem (same slug rules as ADR-0010). If the name is taken, the server appends `_2`, `_3`, … The final name is
  reserved with `O_CREAT|O_EXCL|O_NOFOLLOW` and the finished file is `os.replace`d onto the reservation (atomic).
- **Staging.** The library writes to a fresh staging path inside the project, `.integrate-ui-staging/<job id>/out.h5`
  (a real directory, created by the server, never a symlink), so its own delete-if-exist can only hit a file the job
  made. The file reaches its final name only after the run succeeded and provenance is written. On cancel, failure or
  server restart the staging folder of that job is removed; a leftover `.integrate-ui-staging/` is ignored by the file
  scan and cleaned at startup.
- **Worker.** The library call runs in a fresh interpreter (`subprocess`, as the existing jobs; never a
  `multiprocessing` child). Only keys of the module's spec are passed (the generators silently ignore unknown keys).
  The output name is always passed explicitly.
- **Seed (owner).** The library has no seed argument. The worker calls `np.random.seed(seed)` immediately before the
  library call; the form shows `Seed` under Advanced (default: a new random integer per run, editable). Tested by
  parity-scout: same seed + same parameters + same library version reproduces all generators exactly. An upstream
  request for a `seed` argument is drafted (not filed).
- **Provenance inside the file (owner).** After the library call, the worker adds the root attribute
  `integrate_ui_provenance` to the h5 file: a JSON string with `schema` (`integrate-ui-provenance/1`), the module id,
  the exact library call as text, all parameters sent, the seed, the `integrate` version and git SHA, the app version,
  and the UTC start and end time. Nothing else in the library-written file is changed.
- **Copy as Python (owner).** Module run bars carry a "Copy as Python" button that copies the same call text that is
  stored in the provenance (imports, `np.random.seed(seed)`, the library call with the explicit output name). This is
  how AGENT.md rule 10 is met for actions. Views (Explore, Data, Decision, 3D, region panels) keep no such button
  (owner decisions 2026-10-22 and 2026-11-10).
- **Limits.** Per module, from the parity inventory; prior: `N` at most 2,000,000 (owner), refused above with a
  message. A cost estimate (time, file size, memory) is shown before Run; above 10 s or 1 GB the user confirms.
- **Generators offered (owner):** `prior_model_layered`, `prior_model_smooth`, `prior_model_blocky`,
  `prior_model_sharp`. `prior_model_workbench` and `prior_model_workbench_direct` are left out until their upstream
  bugs (inventory U5, U6) are fixed.
- **Switches.** As ADR-0010: no module writes with `--read-only`, or when jobs are disabled; the UI hides Run then.
  Refuses with a constant 403 when the project folder is not writable.

## Consequences

- The app has two write paths, both user-triggered, atomic, never overwriting and switchable. Tests must prove: a
  failed or cancelled run leaves no file at a final name and no staging folder; the library's delete-if-exist cannot
  reach a user file; a name collision yields `_2`; the provenance attribute equals the copied Python text; the
  whole-suite folder-hash check still holds for every read route and preview.
- A new PRIOR shows up in the existing file list (role PRIOR) and opens in the existing PRIOR view.
- The project manifest (`integrate_project.json`) is not written by this ADR; lineage is read from the provenance
  attribute on demand, like decision records.

## Known limits

- The same single-user TOCTOU limits as ADR-0009/ADR-0010 (path-based checks; no `O_NOFOLLOW` on Windows).
- `np.random.seed` reproduces only while the library draws all its random numbers from numpy's global generator; a
  library change could break it silently. The golden test of the prior module re-runs a seed and compares bytes of
  `/M*`, so such a change is caught at the next pin bump.
