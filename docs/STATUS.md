# STATUS — handoff note

Last updated: 2026-10-18. Read this first when resuming; then `AGENT.md` and `docs/PLAN.md`.

## Where we are
Planning phase only. **Nothing is scaffolded** (no git repo, no pyproject, no `.claude/agents/`, no code).
Written so far: `AGENT.md` (operating contract, v2 draft), `docs/PLAN.md` (architecture, UX, agent system, roadmap, v2 draft).
No independent reviewer has read either document.

## Decided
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

## Open (working defaults in brackets; see PLAN §12)
- B web scope [local single-user] · C decision cockpit v1 scope [steps 1–6, no utility ranking] ·
  D visual identity [fresh, light+dark] · E installers/GA-AEM GPL [exclude GA-AEM] ·
  F GitHub owner `cultpenguin` vs `AUProbGeo`; may agents open issues/PRs autonomously [no].

## UPDATE 4 (2026-10-18): GitHub repo created (OPEN-F resolved)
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

## Next steps
1. (Offered, unanswered) Browser mockups of shell, Explore linked views, lineage graph, decision cockpit.
2. Owner approval of PLAN.md (answer or accept defaults for B–F).
3. Phase 0: git repo + remote, LICENSE, pyproject (uv), CI skeleton, CLAUDE.md (`@AGENT.md`), `.claude/agents/*.md`
   (verify frontmatter against current Claude Code docs), ownership check, `docs/parity/UPSTREAM.md` pin,
   four spikes → ADRs: desktop shell (pywebview vs Tauri), map/section rendering at 10⁵–10⁶, schema→form, binary transfer.
