# INTEGRATE UI — Plan (v2)

Status: **DRAFT v2 for owner review; architecture A confirmed** · 2026-10-18 · Phase 0 done 2026-10-19 (ADR-0004 to 0007 Proposed; see `STATUS.md`, `ROADMAP.md`) · companion to [`../AGENT.md`](../AGENT.md)
Target repo: https://github.com/cultpenguin/integrate_ui (MIT)

v2 supersedes v1. Change of premise: the `ui` branch of `integrate_module` is a prototype, not a foundation. It is a
*reference* (useful job/worker patterns, a decent module inventory), nothing more. We design for quality first.

Marking: **[YOU]** your request · **[FOUND]** verified in `../integrate_module` · **[MY CALL]** my default ·
**[OPEN]** needs your answer · **[SPIKE]** decided by a time-boxed experiment in Phase 0, not by opinion.

---

## 1. The product in one paragraph

A **project-centric scientific workbench** for probabilistic EM inversion. You open a folder; the app shows the
**lineage** of what is in it (DATA → PRIOR → PRIOR+forward → POSTERIOR), what is stale, what can run next. You
**explore** results through coordinated views (map ↔ section ↔ sounding ↔ QC) that share one selection. You **run** the
pipeline from schema-driven forms with cost estimates and live progress. You **plot** from a catalog of every library
plot type with live parameter tweaking. You **decide** in a cockpit that turns a question into probability maps,
a coherent region, volumes with uncertainty, scenario comparisons and a report with full provenance. Everything the UI
does is also an API call, a CLI command, a command-palette entry and exportable Python.

## 2. What I found in `../integrate_module`

- **[FOUND]** v1.0.0, MIT, ~26k lines, ~170 public names; ~25 public plot functions; rejection sampling (+JAX),
  forward backends (GA-AEM, anemone, SimPEG), boreholes, hypothesis testing across priors, noise-model estimation,
  LLM queries (`litellm`), coherent-area search and volumes, timing tools, 3 CLIs, `jupytext`/`pyvista` already deps.
- **[FOUND]** Heavily `**kwargs`-driven APIs, so signature scans under-report options. Docstrings and
  `examples/gallery/` (10_getting_started … 90_other, ~25 scripts) are the real feature catalog.
- **[FOUND]** `frontend/` (FastHTML, ~5k lines) exists: server-rendered forms + static matplotlib PNGs. Its
  worker pattern (spawned child process, queue-streamed progress, cancel, locked matplotlib) is sound and worth porting;
  its page-per-function UX and PNG-only plots are what we are moving beyond.
- **[FOUND]** GA-AEM wrapper is GPL v2 (Windows auto-install). Matters for installers.
- **[FOUND]** No machine-readable description of function options exists upstream — an opportunity (§9, upstream asks).

## 3. Architecture decision (the big one)  **[DECIDED 2026-10-18: option A — one TypeScript UI, two shells]**

You first asked for two UIs (Qt + web). The trade-off that led to the decision:

| | **A. One TypeScript UI, two shells** (recommended) | B. Native Qt desktop + separate web UI | C. Pure-Python single UI (Trame/NiceGUI/Panel) |
|---|---|---|---|
| Interactive linked views at 10⁵–10⁶ points | best (WebGL: deck.gl etc.) | good (pyqtgraph/vispy), harder | limited by framework |
| UI code written | **once** | **twice** (every widget, every view) | once |
| "Two UIs" you asked for | browser/server **and** desktop app (same UI, native shell) | yes, truly different | no |
| Pure-Python maintainers can edit UI | no (TypeScript) | partly (Qt in Python) | yes |
| `pip install` and go | yes (built assets ship in the wheel) | yes | yes |
| State-of-the-art look & interaction ceiling | highest | medium-high (napari-class) | lowest |
| Parity between UIs | automatic | needs constant policing | n/a |

**[MY CALL] A.** Reasons: your priorities are state of the art, consistency and maintainability; A gives parity by
construction, and AI agents (not you) carry most TypeScript. The cost is real: a TypeScript toolchain and a UI you
review without writing. If you want Python-only contributors to maintain the UI, choose B or C instead; the backend,
contract, design system and parity machinery below are identical in all three.

Under A the two deliverables are:
- **Web** — `integrate-ui serve`: local server + browser (or deployable later, **[OPEN-B]**).
- **Desktop** — native window, native file dialogs, offline, OS integration, installers. Shell **[SPIKE]**:
  pywebview (pure pip, simplest) vs Tauri 2 with Python sidecar (best installer/update story, heavier) vs Qt WebEngine.
  Default path: ship pywebview first, add Tauri only if installers/auto-update justify the weight.
  **Phase 0 spike S1 result: proposed by ADR-0004 (Proposed, not decided).** pywebview with the operating system's own
  engine (WebKitGTK on Linux, WebView2 on Windows, WKWebView on macOS) and the Qt backend as a Linux fallback; the
  Python backend runs as a child process. Tauri 2 was not evaluated (no Rust toolchain or system packages here), so
  it is neither chosen nor rejected on evidence. ADR-0004 becomes Accepted only after the owner's one-minute human
  check (folder dialog by click, title-bar close leaves no orphan) on Linux; Windows and macOS were not verified.

## 4. System architecture

```
 ┌────────────── web app (TypeScript, src/web) ──────────────┐   ┌────── desktop shell (src/desktop) ──────┐
 │ app shell · dock workspace · command palette · modules     │◀──│ native window, file dialogs, tray,       │
 │ viz/ linked views (WebGL/Canvas) · schema-driven forms     │   │ sidecar lifecycle, installers, updates  │
 └───────────────┬───────────────────────────────────────────┘   └─────────────────────────────────────────┘
                 │ typed client generated from OpenAPI + JSON Schema   (HTTP + progress via fetch streaming (ADR-0009: browsers cannot set Authorization on WebSocket/SSE), binary arrays)
 ┌───────────────▼───────────────────── backend (Python, src/backend) ──────────────────────────────────────┐
 │ api/ (FastAPI) · projects/ (manifest, lineage, staleness) · jobs/ (spawned workers, queue, cancel, events)│
 │ modules/ (ModuleSpec → JSON Schema) · viewdata/ (tiled/decimated binary arrays) · figures/ (tier-1 SVG/PNG)│
 │ decision/ · scripts/ (export Python/notebook) · mcp/ (AI-agent interface) · adapter/ ◀── only `import integrate`│
 └───────────────┬──────────────────────────────────────────────────────────────────────────────────────────┘
                 ▼
          integrate_module (pinned by git SHA, not by a PyPI release; version+SHA in docs/parity/UPSTREAM.md, see ADR-0002)
```

Candidate tech **[SPIKE]** (the Phase 0 spikes now propose answers for four rows, listed after this paragraph; none of
them is decided, all four ADRs are Proposed; I am deliberately not pinning versions here):
FastAPI + pydantic · React + TypeScript + Vite · TanStack Query + a small store (Zustand) · dock layout library
(dockview / flexlayout) · Radix primitives + Tailwind bound to design tokens · deck.gl (map) · uPlot/ECharts for
curves and histograms · custom WebGL/Canvas for sections and Voronoi probability maps · three.js or vtk.js for 3-D
later · JSON-Schema form renderer with UI-schema overrides · Playwright · pytest · ruff.

What the Phase 0 spikes (each ends in a Proposed ADR) say about the rows above; these are proposals awaiting the
owner decisions in `docs/STATUS.md`, not settled technology:
- **Desktop shell:** proposed by ADR-0004 (Proposed): pywebview, system engine by default, Qt as fallback; Tauri not evaluated.
- **Tier-2 rendering (replaces "deck.gl (map)" and "custom WebGL/Canvas" as an open choice):** proposed by ADR-0005
  (Proposed): a small custom WebGL2 layer with the CPU-side brush, ideally built on luma.gl, with a deck.gl-backed
  renderer kept behind the same interface for GPU machines; Canvas2D only as fallback and for overlays. Measured in headless Chromium
  with software rendering only; WebKitGTK and WKWebView not evaluated; on 4 logical CPUs even this candidate misses 30 fps on points and cells.
  It carries an ownership cost (AGENT.md section 1 anti-goal) that the owner must accept.
- **Schema forms (replaces "JSON-Schema form renderer"):** proposed by ADR-0006 (Proposed): a small custom React renderer
  over a defined `x-*` vocabulary, with rjsf (react-jsonschema-form) as the fallback; the owner picks one.
- **Binary transfer (replaces "binary arrays, Arrow/msgpack decided by spike" in section 4.5):** proposed by ADR-0007
  (Proposed): raw little-endian typed-array bytes plus an `X-Array-Meta` JSON header for dense arrays, JSON for everything
  else, Arrow IPC as the fallback for mixed-type tables; the owner picks raw or Arrow.

### 4.1 The two-tier visualization rule (resolves "reuse, don't reimplement" vs "interactive")
- **Tier 1 — library figures.** Anything in `integrate_plot.py`: rendered by the library (matplotlib, SVG/PNG) so it is
  publication-faithful. The plot workbench is built on this. Re-render on parameter change (debounced, cancellable).
- **Tier 2 — interactive views.** The UI draws *already-computed arrays* (posterior stats, d_obs, realizations,
  probabilities, geometry) with GPU/Canvas for linked brushing, zoom, hover. The backend obtains arrays via
  `integrate` loaders/queries; **no new science in the UI**. Only rendering and interaction code is UI-owned.
- **Parity guard:** every Tier-2 view has a golden test comparing its data and color scale against the Tier-1 figure for
  the same file (numeric equality of arrays; same colormap/clim logic). A Tier-2 view can never silently disagree with
  the library's own plot.

### 4.2 Contract-first (what makes parallel agents safe)
`ModuleSpec` (Python dataclass/pydantic) → JSON Schema + UI schema → OpenAPI → generated TypeScript types and client.
UI code never hand-writes an API type. core-dev changes the contract; web/desktop agents consume it. Parameters carry
`source="integrate.integrate_rejection(autoT)"` for parity traceability, plus units, valid ranges, defaults, docstring help,
`advanced` flag, and cross-field rules.

### 4.3 Project model
A **project = a folder + `integrate_project.json`** (roles of files, parameters used, lineage edges, run history, upstream
version). Artifacts are plain h5/json — no database, files remain usable from plain Python. Staleness = input hash/mtime
changed since the artifact was produced. Provenance (app version, `integrate` version, parameters, timestamp) is
written into outputs (compatible with the library's planned meta-tag work, see its `TODO_BEFORE_RELEASE_1_0.md`).

### 4.4 Jobs
Spawned worker processes (spawn, not fork), queue with resource awareness (cores/memory; library has `use_parallel`,
`timing_compute`), cost/time estimate before launch, streamed progress+logs over fetch streaming (ADR-0009), cancel, resume where the
library allows, history in the project manifest. Heavy figure work serialized. UI thread never waits on `integrate`.

### 4.5 Large data
Server-side decimation and level-of-detail for soundings (10⁶), binary transfer (typed arrays; Arrow/msgpack decided by
spike), range queries by viewport, caching keyed by file hash. Performance budgets in AGENT.md §6.

### 4.6 Agent-native
Same API powers: the web app, the desktop app, a CLI (`integrate-ui run <module> --params …`), exported Python scripts/
notebooks, and an **MCP server** so an AI assistant can drive the workbench (open project, run inversion, ask a decision
question). The in-app natural-language query box and the MCP server share one backend path.

## 5. UX design (ux-architect owns details; this is the intent)

### 5.1 Principles **[MY CALL]**
1. **Project first, function second.** Users think in "this dataset, this prior, this posterior", not in `ig.*` calls.
2. **Coordinated views.** One selection model (`soundings`, `line`, `region`, `focus`) drives every view.
3. **Show uncertainty by default.** Posterior ensembles, percentiles, entropy, evidence are first-class, not add-ons.
4. **Progressive disclosure.** Three or four fields per module up front; the rest under Advanced; presets for common cases.
5. **Predictable cost.** Time/memory/size estimate before every long run; never a surprise freeze.
6. **Reproducible by construction.** Every result carries its recipe; "Copy as Python" everywhere.
7. **Keyboard-first, command palette (Ctrl/Cmd-K)**, undo for UI state, saved layouts.
8. **Scientific honesty in color:** perceptually uniform, colorblind-safe defaults; no rainbow/jet unless the library's
   convention demands it (then flagged); units and clim always visible.
9. **Calm, dense, legible.** Information-dense but quiet: flat surfaces, strong typographic hierarchy, light/dark.

### 5.2 App shell
```
┌ project ▾  │ Pipeline  Explore  Plot  Decision │ ⌘K search…                          │ jobs ▮▮▯ 1 running ┐
├────────────┼──────────────────────────────────────────────────────────┬─────────────────────────────────┤
│ Left rail  │  DOCK AREA (drag/split/tab; saved layouts)                 │  Inspector (context-sensitive)   │
│ ▸ Project  │  ┌ Map ───────────────┐ ┌ Section (profile) ────────────┐  │  selection summary, attributes,  │
│ ▸ Files    │  │ soundings / prob   │ │ resistivity / class prob      │  │  parameters used, provenance,    │
│ ▸ Pipeline │  │ map, lines, bhs    │ │ + boreholes overlay           │  │  "Copy as Python"                │
│ ▸ Explore  │  └────────────────────┘ └───────────────────────────────┘  │                                  │
│ ▸ Plot     │  ┌ Sounding detail ───┐ ┌ QC (T, evidence, N_unique) ───┐  │                                  │
│ ▸ Decision │  │ d_obs vs ensemble, │ │ histograms, outlier list      │  │                                  │
│            │  │ 1-D posterior      │ │ click → selects everywhere    │  │                                  │
├────────────┴──┴──────────────────────────────────────────────────────┴──┴─────────────────────────────────┤
│ Job tray: queue · progress · log · cancel · time remaining                                                  │
└────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```
Working visuals (clickable mockups) are best done with the visual companion, offered after you answer OPEN-A.

### 5.2a UX decisions made from mockups (2026-10-18)
- **Explore:** balanced 2×2 dock grid (map / section / sounding / QC); panels stay draggable and tabbable.
- **Pipeline home:** stage lanes (Data → Prior → Forward → Inversion → Decide) with optional Guided mode checklist,
  stale/running/next badges. (The node-graph variant is a possible later "advanced view" for branching projects.)
- **Decision cockpit:** live dashboard (Ask / Evidence / Region & threshold / Quantities / Scenarios on one screen, all
  updating together); chosen "for now". A "walk me through it" overlay can be added later.
- Mockups are sketches (fake data), kept in `.superpowers/brainstorm/` (gitignored); they inform, not replace, `docs/design/`.

### 5.3 Workspaces
- **Pipeline (home).** Lineage graph of the project: nodes = artifacts (DATA/PRIOR/POST), edges = the operation that
  produced them, badges = stale/running/ok. Click a node → inspector + "next steps" (e.g. PRIOR without forward → *Run forward*).
  This **is** the workflow wizard: *Guided mode* overlays a checklist on the same graph for newcomers.
- **Explore.** The linked-view dashboard above. Open any POST (or DATA/PRIOR) and get map+section+sounding+QC
  immediately. Profile line drawn on the map; brushing in QC selects outliers on the map.
- **Module forms (data, prior, forward, inversion).** Left: schema-driven form (presets, validation, units, docs);
  right: live preview where cheap (prior stats on small N; forward response of one model; inversion on a sounding
  subset) then *Run*; cost estimate; script export.
- **Plot workbench.** Catalog gallery (thumbnails, tags: data/prior/post/geometry/profile/query, applicable file type) →
  configure with live re-render → figure board (pin, compare, annotate) → export PNG/SVG/PDF/Python.
- **Decision cockpit.** See §6.

### 5.4 Modules (your list) and how they surface
`files` → Project/Files browser + inspector (classifier, structure, attrs). `data` import → Pipeline "Add data" (XYZ+GEX,
boreholes, merge). `prior` (generic + geoprior1d with embedded spreadsheet editor), `forward` (backend detection, gex/stm,
altitude, SR2, timing), `inversion` (noise models, autoT, subset, hypotheses). `plot` → workbench. `workflow` → guided
Pipeline. `decision` → cockpit.

## 6. Decision cockpit  **[OPEN-C]**

Library today **[FOUND]**: NL question → LLM → query JSON (`query_from_text`) → `query_probability` / `query_percentile`
→ `find_coherent_area` → `region_volumes`; `get_hypothesis_probability`, `kl_divergence`, `entropy`,
`posterior_cumulative_thickness`, save/load queries.

Flow **[MY CALL]**:
1. **Ask** — type a question *or* build it (depth window, thresholds, class membership, AND/OR); the app shows the
   interpreted query JSON beside it (editable, always visible: no black box).
2. **Evidence** — probability map + entropy/uncertainty, linked to section and per-sounding ensemble drilldown.
3. **Region** — p_min slider with live region growth, seed/center, max area, edge handling; region appears on the map instantly.
4. **Quantities** — area, volume with P10/P50/P90, histogram of the volume distribution.
5. **Compare** — scenarios side by side (different queries, priors, hypotheses with posterior probabilities);
   sensitivity: "how much does the answer depend on the prior/noise assumption?"
6. **Report** — HTML/PDF/Markdown with questions, parameters, figures, provenance, versions; plus saved query library.

Not in the library: utility/cost/loss functions and expected-value ranking. Per rule 1 these are proposed upstream first.
**[OPEN-C]** v1 stops at steps 1–6 (my recommendation), or includes decision-theoretic ranking?

## 7. Design system (ux-architect)

- Tokens in `docs/design/tokens.json` (color roles incl. DATA/PRIOR/POST file colors, semantic status, type scale,
  spacing, radii, elevation, motion, density modes, light/dark) → generated CSS variables (and Qt/QSS if option B).
  Starting point may reuse the Modernist palette if you like it; **[OPEN-D]** keep Archivo/red-accent identity or fresh?
- Deliverables: `DESIGN_SYSTEM.md`, `components.md` (inventory with states), `layouts/<workspace>.md` (wireframes),
  `plot-catalog.md` (taxonomy, defaults, colormap policy), `interaction.md` (selection model, shortcuts, undo),
  `a11y.md` (WCAG AA, keyboard, screen-reader, color-vision), copy/tone guide, empty/error/loading states.
- A new module must be buildable from these docs alone. A **component gallery page** exists in the app; Playwright
  visual-regression runs against it.

## 8. Agent system

### 8.1 Roles (ownership table is authoritative in AGENT.md §4)
`orchestrator` (main session) · `ux-architect` (design only) · `parity-scout` (library watcher) · `core-dev`
(**the Python agent**, `src/backend`) · `web-dev` (`src/web` app) · `viz-dev` (`src/web/src/viz`: linked views, WebGL,
Tier-2 renderers — the hardest part gets a specialist) · `desktop-dev` (`src/desktop`: shell, packaging, installers,
native integration) · `qa` · `reviewer` · `docs-writer`.
Mapping to your wish: python = core-dev; UI per platform = web-dev / desktop-dev; design-only = ux-architect;
library parity = parity-scout.

### 8.2 Runtime
Claude Code subagents in `.claude/agents/*.md` (narrow descriptions, minimal tools, prompts that point to AGENT.md and the
role's own docs); main session = orchestrator; one **git worktree + branch per agent task** (`agent/<role>/<topic>`);
GitHub Actions for CI, ownership check, scheduled parity scan (the scout can run headless and open issues).
Frontmatter fields and any path restrictions get verified against current Claude Code docs while writing the agent files.
CI ownership check is the guaranteed enforcement.

### 8.3 Handoffs (repo is the shared memory)
issue (parity-gap / feature) → design contract `docs/design/layouts/<x>.md` → API contract (spec + OpenAPI, merged first,
with tests) → web-dev + viz-dev + desktop-dev in parallel → qa (e2e, visual, perf) → reviewer → orchestrator merge.
Each agent ends with a 5-line report (done / files / risks / open questions / next).

### 8.4 Parity loop
`tools/parity_scan.py` snapshots upstream public API (exports, signatures, docstrings, kwargs found in code, gallery
scripts, CLI entry points) and diffs against `docs/parity/api_snapshot.json`; ledger `docs/parity/PARITY.md` rows are
`covered | partial | planned | excluded(reason)` linked to spec/param. Weekly + on release. Output: one issue per gap with
proposed spec diff and, if the UI needs something absent upstream, a draft upstream issue.

### 8.5 Quality gates (CI)
ruff + mypy-lite on backend public API · pytest (backend, API contract/schemathesis-style) · TypeScript typecheck + lint +
unit tests · Playwright e2e + visual regression on the component gallery · Tier-2 vs Tier-1 golden tests · performance
smoke (budgets) · "no `import integrate` outside adapter" · "no hard-coded colors/fonts" · ownership check · parity-ledger
consistency · accessibility (axe) on key screens.

### 8.6 Test data **[MY CALL]**
Generated tiny project (`synthetic_case` + small prior/forward, <1 MB) built by script for CI; a larger public sample
(Daugaard) fetched on demand; never commit big h5.

## 9. Upstream asks (parity-scout drafts these as issues to `integrate_module`)
1. Machine-readable option registry for key functions (name, type, default, range, help) — removes `**kwargs` opacity.
2. Return arrays / lightweight stat accessors for Tier-2 views without going through matplotlib.
3. Progress-callback/cancel hooks on every long function (already present in places, e.g. `progress_callback`).
4. Provenance meta-tags in DATA/PRIOR/POST (already on their TODO).
5. Eventually delete `frontend/` upstream and point to this repo.

## 10. Roadmap

| Phase | Outcome | Lead |
|-------|---------|------|
| **0 Bootstrap + spikes** | repo, MIT, uv/pyproject, CI skeleton, AGENT.md/CLAUDE.md, agent files, ownership check, upstream pin; **spikes**: (1) desktop shell, (2) map/section rendering at 10⁵–10⁶, (3) schema→form, (4) binary transfer; each ends in an ADR | orchestrator + specialists |
| **1 Backend foundation** | adapter, project/lineage, jobs, API + OpenAPI, ModuleSpec→schema, h5 inspector, Tier-1 figure service, parity baseline | core-dev, parity-scout |
| **2 Design v1 + shell** | tokens, shell, dock, palette, component gallery, workspace layouts | ux-architect, web-dev |
| **3 Vertical slice** | Project/Files + Explore (map+section+sounding linked) + one Tier-1 plot, in browser **and** desktop shell; perf + visual tests green | all |
| **4 Pipeline modules** | data, prior(+geoprior1d), forward, inversion + job tray + lineage actions | all |
| **5 Plot workbench** | full catalog, figure board, exports | web-dev, core-dev |
| **6 QC & Results** | evidence/T/N_unique dashboards, outlier workflows, hypothesis comparison | viz-dev, web-dev |
| **7 Decision cockpit** | §6 | all |
| **8 Release** | PyPI wheel with built assets, CLI, MCP server, desktop installers, docs, weekly parity live, upstream clean-up | orchestrator, desktop-dev, docs-writer |

Phases 4–7 parallelize once Phase 3 passes. Phase 0 spikes are time-boxed; a failed assumption changes the ADRs, not the plan structure.

## 11. Risks
- **TypeScript is unfamiliar to the maintainer** → generated types, strict lint, reviewer agent, small modules, good docs; fallback B/C.
- **Tier-2 views diverge from library plots** → golden tests (§4.1).
- **Scope** (this is a large product) → vertical slice first; every phase ships something usable.
- **Library churn** → pin + weekly diff; contract isolates the UI.
- **Heavy optional deps** (JAX, SimPEG, GA-AEM) make installers large → detect capabilities at runtime; slim default install, extras.
- **Agent drift / inconsistent UX** → design docs as the contract, ownership CI, component gallery visual regression.
- **GPL (GA-AEM)** in installers → excluded by default.

## 12. Open questions
- ~~**[OPEN-A]**~~ **Resolved:** one TypeScript UI in two shells (web + desktop). Qt/Python-only options dropped.
- **[OPEN-B]** Web: local single-user only (default) or deployable multi-user (auth, per-user workspaces, shared queue)?
- **[OPEN-C]** Decision cockpit v1 scope: steps 1–6 only (default) or with utility-based ranking?
- **[OPEN-D]** Visual identity: keep the Modernist/Archivo/red look or start fresh? Dark mode in v1?
- **[OPEN-E]** Installers: will you ship frozen desktop installers? (GA-AEM GPL implication)
- **[OPEN-F]** GitHub owner (`cultpenguin` vs `AUProbGeo`) and whether agents may open issues/PRs autonomously.
  Status 2026-10-19: the repo exists at `cultpenguin/integrate_ui` and `main` was pushed; the owner intends to move
  it to `AUProbGeo` later (still pending, the owner's call; this document's repo URL stays until then).

## 13. Not yet done
Phase 0 is done (see `docs/ROADMAP.md` and `docs/STATUS.md`): the repo is scaffolded (backend and web skeletons, token pipeline, parity scanner, agent definitions, CI) and four spikes produced ADR-0004 to 0007, all Proposed. No technology from the spikes is locked until the owner decisions in `docs/STATUS.md`. No independent reviewer has read this plan as a whole.
