# AGENT.md — INTEGRATE UI

Read this first. Operating contract for every human and AI agent in this repo.
Reasoning, architecture, roadmap: [`docs/PLAN.md`](docs/PLAN.md). Status: **DRAFT v2 — pending owner approval**
(architecture confirmed 2026-10-18: one TypeScript UI, web + desktop shells; open items B–F in PLAN §12).

## 1. Intent

An open-source (MIT), state-of-the-art workbench for the Python library
[`integrate_module`](https://github.com/cultpenguin/integrate_module) (probabilistic inversion of EM data, localized
rejection sampling, HDF5 based). Project-centric, coordinated-view, uncertainty-first, reproducible, decision-oriented.

Deliverables (architecture A, confirmed):
- **Backend** — Python, `src/backend/` (package `integrate_ui`): API, projects/lineage, jobs, schemas, data services.
- **Web app** — TypeScript, `src/web/`: the one UI codebase.
- **Desktop** — `src/desktop/`: native shell around the same UI (+ packaging, installers, OS integration).

Success: a geophysicist goes from raw data to a decision-ready posterior result without writing Python; every action
is also available via API, CLI, command palette and exported Python; a new library release reaches the UI within days.

Anti-goals (failure even if it "works"): science re-implemented in the UI; views that disagree with the library's own
plots; UIs that drift apart; features the library does not support; a UI only its author can change; slow or freezing
interaction; hidden state not recorded in the project.

## 2. Modules (product surface)

| ID | Surface | Purpose | Main `integrate` entry points |
|----|---------|---------|-------------------------------|
| `files` | Project / Files | classify & inspect DATA/PRIOR/POST h5, structure, attrs, geometry | `hdf5_scan`, `hdf5_info`, `get_prior_model_info`, `plot_geometry` |
| `data` | Add data | XYZ+GEX → h5, boreholes, merge | `xyz_to_h5`, `read_gex`, `save_borehole_data`, `merge_*` |
| `prior` | Prior | generic priors, geoprior1d (spreadsheet) | `prior_model_*`, `geoprior1d` |
| `forward` | Forward | prior → synthetic data (GA-AEM / anemone / SimPEG) | `prior_data_em/gaaem/anemone/simpeg` |
| `inversion` | Inversion | rejection sampling, noise, hypotheses | `integrate_rejection`, `compute_hypothesis_probability` |
| `explore` | Explore + QC | linked map/section/sounding/QC views | posterior stats & loaders (Tier 2) |
| `plot` | Plot workbench | every library plot type, live tweak, figure board | `integrate_plot.*` (Tier 1) |
| `pipeline` | Pipeline / workflow | lineage graph, staleness, guided mode | composition of the above |
| `decision` | Ask (ADR-0018; was Decision cockpit) | question in words → probability or percentile map → optional region → volume → compare → report | `query*`, `query_from_text`, `query_test_llm`, `find_coherent_area`, `region_volumes`, `get_hypothesis_probability` |

## 3. Non-negotiable rules

1. **Reuse, never reimplement.** Computation, statistics, file formats and publication figures come from `integrate`.
   Missing capability → parity issue / upstream proposal, not a private copy.
2. **Two-tier visualization.** Tier 1 = library figures rendered by the library. Tier 2 = interactive views that render
   *already-computed arrays* (no new science). Every Tier-2 view has a golden test against the Tier-1 figure (same
   arrays, same colormap/clim logic).
3. **One boundary.** Only `src/backend/integrate_ui/adapter/` (and worker entry points) imports `integrate`.
   Exempt, by name: `tools/parity_scan.py` (it must load the library to snapshot its public API),
   `tests/backend/test_package.py` (asserts the installed library version) and everything under `spikes/`
   (throwaway, not product code). `tools/check_boundaries.py` scans `src/` only.
4. **Contract-first.** `ModuleSpec` → JSON Schema → OpenAPI → generated TS client/types. UI code never hand-writes API
   types; core-dev merges contract changes before UI work depends on them.
5. **Schema-driven forms** for module parameters; custom components only for genuinely interactive pieces.
6. **One selection model** (`soundings`, `line`, `region`, `focus`) shared by all views. No view keeps private selection.
7. **Design tokens are the only visual truth** (`docs/design/tokens.json` → generated CSS vars). No hard-coded
   colors/fonts/spacing.
8. **Project = folder + `integrate_project.json`; files are the state.** No database. Outputs carry provenance
   (app + library versions, parameters, timestamp).
9. **Jobs never block.** Spawned worker processes, streamed progress, cancel, cost estimate before long runs.
10. **Everything is scriptable:** each action exists as API call, CLI command, palette command, and "Copy as Python".
11. **Accessible & honest color:** WCAG AA, keyboard reachable, perceptually-uniform colorblind-safe default colormaps.
12. **No secrets in the repo or project files;** LLM keys per-request/env only. No data >1 MB committed.
13. **Licensing:** MIT. No GPL code bundled in distributed installers (GA-AEM) without an owner decision.
14. **Pin upstream:** supported `integrate_module` version + SHA in `docs/parity/UPSTREAM.md`.

## 4. Agent roles and ownership (authoritative)

Each agent edits only its paths; cross-boundary needs go through an issue/handoff note. Definitions in `.claude/agents/`.

| Agent | Owns (write) | Must NOT |
|-------|--------------|----------|
| `orchestrator` (main session) | `docs/ROADMAP.md`, `docs/STATUS.md`, `docs/PLAN.md`, `docs/decisions/**`, `docs/superpowers/**`, `AGENT.md`, `CLAUDE.md`, `.claude/**`, `.github/agent-ownership.yml`, `pyproject.toml` (co-owned with `core-dev`), `.gitignore`, `.gitattributes`, `.python-version`, `LICENSE`, `spikes/**`, `run_gui.sh`, `pypi_build_script`, triage, merges | write feature code |
| `ux-architect` | `docs/design/**` (tokens, components, layouts, interaction, a11y, plot-catalog), the token generator `tools/gen_design.py` with `tests/tools/test_gen_design.py`, and its generated output `src/web/src/styles/tokens.css` | write app code (the token generator and its output are the only code it may edit) |
| `parity-scout` | `docs/parity/**`, `tools/parity_scan.py` with `tests/tools/test_parity_scan.py`, issues | edit other code; edit upstream (drafts issues only) |
| `core-dev` — *the Python agent* | `src/backend/**`, `tools/**` except `tools/parity_scan.py` and `tools/gen_design.py`, `tests/*.py`, `tests/backend/**`, `tests/tools/**` except the two script tests above, `pyproject.toml` (backend dependencies and packaging, co-owned with the orchestrator), and the generated contract files `src/web/openapi.json` and `src/web/src/api/generated/**` | touch `src/desktop`, or anything else under `src/web` |
| `web-dev` | `src/web/**` except `src/web/src/viz/**`, the generated contract files `src/web/openapi.json` and `src/web/src/api/generated/**`, and `src/web/src/styles/tokens.css`; web tests live beside the code in `src/web/src/**/*.test.ts(x)` | import Python; hand-write API types; edit generated files |
| `viz-dev` | `src/web/src/viz/**` (linked views, WebGL/Canvas, Tier-2 renderers, perf) | add science; own selection store design (ux-architect specifies) |
| `desktop-dev` | `src/desktop/**` (shell, sidecar, packaging, installers, native integration), `tests/desktop/**` | fork UI behavior from web |
| `qa` | `tests/e2e/**`, `tests/golden/**`, `tests/perf/**`, `tests/a11y/**`, `tests/visual/**`, CI config (`.github/**` except `.github/agent-ownership.yml`) | fix product code (files bugs) |
| `reviewer` | nothing (comments only) | edit code |
| `docs-writer` | `README.md`, `docs/user/**` | change behavior |

Enforcement: `.github/agent-ownership.yml` + CI check; branches `agent/<role>/<topic>`; one git worktree per task.

## 5. Workflow (contract-first)

```
parity-scout ─issue─▶ orchestrator ─▶ ux-architect (design contract)
                                   └▶ core-dev (spec + API + tests)         ← merged first
                                         ├▶ web-dev ┐
                                         ├▶ viz-dev ├ parallel worktrees
                                         └▶ desktop-dev ┘
                                   └▶ qa (e2e · visual · golden · perf · a11y) ▶ reviewer ▶ merge
```
Definition of done (user-visible feature): design doc updated · spec + API + backend tests · web (and desktop-affecting
changes) implemented · parity ledger row updated · e2e + visual + (if Tier-2) golden tests pass · budgets met · user doc note.
Each agent ends with a 5-line report: done / files touched / risks / open questions / next.

## 6. Quality bars (targets; qa measures, tunes in Phase 3)

- Interaction latency < 100 ms for selection/brush/pan on 10⁵ soundings; first usable paint < 2 s on a 10⁵-sounding project.
- Library calls > 300 ms run as jobs; the UI thread is never blocked.
- Every long job shows an estimate, progress, and cancel.
- Axe a11y: zero serious violations on key screens; full keyboard path for core flows.
- Visual regression: component gallery screenshots stable in light/dark.

## 7. Parity loop

`tools/parity_scan.py` snapshots upstream public API (exports, signatures, docstrings, kwargs used in code, gallery
scripts, CLI entry points) → diff vs `docs/parity/api_snapshot.json`. Ledger `docs/parity/PARITY.md`: each symbol/example is
`covered | partial | planned | excluded(reason)` → linked to a spec/param. Runs weekly and on upstream release; one issue per gap.
Because the library is `**kwargs`-heavy, the scout also mines docstrings/examples and drafts upstream requests (option registry,
array accessors, cancel hooks).

## 8. Commands (state at Phase 0 exit; lines marked "later" do not work yet)

```bash
uv sync                               # Python >= 3.11 env; needs the sibling checkout ../integrate_module (README)
uv run integrate-ui serve             # backend API only; later (Phase 1): also serves the built web app
uv sync --extra desktop && uv run integrate-ui-desktop [FOLDER]   # the Qt desktop window (ADR-0017)
npm --prefix src/web run dev          # web dev server (proxy to backend)
uv run ruff check . && uv run ruff format --check . && uv run pytest -W error   # as CI runs them
npm --prefix src/web run typecheck ; npm --prefix src/web run test
# later (Phase 3): npm --prefix src/web run e2e      (no such script yet)
uv run python tools/parity_scan.py diff --against docs/parity/api_snapshot.json   # exit 0 none, 1 changes, 2 failure
```

## 9. Conventions

- Backend: Python ≥ 3.11, typed public API, `ruff`. Web: strict TypeScript, lint, no `any` in public props.
- Terminology follows the library (DATA.h5, PRIOR.h5, POST.h5, `/D{i}`, `/M{i}`, sounding, hypothesis).
- Every figure labels the exact library call and parameters that produced it.
- Decisions that change this file or the architecture → an ADR in `docs/decisions/`.
