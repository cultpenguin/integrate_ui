# ADR-0015: Running the rejection sampler from the GUI

Status: Accepted 2026-11-11 (owner answers of 2026-11-11, asked with examples; extends ADR-0014 to POST output and
amends ADR-0006). Design: `docs/design/inversion-rejection.md`; verified inventory:
`docs/parity/modules/inversion-rejection.md` (blockers R-B1 to R-B7, upstream drafts R-U1 to R-U22).

## Decision (owner answers marked "owner")

- **Backend (owner): jax whenever it is installed, numpy as the fallback.** The worker always passes `backend=`
  explicitly, so `REJECTION_BACKEND` never changes a run silently. The page shows the backend that will be used
  (`jax` or `numpy (jax not installed)`), and the POST file records it. For jax, the worker imports jax before it
  seeds numpy (jax draws from numpy's global random state on import; upstream note 13).
- **Cores (owner): parallel by default,** with "Repeatable (one core, slower)" under Advanced. The run bar says
  whether the run is repeatable. Repeatability is promised only for the same backend, `Ncpu`, chunking and library
  version; with a progress callback the worker passes `Nchunks=Ncpu` (inventory R-B4). The provenance records
  backend, `parallel`, `Ncpu`, `Nchunks` and the seed.
- **Noise and temperature (owner).** `integrate_rejection` has no noise argument; the page shows each data type's
  noise from the DATA file read-only. The noise is varied through the temperature: each data-type row has
  `Temperature: Auto / Fixed` (default Auto = library `autoT=1`) and `T_base` (default 1, used when Fixed), with the
  hint "noise std × √T_base" (T_base = 9 is noise std × 3). `id_use`, `autoT` and `T_base` are sent per data type
  (inventory R-B2).
- **One temperature by default (owner, 2026-11-11).** With several data types the default is ONE automatic
  temperature for all of them (scalar `autoT=1`, `T_base=1`, as the gallery examples). A switch "Separate
  temperature per data type" enables the per-row Auto/Fixed and `T_base` columns, sent as lists. The Copy as Python
  text and the provenance show exactly what was sent (scalar or lists).
- **Which soundings count as "not inverted".** For a POST written by integrate-ui, the subset recorded in its
  provenance decides; for any other POST, a non-finite `/T` (the library also turns an infinite `T` into NaN, so this
  is a fallback, not a guarantee).
- **PRIOR without forward-modelled data (owner):** a notice that names the next step in text only (use
  `integrate.prior_data_gaaem` / `_anemone` / `_simpeg` in Python, then choose the new PRIOR). No Copy as Python
  outside run bars (ADR-0014).
- **Subset runs (owner): allowed.** The soundings come from the shared selection (all, lasso/box region, line, index
  range; AGENT.md rule 6; never a free text field, R-B3). The output name gets `_sub{n}`. Soundings outside the
  subset are shown as "not inverted in this run" in Explore and the Data tab (decided by a non-finite `/T`), never as
  posteriors (their `/i_use` holds random prior rows).
- **Write path (extends ADR-0014 to POST).** Same rules: project root, never overwrite, staging, provenance attribute
  `integrate_ui_provenance`, Copy as Python on the run bar. Because the library stores `f5_prior`/`f5_data` as
  passed and `integrate_posterior_stats` opens them relative to the working directory, the worker runs in its
  staging folder with symlinks to the two project files and passes project-relative names; the finished POST is
  moved into the root, where those relative names resolve (R-B6). `integrate_posterior_stats` runs inside the call
  (`updatePostStat=True`), so the result opens straight in Explore.
- **Cancel.** A polite stop first, then a process-group kill after 5 s; the server then removes the job's
  `/dev/shm` segments, which the library's shared-memory pool leaves behind on a kill (R-B7).
- **Files.** A PRIOR with forward-modelled data for a DATA file's `/D{i}` is checked across files (number of values
  per type, `id_prior`) before Run is enabled (R-B1). New form widgets (the data-type table, the soundings chooser)
  are an ADR-0006 amendment below.

## Known issue the owner should know (not decided here)

In the default parallel numpy path all pool workers inherit the same random state, so the posterior samples of
different soundings are correlated (inventory R-B5, upstream R-U2: 200 identical soundings gave 50 distinct rows).
Per-sounding results are valid, but sums across soundings (e.g. Decision region volumes) understate their spread.
The fix belongs upstream (seed each worker from a `SeedSequence`); until then the run bar of a parallel numpy run
shows a one-line note, and the jax path is preferred (owner's backend choice).
