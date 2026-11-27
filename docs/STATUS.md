# STATUS — handoff note

Last updated: 2026-11-27. Read the progress notes from the top (newest first), then `AGENT.md`, `docs/ROADMAP.md` and
`docs/PLAN.md`.

**Where to pick up (2026-11-27):** the Ask tab (ADR-0018) replaced Decision and is pushed to `origin/main`; the owner
is testing it. Open after the owner's test: `docs/design/ask.md` update for the status light and the two panes
(ux-architect); e2e + axe + visual tests of the Ask tab (qa); a reviewer pass; the user page "Ask a question in words"
(docs-writer); "Show Python" lacks the `query_plot` line; the owner's answer on the agent model plan (Sonnet for
docs-writer / parity-scout / qa / small web-dev tasks, a shorter "Before you start"; would amend ADR-0003).

## Progress note 2026-11-27: the Ask tab (ADR-0018, plan `docs/superpowers/plans/2026-11-27-ask-tab.md`)

- Decision becomes **Ask**: two panes, "Your question" on the left and "How the AI understood it" on the right.
  "Run the query automatically" is on by default: translate (`query_from_text`), then evaluate with no confirm box
  (the estimate shows in the progress line, with Cancel). Answers are a probability map (`hot_r`, 0 to 1, as
  `query_plot`) or P5/P50/P95 maps (`viridis`, one shared scale, as `query_percentile_plot`).
- One app-wide "AI model" setting, folded by default. Order: env key (Claude, OpenAI, Gemini, Mistral), then the
  first local Ollama model, else it opens. A typed key lives in React memory only. A green/yellow/red light shows the
  connection; an `llm_test` job (`query_test_llm`) runs once per session in the background.
- The Query JSON is editable: Run this JSON (no AI call), Save, and Load (`save_query` format). A 422 is shown at the
  field path. The old area/volume/comparison steps are kept under the folded "Next steps".
- Backend: job kinds `llm_test` and `percentile` (`map?percentile=`), `GET /api/llm` (alias `/api/decision/llm`),
  structured `text_query_failure`, and field-level 422s. Golden tests in `tests/golden/ask_map/`. Parity rows and
  upstream-request drafts 18 to 23 (not filed).
- Small web tasks (status light, two panes) ran on Sonnet with narrow briefs: 84k and 65k tokens, clean results.

**Where to pick up (2026-11-20):**
- Local `main` is 19 commits ahead of `origin/main` (posterior-only UI, Decision area/volume, questions in words,
  Qt desktop + native 3D, Windows fixes + installer). The owner tests from `main`. Push `main` only on the word "push".
- Branch `windows/ci` is pushed (owner allowed `windows/**` pushes for the Windows CI); green on run 44629809459.
- Waiting for the owner: a test of the setup .exe on a real Windows PC (Qt window, WebGL views, "Open in native
  viewer"). Then, the owner's choice: code signing, a smaller installer (trim Qt; litellm optional), the
  `integrate-ui view3d` CLI (ADR-0012), save-to-project of a whole-survey volume, the web "Save to project" UI.
Everything below the line "Historical notes" is older and kept for the record; where it contradicts this top, this top wins.

## Progress note 2026-11-19 (night): Windows CI and the Windows installer (branch `windows/ci`, pushed)

- Owner OK'd pushing a branch for Windows CI. `.github/workflows/windows.yml` runs on `windows/**` pushes: the backend
  and desktop tests on `windows-2025` (green on run 44629809459: 1939 passed, 77 skipped = `posix_only`), and the
  `installer` job: `src/desktop/packaging/windows/build.py` (standalone Python 3.13 + the app wheel with the UI +
  integrate_module at the pin with `--no-deps` + `runtime-requirements.txt`), Inno Setup (`integrate-ui.iss`,
  per-user, Start menu, uninstaller), silent install, `smoke.py` against the installed copy (UI, Explore, 3D build,
  a question), artifact `integrate-ui-windows-setup` (setup 375 MB; 1.7 GB installed). Not code-signed (SmartScreen).
- Owner decisions: no jax (no inversion in the GUI yet), no GA-AEM (GPL; `[tool.uv] override-dependencies` drops
  `ga-aem-forward-win` everywhere). Also not shipped: SimPEG, Jupyter, geoprior1d (never loaded by the posterior UI).
- Windows bugs found and fixed: the HDF5 signature was read in text mode (no file was HDF5 on Windows); symlinks and
  directories named `*.h5`; a long asset URL was a 500; a worker's progress write could fail its job (WinError 5 on
  `os.replace` while the server reads); worker trees end with `taskkill /T` (`integrate_ui/processes.py`); the
  desktop window holds the backend in a Windows job object.
- Not yet: a manual run on a real Windows desktop (Qt window, WebGL, the native viewer); code signing; trimming
  PySide6's unused Qt parts; the `windows.yml` jobs are not part of the `main` gate (ci.yml is Linux only).

## Progress note 2026-11-19 (evening): Qt desktop window + native 3D viewer (ADR-0017)

- Owner chose: a Qt window around the SAME UI, plus a native pyvistaqt 3D viewer (not a second Qt UI).
  `uv sync --extra desktop` (PySide6 6.12 with WebEngine, pyvistaqt 0.14), then `uv run integrate-ui-desktop [FOLDER]
  [--read-only]` (`src/desktop/integrate_ui_desktop/app.py`). Checked on Linux/Wayland: Explore (WebGL map) and 3D
  (vtk.js) render in Qt WebEngine. NOTE: a plain `uv sync` removes the extra again.
- 3D tab: "Open in native viewer" -> `POST /api/jobs/{id}/native-view` (view state = `Voronoi3dViewState`, now a
  backend model) -> `adapter/native_view.py` opens a `BackgroundPlotter` in its own process with the library's
  `voronoi_columns_to_grid` + `plot_voronoi_3d` (sliders) / `plot_voronoi_slices`, camera converted (z x z_scale).
  The library plots were checked on the owner's display with a 782k-cell Daugaard grid; the full click path
  (button -> route -> window) is covered by tests with the window start replaced, not clicked by hand yet.
- Open: installers, Windows/macOS child lifetime, `integrate-ui view3d` CLI, golden test web vs native.

## Progress note 2026-11-19 (afternoon): questions in words (LLM)

- "Write the question in words (LLM)" in Decision step 1 and "Write the material in words (LLM)" in step 2: the
  library's `query_from_text` as job kind `text_query` (worker process). The answer is checked against the query schema
  and only fills the form; the user reads the LLM's interpretation and runs the filled form. `GET /api/decision/llm`
  lists LiteLLM availability, provider key NAMES, and model suggestions (current Claude models + the Ollama server's
  models); default `anthropic/claude-opus-5-5` when `ANTHROPIC_API_KEY` is set, else the first Ollama model that runs
  on the server (not `:cloud`). A typed key: memory only in the browser, sent with the one request, kept by the
  registry only until the worker starts (worker environment, popped at once), scrubbed from error text.
- Checked with the owner's Ollama (`qwen3.8:latest` / `qwen3.6:latest`) on the Daugaard XLS posterior: 11-71 s per
  translation, correct classes (coarse sand/gravel = class 5). Not tested against the Anthropic API (no key here).
- Upstream note to draft: the library passes `OLLAMA_HOST` to LiteLLM without adding `http://`.

## Progress note 2026-11-19 (later): Decision tab = optional area, then volume (owner design)

- Modelled on the library example `gallery/85_rawmaterial/integrate_rawmaterial_daugaard.py`. **Step 1 (optional), the
  area:** the whole survey (default), a coherent area (a probability question, default P(cumulative thickness of
  resistivity > 200 > 10 m); the area grows by itself from the clicked sounding with the minimum probability and the
  optional maximum area, about 2 s per update on the 11,693-sounding Daugaard file), or the user's lasso/box (Explore
  map or P map). **Step 2, the volume:** one material (default: coarse classes by class name, e.g. "Coarse
  sand/Gravel/Stone"; else resistivity > 300), P5/P50/P95 volumes as a bar chart (bar = P50, whisker = P5-P95) and a
  table; "Add to the comparison" collects results across areas and posterior files (table + chart).
- **Contract change:** a `volume` job takes `path` instead of `parent` (no question needed) and `region.whole`;
  `VolumeResult.region_source` adds `whole`; `RecordRequest.query_job` is optional (a volume alone); `DecisionRecord`
  `question`/`question_text`/`probability` may be null; `RecordRegion.kind` adds `whole_area`. Saving a whole-survey
  volume to the project (ADR-0010 route) is refused for now ("not supported yet"); that web part was never built.
- Checked in headless Chrome on `85_rawmaterial/DAUGAARD_POST_XLS_EM_BH_N50001_iN2.h5` (served `--read-only`).

## Progress note 2026-11-19: posterior-only UI (owner decision)

- The UI is for POSTERIOR files only for now: `App` renders `ProjectView postOnly`. The file list shows POST files only (no
  type buttons; a line says how many other HDF5 files are not listed), "New prior..." and "Run inversion" are hidden, and a
  POST file has no Data tab. Tabs are now Explore | 3D | Decision (3D moved before Decision, also in the full mode).
- The full mode is still in the code (`postOnly` false, the default of `ProjectView`, which the existing tests use); to bring
  DATA/PRIOR back, drop the `postOnly` prop in `src/web/src/App.tsx`.
- 3D tab: "Fill window" (the view and its control rail cover the browser window) and "Full screen" (the browser's
  Fullscreen API on the same element; falls back to Fill window where refused); Esc or the button goes back, the model
  is not rebuilt. The colourbar and hover line move into the enlarged view. `useFill` in `Voronoi3dPanel.tsx`; while
  enlarged, `html.view3d-filling` lifts the `.inspection` container (it would trap the fixed-position view). Not tried in
  the desktop shell yet.

## Progress note 2026-11-03 (later): data browser, slice 1 (branch `feat/data-browser`, not pushed)

- Owner request: browse OBSERVED data with the prior's data behind and the posterior's predicted data on top. Plan
  `docs/superpowers/plans/2026-11-03-data-browser.md` (owner approved; default = click a point and step with the arrow keys,
  then optionally a line or a polygon; profiles: flight lines first, drawn profiles later). Design `docs/design/data-browser.md`.
- **Backend:** `adapter/data_arrays.py` + `api/data.py`: `GET /api/project/data/{summary,map,line,sounding,prior}` for a DATA
  file (optional `prior=`) or a POST file (its `f5_data`/`f5_prior`); any data type `/D{id}` with its `id_prior`; `NotDataFile`
  -> constant 409. Tests `tests/backend/test_data_api.py` (36, incl. rows equal to `load_data(ii=...)` and `d_pred` equal to the
  rows `plot_data_prior_post` draws, on the real `examples/DATA.h5` / `POST.h5`).
- **Web:** `project/DataBrowser.tsx` + `useDataBrowser.ts` (DATA file view with a PRIOR picker; "Data" tab of a POST file),
  `viz/DataPlot.tsx` (the `plot_data_prior_post` data panel; histogram for one value), `viz/stepFocus.ts` (arrow keys),
  `viz/dataArrays.ts`, `MapView` props `arrowKeys="none"` and `followFocus`. Checked in headless Chrome on the examples folder,
  light and dark.
- **Not done (slice 1):** the Tier-1 figure `plot_data_prior_post` under the Data tab. Slices 2 (data along a line, polygon)
  and 3 (drawn profile) are planned.

## Progress note 2026-11-03: 3D tab (branch `feat/voronoi3d`, not pushed)

- **Upstream:** `integrate_module` `a88db4c` (branch `ui`) adds `post_to_voronoi_columns`, `voronoi_columns_to_grid`,
  `post_to_voronoi_grid`, `plot_voronoi_3d`, `plot_voronoi_slices`. Of soundings at identical X, Y only the first gets a column
  (`n_duplicate`; the DAUGAARD file `DAUGAARD_POST_XLS_BH_N1000005_iN2.h5` has 77). Pin bumped to `4d9c00b` (library 1.0.1); since 2026-11-11 the pin is `db571a7` (library 1.0.2, prior changes; `docs/parity/UPSTREAM.md`).
- **Backend:** job kind `voronoi3d` (estimate with `suggested_stride`), `GET /api/jobs/{id}/voronoi3d` (binary columns,
  ADR-0007), result field `n_duplicate`. The `.vtu` export is its own job kind `voronoi3d_vtu` (worker process, estimate, cancel;
  cap 25 M wedges, lower on small machines; about 450 B/wedge peak memory, 20 B/wedge on disk, 1.1 us/wedge), download
  `GET /api/jobs/{id}/vtu`; the file carries an `integrate_ui_provenance` field. Failed library jobs of every kind carry
  `error_detail`, the library's message (ADR-0013, narrows R67).
- **Web:** "3D" tab (`project/Voronoi3dPanel.tsx`, `Voronoi3dRail.tsx`, `useVoronoi3d.ts`), vtk.js 37.4.2 renderer in a lazy chunk
  (`viz/voronoi3d/`): prisms built in the browser with run merging and covered-face culling, threshold/opacity/exaggeration, X/Y/Z
  slices, picking -> shared focus, camera presets, `.vtu` export job, Copy view state, duplicate-locations line, library message on
  failure. No "Copy as Python" (owner decision 2026-10-22).
- **Golden test (rule 2):** `tests/golden/voronoi3d/` (qa: pyvista reference of 4 thresholds and 7 slices on a 48-sounding case,
  regenerated and compared in pytest) and `src/web/src/viz/voronoi3d/golden.test.ts` (viz-dev: the browser geometry matches, in
  float64 and through the float32 wire path).
- **Decisions:** ADR-0011 (vtk.js, prisms in the browser; Proposed), ADR-0012 (native pyvistaqt viewer later; Proposed),
  ADR-0013 (library error detail; Accepted), design `docs/design/view-3d.md`.
- **Open:** real-GPU timing of threshold changes; `line` per column missing in the result meta; the see-through group keeps some
  hidden internal walls (by design, see viz golden notes); two parallel 25 M-wedge exports could use ~24 GB; Qt viewer (ADR-0012).

## Progress note 2026-10-22, updated at the end of the day (supersedes the older "Where we are" below where they differ)

**What works today (all pushed to `origin/main`, CI green on `2182ff2`):** `uv run integrate-ui serve [FOLDER]` serves the web UI and API
on loopback. No token (ADR-0009 update), no project manifest needed. In the browser: a "Choose folder..." button (in-page folder
browser, recent folders), an automatic scan of the folder for HDF5 files grouped as PRIOR / DATA / POSTERIOR (foldable panel and
foldable groups, type buttons), an inspector (type, attributes, datasets, PRIOR models), the library's own Tier-1 figure per file
(model / data key / sounding selectors), and for POST files an **Explore** tab (WebGL2 map with pan/zoom/lasso/box/value-range
regions, section, sounding view with data, realizations and posterior band, discrete models: Mode / Entropy / class probability,
selected line and focus point drawn on the map, no layout shift while loading) and a **Decision** tab (question form ->
probability map as a job with progress/cancel -> coherent area (`find_coherent_area`) or lasso region -> volumes p5/p50/p95
(`region_volumes`) -> session comparison -> JSON/Markdown export). Owner removed "Copy as Python" (rule 10 in AGENT.md still
mentions it: needs an ADR + owner to change).

**Pushed since the note above (`origin/main` = `f477df5`, CI green on all four jobs):**
- Sounding view: a random sample of PRIOR data is drawn dim behind the posterior curves (`nr_prior`, block `d_prior`, deterministic
  seed; checkbox "Show prior data sample"); posterior predicted data drawn stronger (`PRIOR_ALPHA`, `POSTERIOR_ALPHA` in `SoundingView.tsx`).
- **Colour scale per model** (`adapter/post_arrays.py::_model_scale`, tests `tests/backend/test_colour_scale_rule.py`): the PRIOR's
  `clim`/`cmap` when it defines them (log only if the limits span >= 2 decades); a resistivity without clim keeps the library default
  (10-500, jet, log); any other continuous model (number of layers, altitude...) gets the range of the PRIOR's own values, linear
  unless >= 2 decades and not integer-valued; no PRIOR: the shown values. The metas carry `colour_rule`, `colour_defined_in_prior`,
  `clim_defined`, `cmap_defined`; the colourbar caption says which rule applied (the example PRIORs define no clim/cmap, so
  resistivity shows the library default 10-500). The library's own `plot_feature_2d` uses [10,500] log for EVERY continuous model:
  worth an upstream request (not yet written into `docs/parity/upstream-requests.md`).
- **Fast tests:** `pytest-xdist`, `slow` marker, shared fixtures, BLAS thread limit: full backend suite 440 s -> ~70 s
  (`uv run pytest -n auto -W error -q`), fast loop `uv run pytest -n auto -m "not slow" -q` ~33 s, web tests ~22 s. CI runs `-n auto`.
- Backend of "Save to project" (ADR-0010, corrected to match the code): `POST/GET/DELETE /api/project/decisions*`,
  `GET /api/project/lineage`, saved map/region/polygon routes, staleness (`current / inputs_changed / input_missing`),
  `serve --read-only`, `ProjectSummary.can_save`.

**NOT done: the web part of "Save to project".** Next step: in the Decision tab a "Save to project" button (title + notes), a
"Saved decisions" list for the open POST file (load onto the map without re-running via `/decisions/{id}/map|region|polygon`, add to
the comparison, delete, staleness badge), hide the save buttons when `can_save` is false, and add `can_save: true` to
`testBackend.ts` so the `json_schema_extra` hook on `ProjectSummary` can go. Small open questions: parent-delete policy
(children keep a dangling `parent_id`), save returns 200 not 201.

**How work is run now (owner decision, 2026-10-22):** the lead agent does small and medium changes DIRECTLY (edit, targeted tests,
one real-browser screenshot for visual changes, commit); sub-agents only for large, well-separated work and they are stopped
if they run long (the owner measured and complained about agent wall time). Gate before a push: the full backend command above
+ `npm --prefix src/web run typecheck && npm --prefix src/web test && npm --prefix src/web run build`. Push only on the word "push"
(fast-forward, no file > 1 MB, then wait for CI on the pushed head: look the run up by `--commit <sha>`, a plain "latest run" can be
the previous push).

**Next ideas (owner chooses):** QC panel (CHI2 / evidence), layout design pass (dock) by the ux-architect, natural-language
questions (`query_from_text`, needs an LLM key per request), hypothesis probabilities, real-GPU timing run (needs the owner's
machine), sounding curve through the library (upstream request drafted in `docs/parity/upstream-requests.md`).

**Owner preferences learned (follow them):** fast and simple; no ceremony (no per-task review rounds: gate + a real browser run +
the controller looks at the screenshots); no tokens/auth; no "Copy as Python"; never push without the word "push"
(then: fast-forward, check no file > 1 MB, wait for CI on the pushed head); ask one precise question at a time.

**Known gaps / risks:** SAMSOE-size priors (2,000,000 realizations) exceed the 4 GiB query limit; library plots default
`hardcopy=True` and `plot_profile` writes into POST files (we avoid both, upstream requests drafted); Windows is untested (drive
letters, hidden attribute); timings were measured with software WebGL (no GPU here); ADR-0004/5/6/7 are still "Proposed"
although ADR-0005 (WebGL2 map) and ADR-0007 (raw arrays) are followed in the code; `integrate_module/examples/integrate_project.json`
("S") is a stray file created by one of our early test runs (git-ignored there; the owner may delete it).

## Where we are
**Phase 0 is done** (13 tasks, all on `main`; each task was reviewed on its own, and a final whole-branch review was made; its fixes are in the commits `style(spikes): ruff format` and `docs: phase 0 final review fixes`). The repository is scaffolded.
The local gate is exactly the CI command list: `uv run ruff check .`, `uv run ruff format --check .`, `uv run pytest -W error`,
`uv run python tools/check_boundaries.py .`, `uv run python tools/gen_api.py --check`, `uv run python tools/gen_design.py --check`,
`npm --prefix src/web run typecheck`, `npm --prefix src/web test` (CI also runs `gen:api` with a drift check and `npm --prefix src/web run build`).
Correction: the earlier "gate green" statements for the Phase 0 exit did not include `ruff format --check .` and `pytest -W error`
(the Task 13 gate list omitted them); three spike files then failed `ruff format --check .`, so CI would have failed on `7a467f7`
and `41137aa`. The files were formatted in `style(spikes): ruff format`. The local gate passed on that commit. The owner pushed on 2026-10-20: `origin/main` was `8364179`
(`docs: phase 0 final review fixes`) and the `ci` run on it was green (52 s; checked with `gh run list`). The ADR-0008
apply commit `3092fe8` was pushed later; see "Pushed vs local" below. What exists:

- **Backend skeleton** (`src/backend/integrate_ui`): `adapter.library_info()` (lazy, the only place that imports `integrate`),
  FastAPI `create_app()`, `GET /api/health`, CLI `integrate-ui serve`, which now also serves the built web app same-origin
  (`<package>/web_dist`, else `src/web/dist`) and takes `--port 0` (picks a free port and prints it).
- **Web skeleton** (`src/web`): Vite, React, strict TypeScript, vitest; a page that shows the library version; generated API types.
- **Contract and design pipelines:** `tools/gen_api.py` (OpenAPI -> TypeScript types) and `tools/gen_design.py`
  (`docs/design/tokens.json` -> `tokens.css`), both with `--check`.
- **Parity:** `tools/parity_scan.py`, baseline snapshot and ledger at upstream SHA `0b5e6bf` (library 1.0.0), pin in `docs/parity/UPSTREAM.md`.
- **Agents and guards:** `.claude/agents/` (nine roles), two slash commands, `tools/check_ownership.py` + `.github/agent-ownership.yml`, `tools/check_boundaries.py`.
- **CI:** `ci.yml` (backend, web, guards, drift checks) and `parity-weekly.yml` (cron/manual; has not run yet).
- **Four spikes** under `spikes/` (throwaway evidence, not product code), each ending in an ADR.
- **How to run it today:** see "Running the UI" in `README.md`: build the UI once (`npm --prefix src/web run build`), then
  `uv run integrate-ui serve` serves UI and API on http://127.0.0.1:8000. The two-terminal workflow (`serve` plus
  `npm --prefix src/web run dev`) stays for working on the UI.
- **Wheel with the UI:** `tools/hatch_build.py` bundles `src/web/dist` into the wheel as `integrate_ui/web_dist/`;
  `INTEGRATE_UI_REQUIRE_WEB_DIST=1 uv build --wheel` fails when the dist is missing (never use a plain `uv build`: it builds from an
  sdist without the git-ignored dist). The new `wheel` job in `ci.yml` builds the UI, builds the wheel that way and asserts
  `integrate_ui/web_dist/index.html` and an asset are inside; every job of both workflows is pinned to `ubuntu-24.04`.
  No release has been published, so end users cannot yet install a wheel with the UI.
- **Pushed vs local:** `origin/main` is `21ddbee` (pushed by the controller on the owner's "push", 2026-10-20). `gh run list --repo cultpenguin/integrate_ui`
  (checked 2026-10-20) shows the `ci` workflow completed with success on `8d9570f`, `8364179`, `3092fe8`, `aa15780`, `6b5c388` and `21ddbee`. The run on `aa15780`
  (run 39425254569) passed all four jobs, `guards`, `wheel`, `web` and `backend`; it was the first GitHub run of the `wheel` job (Node and uv setup,
  git install of the library, wheel build with `INTEGRATE_UI_REQUIRE_WEB_DIST=1`, contents assertion, wheel tests with a skip counted as a failure).
  The run on `6b5c388` (run 39441438637) also passed all four jobs; it carries the token and project-path work. The run on `21ddbee` (run 39461993862) passed all four jobs too; it carries the network rule, ADR-0009 acceptance and the project open/list routes. Any commit after `21ddbee` (that includes the CSP and security-headers work and the self-hosted Swagger page) (list them with `git log --oneline 21ddbee..HEAD`) is local only: not pushed, not run by CI. Local so far: hardening part 3 (`serve` refuses a non-loopback `--host` unless `--allow-network`; a typed host name is auto-allowed; ADR-0009 accepted and the owner's decisions of 2026-10-20 recorded in the ADRs, ROADMAP and this file), and project folder slice 1 (manifest, `ProjectService`, and the routes `POST /api/project/open`, `GET /api/project`, `GET /api/project/files`, `POST /api/project/close`; backend only, no web UI yet; plan `docs/superpowers/plans/2026-10-20-project-open.md`).
  `actionlint` was not installed here and not run.
- Commits after `21ddbee` are local, not pushed and not run by CI (`git log --oneline 21ddbee..HEAD` lists them); that includes the HDF5 inspector, slice 1 (`GET /api/project/h5`; plan `docs/superpowers/plans/2026-10-21-h5-inspector.md`) and the web project view, slice 1 (open a folder, scan it for HDF5 files grouped PRIOR/DATA/POSTERIOR, inspect one; no token, no create step; plan `docs/superpowers/plans/2026-10-21-web-project-view.md`; checked in headless Chromium against a real server, light and dark, no console errors, same-origin requests only) and the Explore view, slice 1 (map, section and sounding panel of a POSTERIOR file on one selection; plan `docs/superpowers/plans/2026-10-21-explore-posterior.md`; discrete models (Mode, Entropy, P) done; region selection done (lasso, box, value range, region statistics); the Decision view, slice 1 (probability question, coherent area, volume, comparison and export through worker jobs; plan `docs/superpowers/plans/2026-10-21-decision-slice1.md`); missing: QC, dock layout, saving regions, real-GPU timings, region statistics through the library, library-drawn probability maps).
- Upstream requests for `integrate_module` are drafted in `docs/parity/upstream-requests.md` (text only, nothing sent).

Accepted: ADR-0001 (one TypeScript UI, two shells), ADR-0002 (library pinned by git SHA; CI cannot use `uv sync --no-sources`, see its 2026-10-19 update), ADR-0003 (agent definitions), ADR-0008 (AGENT.md sections 3, 4, 8 and the ownership file synced; accepted by the owner 2026-10-20 as written and applied; a test now fails if the AGENT.md Owns cells and `.github/agent-ownership.yml` drift apart), ADR-0009 (per-launch token and project-rooted paths; accepted by the owner 2026-10-20 as written).

## Decisions from the spikes: all four are Proposed, none is decided
| ADR | Proposes | Status | What settles it |
|-----|----------|--------|-----------------|
| [ADR-0004](decisions/ADR-0004-desktop-shell.md) | Desktop shell: pywebview, the OS engine by default (WebKitGTK/WebView2/WKWebView), Qt as Linux fallback; Tauri not evaluated | Proposed | Owner's 1-minute human check on Linux; Windows and macOS NOT VERIFIED |
| [ADR-0005](decisions/ADR-0005-rendering-stack.md) | Tier-2 views on a small custom WebGL2 layer (CPU brush); mitigations: build on luma.gl, keep a deck.gl renderer behind the same interface | Proposed | Owner confirms the ownership trade-off; run in WebKitGTK/WKWebView; CI budget for 4 CPUs (custom WebGL2 gets 29.1 fps on points and 22.4 fps on cells there) |
| [ADR-0006](decisions/ADR-0006-forms.md) | Schema forms: a small custom renderer over an `x-*` vocabulary; rjsf as fallback | Proposed | Owner picks custom or rjsf; keyboard path not tried |
| [ADR-0007](decisions/ADR-0007-array-transfer.md) | Dense arrays as raw typed-array bytes + `X-Array-Meta` header; Arrow IPC as fallback for mixed tables | Proposed | Owner picks raw or Arrow; network time and the FastAPI binary route not evaluated |

## Phase 1 next steps (details in `docs/ROADMAP.md`)
0. core-dev, FIRST (before any file or job route): local-server threat model. **Part 1 is done and pushed** (on `origin/main`, aa15780): only loopback `Host` values (plus `--allowed-host` names) are served, no CORS, `POST`/`PUT`/`PATCH`/`DELETE` under `/api` must be `application/json` (415 otherwise), `/api/health` no longer exposes the library path, the API docs live under `/api/docs|redoc|openapi.json`, and a non-loopback `--host` warns on stderr (since part 3 it is refused unless `--allow-network` is given, a typed host name is allowed as a `Host`; local, see "Pushed vs local"). **Part 2 is done and pushed** (on `origin/main`, 6b5c388, `ci` green; plan `docs/superpowers/plans/2026-10-20-token-and-project-root.md`): the per-launch bearer token ([ADR-0009](decisions/ADR-0009-local-server-token-and-project-root.md), Accepted 2026-10-20): every `/api` call except `GET` of the three docs paths needs it, `serve` prints an `open:` line with the token in the URL fragment, `INTEGRATE_UI_TOKEN` fixes it. The web client reads the token from that link (kept in `sessionStorage`, fragment removed, also when a new link is opened in an already-open tab), sends it on every call, and the Vite dev proxy adds it from `INTEGRATE_UI_TOKEN` with Vite's CORS handling off; verified in headless Chromium and with `curl` by the implementer and the reviewers (the run logs are in the git-ignored SDD workspace, not in the repository). **Project-rooted paths:** the path service is done locally (`integrate_ui/project/paths.py`: `resolve_inside`, `ProjectRoot`; strict on absolute, drive, UNC, `~`, NUL, backslash, `..`, reserved device names and symlinks leaving the real root; the open-project and list-files routes use it, local), and the `/api/health` `error` text no longer carries absolute paths (`sanitize_error_text`; detail goes to the log). The open-project route and the first file route follow the checklist in ADR-0009 Consequences (done locally). **Gate before any route that returns user data (before the h5 inspector): CSP and self-hosted API-docs assets (owner decision 2026-10-20): done locally 2026-10-21** (strict CSP and security headers on every response; `/api/docs` self-hosted from `swagger-ui-bundle`; ReDoc removed; two token-exempt GET paths; see the ADR-0009 update). See `docs/ROADMAP.md` Phase 1.
1. core-dev: done locally (see above): `serve` serves the built UI, the wheel bundles it (CI `wheel` job), `serve --port 0`. Remaining: the AGENT.md section 8 wording (owner decision 7) and two Minor items listed in `docs/ROADMAP.md`. Owner requirement: end users never need Node or npm.
2. core-dev: project/lineage, jobs, h5 inspector, Tier-1 figure service; array endpoints per ADR-0007 and ModuleSpec fields per ADR-0006, once the owner has picked.
3. parity-scout: fix the scanner's blind spot for kwargs read in delegate functions; draft two upstream issues (git-install submodule defect; option registry).
4. qa and core-dev: CI hardening list (ownership file loaded from the base branch, `parity-weekly.yml` split into a scan job and an issue job, weekly issue de-duplication, Dependabot and pinned uv, a CI-only constraints file, timeouts, one pin-reading script, no hard-coded "1.0.0").
5. ux-architect (first Phase 2 item, before any code uses `--color-accent`): dark-mode accent token fix (R21).

## Open item: remote creation (OPEN-F)
The repo exists at https://github.com/cultpenguin/integrate_ui (private) and `main` was pushed by the owner (remote head
`aa15780` on 2026-10-20; `ci` green on it and on `3092fe8`, `8364179` and `8d9570f`). The owner intends to move it to `AUProbGeo` later
(transfer, then `git remote set-url origin`, then update URLs in `README.md`, `docs/PLAN.md` and this file). That move is the
owner's call and has not happened; no URL was changed in Phase 0.

## Owner decisions pending
1. **ADR-0005:** accept or reject the ownership trade-off of a custom WebGL layer in a TypeScript codebase (AGENT.md section 1 anti-goal); have the S2 harness run in WebKitGTK/WKWebView; decide the CI performance budget for 4-CPU runners.
2. **ADR-0004:** run the 1-minute human check (copy-paste block in the ADR: folder dialog by click, title-bar close leaves no process); say whether Windows/macOS must be checked before the first installer.
3. **ADR-0006:** custom renderer or rjsf (the custom one is code the Python-native owner must be able to maintain).
4. **ADR-0007:** raw typed-array bytes or Arrow IPC for dense arrays.
5. **Repo move to `AUProbGeo`** (transfer, `git remote set-url origin`, URL updates in README, PLAN and this file).
6. Still open from PLAN section 12: B web scope, C decision cockpit v1 scope, D visual identity, E installers and GA-AEM GPL (working defaults in brackets in the historical section below).
7. **AGENT.md section 8:** drop the `later (Phase 1)` marker on the `serve` line (`serve` now serves the web app); this needs an ADR (AGENT.md section 9) and was not edited.

## Decided 2026-10-20 (formerly open owner decisions 8 to 12)
- **ADR-0009** ([per-launch token and project-rooted paths](decisions/ADR-0009-local-server-token-and-project-root.md)): Accepted as written.
- **ADR-0004 shell consequences of ADR-0009:** folded in as an "Update 2026-10-20 (token)" section of ADR-0004 (token generated by the shell and passed in the environment, window URL with `#token=`, authenticated readiness probe, ignore stdout line 2 and the access log, loopback only); ADR-0004 stays Proposed (its own owner decision 2 above is unchanged).
- **Non-loopback `--host`:** refused (exit 2, nothing bound) unless `--allow-network` is given; with the flag `serve` still warns. Built.
- **CSP and self-hosted Swagger assets:** the gate is cleared locally (2026-10-21, not pushed, not run by CI); the h5 inspector may start. Details in the ADR-0009 update and `docs/ROADMAP.md` Phase 1.
- **Hostname `--host` gap:** closed; a typed host name is allowed as a `Host` automatically (with `--allow-network`), so the printed URL works. A typed name is trusted as a `Host`: keep the name under your own DNS; the token still protects the API. Built.

---

# Historical notes (2026-10-18, before Phase 0 started)

## Where we were (historical, 2026-10-18; superseded by the sections above)
Planning phase only. **Nothing is scaffolded** (no git repo, no pyproject, no `.claude/agents/`, no code).
Written so far: `AGENT.md` (operating contract, v2 draft), `docs/PLAN.md` (architecture, UX, agent system, roadmap, v2 draft).
No independent reviewer has read either document.

## Decided (historical; still valid unless the new top says otherwise)
- **Architecture A (2026-10-18):** one TypeScript UI, delivered as a web app (`src/web`) and a desktop shell (`src/desktop`),
  over a Python backend (`src/backend`, package `integrate_ui`). Qt and Python-only UIs are dropped.
- The library's `frontend/` (FastHTML, `ui` branch of `../integrate_module`) is a prototype/reference only, not a seed.
- Two-tier visualization (library figures vs interactive views with golden tests), contract-first API
  (ModuleSpec → JSON Schema → OpenAPI → generated TS), project = folder + manifest, MIT.
- Ten agent roles with path ownership enforced in CI (see AGENT.md §4).

- **Explore layout (2026-10-18, via mockups):** balanced 2×2 dock grid (map / section / sounding / QC), left rail, right inspector,
  bottom job tray, ⌘K palette. Panels remain draggable/tabbable. Mockup sources: `.superpowers/brainstorm/` (gitignore it).

- **Pipeline home (2026-10-18, via mockups):** stage lanes (Data → Prior → Forward → Inversion → Decide) with an optional
  Guided-mode checklist; cards show stale / running / next-step badges; inspector offers next actions. Branches appear as extra cards.

- **Decision cockpit (2026-10-18, via mockups):** live dashboard (A), "for now"; guided-steps overlay possible later.
- Still unmocked: plot workbench, module form + run panel (inversion), design identity/color (OPEN-D).

## Open (historical; see PLAN §12 and "Owner decisions pending" above)
- B web scope [local single-user] · C decision cockpit v1 scope [steps 1–6, no utility ranking] ·
  D visual identity [fresh, light+dark] · E installers/GA-AEM GPL [exclude GA-AEM] ·
  F GitHub owner `cultpenguin` vs `AUProbGeo`; may agents open issues/PRs autonomously [no].

## UPDATE 4 (2026-10-18): GitHub repo created (historical; the repo move to AUProbGeo is still pending, see "Open item: remote creation (OPEN-F)" above)
`gh` now logged in as `cultpenguin` (active; `propet-imaging` also stored, inactive). Created **private, empty** repo
https://github.com/cultpenguin/integrate_ui (no README/LICENSE/.gitignore; license will be MIT from Phase 0 Task 1). Git protocol is ssh
→ remote URL will be `git@github.com:cultpenguin/integrate_ui.git`. **Not yet added as `origin`; nothing pushed** — local folder is still
not a git repo (Phase 0 Task 1 does `git init -b main`; push after that task). Upstream `AUProbGeo/integrate_module` is public, so CI needs no token.
Execution method for Phase 0 still defaults to subagent-driven.

## UPDATE 3 (2026-10-18): Phase 0 plan APPROVED by owner
Owner reviewed `docs/superpowers/plans/2026-10-18-phase0-bootstrap.md`: "looks good". Execution method not yet chosen (recommended:
subagent-driven; default to it unless told otherwise). Owner now wants to set up the GitHub repo (OPEN-F). Advice given: create an
**empty** repo (no README/LICENSE/.gitignore, since the local repo has its own), name `integrate_ui` (matches `integrate_module`
underscore style and the PyPI name `integrate-ui` is separate), owner = cultpenguin or AUProbGeo (owner to decide; library CI/docs live
under AUProbGeo), public is fine (MIT). Reminder: `gh` is logged in as `propet-imaging`; and CI needs read access to the upstream repo
at the pinned SHA. No remote has been added or pushed yet.

## UPDATE (later 2026-10-18): Phase 0 plan IS written
`docs/superpowers/plans/2026-10-18-phase0-bootstrap.md` (13 tasks: repo foundation, backend skeleton, guards, web skeleton + contract,
design tokens, parity scanner, agent definitions, CI, spikes S1–S4 → ADR-0004..0007, exit). Self-reviewed. **Awaiting owner review and
choice of execution method (subagent-driven vs native).** Nothing is executed yet; no git repo. The section below is the earlier outline.

## Phase 0 kickoff (2026-10-18, paused mid-way)
Owner said "go to Phase 0" → treated as approval of PLAN.md with the B–F defaults. Brainstorming is done; the
`superpowers:writing-plans` skill was invoked. **The Phase 0 implementation plan is NOT written yet** — next action is to write
`docs/superpowers/plans/2026-10-18-phase0-bootstrap.md` (header, Global Constraints, Review Focus, tasks below), self-review it,
and ask the owner to pick an execution method (subagent-driven vs native). Nothing has been scaffolded; still no git repo.

Environment facts verified (affect the plan):
- **PyPI `integrate_module` latest = 0.99.9.1; local source is 1.0.0 (unreleased).** The UI must develop against local source
  (`../integrate_module`, `ui` branch; HEAD `c0715a81842ed3d06bad31e9b83385d7d880242c`, contained in `origin/ui`, remote
  `git@github.com:AUProbGeo/integrate_module.git`). Pin by git SHA in `docs/parity/UPSTREAM.md`; uv path source for dev,
  git-URL at the pinned SHA for CI. 155 public names via `dir(integrate)`.
- Tooling: Python 3.14.4 system (library venv uses 3.13.14 → use `.python-version` 3.13), uv 0.12.0, node 22.23.2, **npm 10.9.8 only
  (no pnpm/corepack) → use npm; change AGENT.md §8 commands from pnpm to npm**, git 2.53.
- **gh is logged in as `propet-imaging`; global git identity is Thomas Mejer Hansen <cultpenguin@gmail.com>.** Creating/pushing the
  remote under `cultpenguin/integrate_ui` is outward-facing and the account may not match → ask owner before any remote step (OPEN-F).
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

Planned task outline for the Phase 0 plan (each task = tests + deliverable + commit):
1. Repo foundation: `git init` (main), MIT LICENSE, README stub, CLAUDE.md (`@AGENT.md`), pyproject (uv, src/backend layout),
   `.python-version`, dirs, ADR-0001 (architecture A) + ADR-0002 (library pin by SHA), first commit of existing docs.
2. Backend skeleton: `integrate_ui.adapter.library_info()` (lazy import, cached, degrades gracefully), FastAPI `create_app()`,
   `GET /api/health`; pytest.
3. Guards: `tools/check_boundaries.py` (no `import integrate` outside adapter; no hard-coded colors in web; beware `integrate_ui`
   prefix collision) and `tools/check_ownership.py` + `.github/agent-ownership.yml` (last-match-wins globs with `!` negation; renames count both paths).
4. Web skeleton (`src/web`: Vite + React + strict TS, vitest) + contract pipeline (`tools/gen_api.py` → openapi.json → generated TS types; CI up-to-date check).
5. Design tokens: `docs/design/tokens.json` → `tools/gen_design.py` (`--check`) → `src/web/src/styles/tokens.css` (light/dark, deterministic).
6. Parity scanner: `tools/parity_scan.py` (snapshot/diff/ledger; kwargs mined via ast; alias-aware; tolerant of missing optional deps) → baseline `docs/parity/api_snapshot.json`, `PARITY.md`, `UPSTREAM.md`.
7. Agent definitions: `.claude/agents/*.md` (9 roles; verify frontmatter against current Claude Code docs first), `.claude/commands/`, validation test tying roles to ownership yml.
8. CI: `ci.yml` (ruff, pytest, tsc, vitest, guards, token/api `--check`), `parity-weekly.yml`.
9–12. Time-boxed spikes in `spikes/` (throwaway), each ending in an ADR: S1 desktop shell (pywebview vs Tauri 2 sidecar: native folder dialog,
   clean shutdown, cold start); S2 rendering 10⁵/10⁶ points + section (deck.gl vs canvas/WebGL; ≥30 fps pan, <100 ms brush at 10⁵);
   S3 schema→form (hand-spec 3 real functions: `prior_model_layered`, `integrate_rejection`, `plot_profile`; renderer comparison; count kwargs only discoverable by mining);
   S4 binary transfer (JSON vs msgpack vs Arrow vs raw typed array; size + parse time).
13. Exit: ROADMAP.md, STATUS update, all gates green, ask owner re remote.

Mockup server stopped; mockup sources persist in `.superpowers/brainstorm/` (gitignored). Plot workbench / module form / visual identity (OPEN-D) mockups deferred by owner ("later").

## Next steps (historical, written before Phase 0; superseded by "Phase 1 next steps" above)
1. (Offered, unanswered) Browser mockups of shell, Explore linked views, lineage graph, decision cockpit.
2. Owner approval of PLAN.md (answer or accept defaults for B–F).
3. Phase 0: git repo + remote, LICENSE, pyproject (uv), CI skeleton, CLAUDE.md (`@AGENT.md`), `.claude/agents/*.md`
   (verify frontmatter against current Claude Code docs), ownership check, `docs/parity/UPSTREAM.md` pin,
   four spikes → ADRs: desktop shell (pywebview vs Tauri), map/section rendering at 10⁵–10⁶, schema→form, binary transfer.
