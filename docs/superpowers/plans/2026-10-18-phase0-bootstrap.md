# Phase 0 — Bootstrap & Spikes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the planning folder into a working, guarded repository (backend skeleton, web skeleton, contract and token pipelines, parity scanner, agent definitions, CI) and settle four architecture unknowns with time-boxed spikes recorded as ADRs.

**Architecture:** Python backend (`src/backend`, package `integrate_ui`, FastAPI) is the only code that imports `integrate` (via `adapter/`). A TypeScript/React web app (`src/web`) consumes types generated from the backend's OpenAPI. Repo-level guard scripts in `tools/` enforce the boundary, path ownership, generated-file freshness and design tokens. Spikes live in throwaway `spikes/` and end in ADRs.

**Tech Stack:** Python 3.13 (`.python-version`), uv, FastAPI + pydantic v2, pytest, ruff, PyYAML (dev); Node 22 + **npm** (no pnpm installed), Vite, React, TypeScript strict, vitest, openapi-typescript, openapi-fetch; GitHub Actions.

**Spec:** `docs/PLAN.md` (v2, architecture A confirmed) and `AGENT.md`; environment facts and task outline in `docs/STATUS.md`.

## Global Constraints

- Python `>=3.11` (`requires-python`); local dev interpreter pinned to 3.13 via `.python-version` (matches `../integrate_module/.venv`).
- License MIT. No GPL code bundled (GA-AEM is not a dependency).
- Only `src/backend/integrate_ui/adapter/` (and, later, `src/backend/integrate_ui/jobs/worker.py`) may `import integrate`; `tools/parity_scan.py` and `spikes/` are exempt.
- No hard-coded colors or fonts in `src/web/src/**` outside the generated `src/web/src/styles/tokens.css`.
- No data file larger than 1 MB committed.
- Contract-first: `ModuleSpec`/pydantic → OpenAPI → generated TS types. Generated files are committed and never hand-edited.
- Upstream is pinned **by git SHA** in `docs/parity/UPSTREAM.md`: `c0715a81842ed3d06bad31e9b83385d7d880242c` (branch `ui`, remote `git@github.com:AUProbGeo/integrate_module.git`). PyPI's latest `integrate_module` is 0.99.9.1, older than the local 1.0.0 source, so PyPI is **not** usable.
- Branch names for agent work: `agent/<role>/<topic>`. Phase 0 itself commits directly to `main` (no agents yet).
- Every commit message ends with the line `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Do **not** create a GitHub remote or push (gh is logged in as `propet-imaging`, git identity is cultpenguin; owner decision OPEN-F).
- Server binds `127.0.0.1` by default.

## Review Focus

1. `integrate` import fails (missing optional dependency like jax/simpeg): `/api/health` must answer 200 with `library.status == "unavailable"` and the error text, never 500 — pinned in Task 2.
2. Boundary checker false positives: `integrate_ui` shares the prefix `integrate`; it must not be flagged — Task 3.
3. Ownership check on renames, deletions and paths with spaces: both sides of a rename count; an unknown role fails loudly; non-agent branches pass — Task 3.
4. Parity snapshot on re-exported aliases, `**kwargs`-only functions and objects without source (builtins/C extensions): no crash, aliases collapse to one symbol — Task 6.
5. Local server exposed to the network: `integrate-ui serve` must default to loopback — Task 2.

---

### Task 1: Repository foundation

**Files:**
- Create: `LICENSE`, `README.md`, `CLAUDE.md`, `.python-version`, `pyproject.toml`, `src/backend/integrate_ui/__init__.py`, `docs/decisions/ADR-0001-architecture.md`, `docs/decisions/ADR-0002-library-pin.md`, `docs/decisions/TEMPLATE.md`
- Modify: `AGENT.md` §8 (pnpm → npm), `.gitignore` (add `.ruff_cache/`, `.pytest_cache/`, `dist/`, `src/web/dist/`)

**Interfaces:**
- Produces: importable package `integrate_ui` exposing `__version__: str` (`"0.0.0"`); `uv sync` yields an env where `import integrate` resolves to `../integrate_module`.

- [ ] **Step 1: Write the failing test** `tests/backend/test_package.py::test_version_and_library_importable`: `import integrate_ui; assert integrate_ui.__version__ == "0.0.0"`; `import integrate; assert "integrate_module" in integrate.__file__` (local path source).
- [ ] **Step 2: `git init -b main`; create `pyproject.toml`** — hatchling build, `packages = ["src/backend/integrate_ui"]`, deps `fastapi`, `uvicorn[standard]`, `pydantic>=2`, `integrate_module`; dev group `pytest`, `httpx`, `ruff`, `pyyaml`; `[tool.uv.sources] integrate_module = { path = "../integrate_module", editable = true }`; `[project.scripts] integrate-ui = "integrate_ui.cli:main"`; pytest `testpaths = ["tests"]`; ruff line-length 100.
- [ ] **Step 3: Run `uv sync` then `uv run pytest tests/backend/test_package.py -v`** — Expected FAIL before `__init__.py` exists, PASS after. If uv rejects the path source, record the workaround in ADR-0002.
- [ ] **Step 4: Write `LICENSE` (MIT, "Thomas Mejer Hansen and INTEGRATE Working Group", 2026), `README.md` (what/why, status "pre-alpha", pointer to AGENT.md and docs/PLAN.md), `CLAUDE.md` containing exactly `@AGENT.md`.**
- [ ] **Step 5: Write ADR-0001 (architecture A: one TypeScript UI, two shells; alternatives and why rejected, from PLAN §3) and ADR-0002 (library pinned by SHA because PyPI < local; how to bump: update SHA in UPSTREAM.md, run parity scan).** Template sections: Context / Decision / Consequences / Status.
- [ ] **Step 6: Fix `AGENT.md` §8 commands to `npm --prefix src/web run dev|test|e2e`.**
- [ ] **Step 7: Commit** all existing docs plus the above: `chore: bootstrap repository` (with trailer).

### Task 2: Backend skeleton — adapter, health API, CLI

**Files:**
- Create: `src/backend/integrate_ui/adapter/__init__.py`, `adapter/library.py`, `api/__init__.py`, `api/schemas.py`, `api/app.py`, `cli.py`
- Test: `tests/backend/test_adapter.py`, `tests/backend/test_health.py`, `tests/backend/test_cli.py`

**Interfaces:**
- Produces:
  ```python
  # integrate_ui.adapter.library
  @dataclass(frozen=True)
  class LibraryInfo:
      status: Literal["ok", "unavailable"]
      version: str | None; path: str | None; git_sha: str | None
      public_names: int | None; error: str | None
  def library_info() -> LibraryInfo          # lazy import, cached (functools.cache)
  # integrate_ui.api.schemas
  class LibraryInfoModel(BaseModel); class HealthResponse(BaseModel)  # status:"ok", app_version:str, library:LibraryInfoModel
  # integrate_ui.api.app
  def create_app() -> FastAPI                # GET /api/health -> HealthResponse
  # integrate_ui.cli
  def main(argv: list[str] | None = None) -> int   # `serve [--host 127.0.0.1] [--port 8000]`
  ```

- [ ] **Step 1: Write failing tests**
  - `test_adapter.py::test_import_is_lazy` — subprocess `python -c "import integrate_ui.adapter, sys; assert 'integrate' not in sys.modules"` exits 0.
  - `::test_library_info_ok` — `info.status == "ok"`, `info.version == "1.0.0"`, `info.public_names > 100`.
  - `::test_library_info_cached` — monkeypatch `importlib.import_module` counter; two calls → one import.
  - `::test_library_info_unavailable` — `library_info.cache_clear()`, patch import to raise `ImportError("jax missing")` → `status == "unavailable"`, `"jax missing" in error`, `version is None`.
  - `test_health.py::test_health_ok` — TestClient GET `/api/health` → 200, `body["status"] == "ok"`, `body["library"]["status"] == "ok"`.
  - `::test_health_survives_library_failure` — with the failing import → still 200, `library.status == "unavailable"`.
  - `test_cli.py::test_serve_defaults_to_loopback` — parse args with `serve` only → `host == "127.0.0.1"`; `::test_serve_calls_uvicorn` with `uvicorn.run` patched, asserts it receives the app and host/port.
- [ ] **Step 2: Run** `uv run pytest tests/backend -v` — Expected FAIL (modules missing).
- [ ] **Step 3: Implement** `library_info()` using `importlib.import_module("integrate")`; `public_names` = count of non-underscore names in `dir(module)`; `git_sha` via `git -C <module dir>/.. rev-parse HEAD` when `.git` exists, else `None`; catch `Exception` (not `BaseException`) → unavailable. `create_app()` wires one router; `cli.main` uses `argparse` + `uvicorn.run(create_app(), host=…, port=…)`.
- [ ] **Step 4: Run** `uv run pytest tests/backend -v && uv run ruff check src tests` — Expected PASS.
- [ ] **Step 5: Commit** `feat(backend): adapter, health endpoint, serve CLI`.

### Task 3: Guards — boundary and ownership checkers

**Files:**
- Create: `tools/check_boundaries.py`, `tools/check_ownership.py`, `.github/agent-ownership.yml`, `tools/__init__.py`
- Test: `tests/tools/test_check_boundaries.py`, `tests/tools/test_check_ownership.py`

**Interfaces:**
- Produces:
  ```python
  # tools/check_boundaries.py
  @dataclass(frozen=True)
  class Violation: path: str; line: int; rule: str; message: str   # rule in {"integrate-import","hardcoded-color"}
  ALLOWED_INTEGRATE = ("src/backend/integrate_ui/adapter/", "src/backend/integrate_ui/jobs/worker.py")
  def find_violations(root: Path) -> list[Violation]
  def main(argv=None) -> int      # prints "path:line: rule: message"; 1 if any
  # tools/check_ownership.py
  def load_rules(path: Path) -> dict[str, list[str]]
  def is_allowed(role: str, file: str, rules) -> bool       # globs: ** any depth, * one segment; "!pat" negates; LAST matching pattern wins; no match → False
  def check(role: str, changed: list[str], rules) -> list[str]   # disallowed files
  def role_from_branch(branch: str) -> str | None           # "agent/core-dev/x" → "core-dev"
  def changed_files(base: str) -> list[str]                 # git diff --name-status -M -z base...HEAD; renames/copies yield both paths; deletions included
  def main(argv=None) -> int      # --base, --branch; 0 non-agent branch; 2 unknown role; 1 violations
  ```
  `.github/agent-ownership.yml`: top-level `roles:` mapping from AGENT.md §4 (orchestrator, ux-architect, parity-scout, core-dev, web-dev, viz-dev, desktop-dev, qa, docs-writer; reviewer has `[]`). Include `core-dev: [tools/**, "!tools/parity_scan.py", "!tools/gen_design.py", src/backend/**, tests/backend/**, src/web/src/api/generated/**, src/web/openapi.json]`, `ux-architect: [docs/design/**, tools/gen_design.py, src/web/src/styles/tokens.css]`, `parity-scout: [docs/parity/**, tools/parity_scan.py]`, `web-dev: [src/web/**, "!src/web/src/viz/**", "!src/web/src/api/generated/**", "!src/web/src/styles/tokens.css", tests/web/**]`, `viz-dev: [src/web/src/viz/**]`. Also cover the repo-level files so no path is orphaned: `orchestrator: [AGENT.md, CLAUDE.md, docs/PLAN.md, docs/ROADMAP.md, docs/STATUS.md, docs/decisions/**, docs/superpowers/**, .claude/**, .github/agent-ownership.yml, pyproject.toml, uv.lock, .gitignore, spikes/**]`, `qa: [tests/e2e/**, tests/golden/**, .github/workflows/**]`, `docs-writer: [README.md, docs/user/**]`, and add `tests/tools/**` and `tools/__init__.py` to `core-dev`. `test_real_rules_file_covers_every_tracked_file` asserts every `git ls-files` path is allowed for at least one role.

- [ ] **Step 1: Write failing tests (boundaries)** — build trees in `tmp_path`:
  `test_flags_plain_import` (`import integrate` in `src/backend/integrate_ui/api/x.py`), `test_flags_from_import` (`from integrate.integrate_io import load_data`), `test_flags_alias_import` (`import integrate as ig`), `test_flags_importlib_string` (`importlib.import_module("integrate.plot")`), `test_allows_integrate_ui_prefix` (`import integrate_ui.api` and `from integrate_ui import x` → no violations), `test_allows_adapter_and_worker`, `test_ignores_spikes_and_tools_parity`, `test_flags_hex_color_in_tsx` (`#ff0000` in `src/web/src/App.tsx`, rule `hardcoded-color`), `test_flags_rgb_function_in_css`, `test_allows_tokens_css`, `test_cli_exit_codes`.
- [ ] **Step 2: Write failing tests (ownership)** — `test_last_match_wins_negation`, `test_no_match_denied`, `test_double_star_depth`, `test_single_star_not_cross_segment`, `test_rename_counts_both_paths` (uses a temp git repo with `git mv` across owned/unowned dirs), `test_deleted_file_counts`, `test_path_with_spaces`, `test_role_from_branch`, `test_unknown_role_exit_2`, `test_non_agent_branch_exit_0`, `test_real_rules_file_loads_and_covers_agent_md_roles` (every role in AGENT.md §4 table is a key).
- [ ] **Step 3: Run** `uv run pytest tests/tools -v` — Expected FAIL.
- [ ] **Step 4: Implement** both tools. Boundary check uses `ast` for Python (Import/ImportFrom first dotted component `== "integrate"`, plus `importlib.import_module`/`__import__` calls with a constant string argument); regex for web files (`#[0-9a-fA-F]{3,8}\b`, `\b(rgb|rgba|hsl|hsla)\(`, `font-family\s*:` in `.css/.ts/.tsx` under `src/web/src` except `styles/tokens.css`). Ownership glob → regex translation by hand (not `fnmatch`).
- [ ] **Step 5: Run** `uv run pytest tests/tools -v && uv run python tools/check_boundaries.py .` — Expected PASS, exit 0.
- [ ] **Step 6: Commit** `feat(tools): boundary and ownership guards`.

### Task 4: Web skeleton and contract pipeline

**Files:**
- Create: `src/web/package.json`, `tsconfig.json` (strict, `noUncheckedIndexedAccess`), `vite.config.ts` (proxy `/api` → `http://127.0.0.1:8000`; vitest jsdom), `index.html`, `src/main.tsx`, `src/App.tsx`, `src/api/client.ts`, `src/api/generated/schema.d.ts` (generated), `src/App.test.tsx`, `src/web/openapi.json` (generated), `tools/gen_api.py`
- Test: `tests/tools/test_gen_api.py`, `src/web/src/App.test.tsx`

**Interfaces:**
- Consumes: `integrate_ui.api.app.create_app` (Task 2).
- Produces:
  ```python
  # tools/gen_api.py
  def dump_openapi(out: Path) -> None           # json.dumps(app.openapi(), indent=2, sort_keys=True) + "\n"
  def main(argv=None) -> int                    # default writes src/web/openapi.json; --check exits 1 if file differs
  ```
  ```ts
  // src/web/src/api/client.ts
  export const api: Client<paths>               // openapi-fetch bound to "/"
  // src/web/src/App.tsx   default export <App/> showing library version or an "unavailable" message
  ```
  npm scripts: `dev`, `build`, `test` (vitest run), `typecheck` (tsc --noEmit), `gen:api` (`openapi-typescript openapi.json -o src/api/generated/schema.d.ts`).

- [ ] **Step 1: Write failing tests** — `test_gen_api.py::test_dump_is_deterministic` (two dumps byte-equal), `::test_check_detects_drift` (edit file → exit 1), `::test_contains_health_path` (`"/api/health"` in `paths`). `App.test.tsx::test_renders_library_version` (mock fetch → `{status:"ok", app_version:"0.0.0", library:{status:"ok", version:"1.0.0", ...}}` → text "integrate 1.0.0"), `::test_renders_unavailable` (library.status "unavailable", error "jax missing" → text contains "jax missing").
- [ ] **Step 2: Run** both suites — Expected FAIL.
- [ ] **Step 3: Implement** `gen_api.py`; scaffold the web app by hand (no template generator, to keep files minimal); `App.tsx` styles only via `var(--…)` from `styles/app.css` (no colors); import `styles/tokens.css` placeholder created in Task 5 (create an empty file now, filled in Task 5).
- [ ] **Step 4: Run** `uv run python tools/gen_api.py && npm --prefix src/web install && npm --prefix src/web run gen:api && npm --prefix src/web run typecheck && npm --prefix src/web test && uv run pytest tests/tools/test_gen_api.py -v` — Expected PASS; `git diff --stat` shows generated files only as new.
- [ ] **Step 5: Commit** (include `package-lock.json`) `feat(web): skeleton and generated API contract`.

### Task 5: Design tokens pipeline

**Files:**
- Create: `docs/design/tokens.json`, `tools/gen_design.py`, `src/web/src/styles/tokens.css` (generated), `src/web/src/styles/app.css`
- Test: `tests/tools/test_gen_design.py`

**Interfaces:**
- Produces:
  ```python
  class TokenError(ValueError)
  def build_css(tokens: dict) -> str     # deterministic; validates
  def main(argv=None) -> int             # writes tokens.css; --check exits 1 on drift
  ```
  `tokens.json` shape: `{"color": {"light": {name: "#rrggbb"}, "dark": {name: "#rrggbb"}}, "space": {"1": "4px", …}, "radius": {…}, "font": {"sans": "...", "mono": "..."}, "size": {"text-sm": "12px", …}}`. Starter color names: `bg, surface, surface-raised, text, text-muted, border, accent, accent-text, danger, warning, success, kind-data, kind-prior, kind-forward, kind-post`. Starter values: accent `#4338ca`; kind-data `#0ea5e9`, kind-prior `#f59e0b`, kind-forward `#a855f7`, kind-post `#10b981` (from the approved mockups; fresh identity per OPEN-D default; both light and dark values required).
  CSS output: `:root { --color-bg: …; … }`, then `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { … } }`, then `:root[data-theme="dark"] { … }`; names as `--color-<name>`, `--space-<k>`, `--radius-<k>`, `--font-<k>`, `--size-<k>`.

- [ ] **Step 1: Write failing tests** — `test_emits_root_and_both_dark_blocks`; `test_missing_dark_token_raises` (name in light only → `TokenError` naming it); `test_invalid_hex_raises` (`"#12"`, `"red"`); `test_deterministic_regardless_of_key_order` (shuffled input dict → identical string); `test_check_mode_detects_drift`; `test_committed_tokens_css_is_current` (runs `--check`).
- [ ] **Step 2: Run** — Expected FAIL.
- [ ] **Step 3: Implement** `build_css` (sorted keys, 2-space indent, trailing newline) and write the starter `tokens.json`; write `app.css` using only `var(--…)`; generate `tokens.css`.
- [ ] **Step 4: Run** `uv run pytest tests/tools/test_gen_design.py -v && uv run python tools/check_boundaries.py . && npm --prefix src/web run typecheck` — Expected PASS.
- [ ] **Step 5: Commit** `feat(design): token pipeline`.

### Task 6: Parity scanner and baseline

**Files:**
- Create: `tools/parity_scan.py`, `docs/parity/UPSTREAM.md`, `docs/parity/api_snapshot.json` (generated), `docs/parity/PARITY.md` (generated ledger)
- Test: `tests/tools/test_parity_scan.py` (fixture package `fakelib` created in `tmp_path`)

**Interfaces:**
- Produces:
  ```python
  def snapshot(module_name: str = "integrate") -> dict
  # {"library": {"version","git_sha","status"},
  #  "symbols": {"<module>.<qualname>": {"kind": "function"|"class", "signature": str, "kwargs_keys": [str], "aliases": [str], "doc_first_line": str, "source_available": bool}},
  #  "exports": {"<export_name>": "<module>.<qualname>"},
  #  "gallery": [relative .py paths under <library root>/examples/gallery], "cli": [script names from library pyproject [project.scripts]]}
  def diff(old: dict, new: dict) -> dict          # {"added": [...], "removed": [...], "changed": [...]} over canonical symbol names; "changed" = signature or kwargs_keys differ
  def write_ledger(snap: dict, ledger_path: Path) -> None   # table | symbol | aliases | status | module/spec | notes |; preserves status/notes of existing rows; new → "unreviewed"; vanished → "removed-upstream"
  def main(argv=None) -> int                      # subcommands: snapshot [--out], diff --against FILE, ledger
  ```
  `kwargs_keys`: constant string keys found via AST in the function source for `kwargs.get("k")`, `kwargs.pop("k")`, `kwargs["k"]`, `"k" in kwargs` (name of the `**` parameter taken from the signature, not assumed `kwargs`).
  Allowed ledger statuses: `unreviewed | covered | partial | planned | excluded | removed-upstream`.

- [ ] **Step 1: Write failing tests** against `fakelib`: `test_alias_collapses_to_one_symbol` (`from .a import f as g` re-exported → one symbol, `aliases == ["g"]`, both in `exports`); `test_kwargs_only_function` (`def f(**opts)` mining `opts.get("alpha")` → `["alpha"]`); `test_object_without_source_does_not_crash` (re-export of `math.sqrt` → `source_available is False`, `kwargs_keys == []`); `test_non_callables_ignored`; `test_underscore_names_ignored`; `test_diff_added_removed_changed`; `test_ledger_preserves_manual_status` (existing row `covered` + note survives rewrite, new symbol added as `unreviewed`, removed symbol flagged); `test_gallery_listed`.
- [ ] **Step 2: Run** — Expected FAIL.
- [ ] **Step 3: Implement** using `importlib`, `inspect`, `ast`; canonical name from `obj.__module__` + `obj.__qualname__`; exports taken from `dir(module)` public names that are functions/classes defined in a submodule of the same package.
- [ ] **Step 4: Run** `uv run pytest tests/tools/test_parity_scan.py -v` — Expected PASS. Then run the real baseline: `uv run python tools/parity_scan.py snapshot --out docs/parity/api_snapshot.json && uv run python tools/parity_scan.py ledger`; check the snapshot has > 100 symbols and the file is < 1 MB.
- [ ] **Step 5: Write `docs/parity/UPSTREAM.md`** (SHA above, branch `ui`, library version 1.0.0, date 2026-10-18, procedure to bump: update SHA → rerun scan → review diff → update ledger → ADR if breaking).
- [ ] **Step 6: Commit** `feat(parity): scanner and baseline snapshot`.

### Task 7: Agent definitions and commands

**Files:**
- Create: `.claude/agents/{ux-architect,parity-scout,core-dev,web-dev,viz-dev,desktop-dev,qa,reviewer,docs-writer}.md`, `.claude/commands/parity-scan.md`, `.claude/commands/new-feature.md`, `docs/decisions/ADR-0003-agent-definitions.md`
- Test: `tests/tools/test_agents.py`

**Interfaces:**
- Consumes: `.github/agent-ownership.yml` (Task 3), AGENT.md §4–§5.
- Produces: each agent file has YAML frontmatter `name` (== filename stem), `description` (one sentence beginning "Use when …"), `tools` (comma list), body with sections `Role`, `Owns`, `Must not`, `Before you start` (read `AGENT.md`, `docs/STATUS.md`, role docs), `Report format` (done / files touched / risks / open questions / next). `orchestrator` is the main session and has **no** agent file.

- [ ] **Step 1: Verify the current Claude Code subagent file format** (frontmatter fields, tool names, command file format) against official docs using the `claude-code-guide` agent; record fields and any path-restriction capability in ADR-0003. Adjust the test's required-keys list to the verified set.
- [ ] **Step 2: Write failing tests** — `test_every_ownership_role_has_agent_file` (all keys of `roles` except `orchestrator`), `test_no_agent_file_without_ownership_role`, `test_frontmatter_keys_and_name_matches_stem`, `test_description_starts_with_use_when`, `test_body_has_required_sections`, `test_body_points_to_agent_md`, `test_reviewer_has_no_write_tools` (no Write/Edit/NotebookEdit in `tools`), `test_roles_named_in_agent_md`.
- [ ] **Step 3: Run** — Expected FAIL.
- [ ] **Step 4: Write the nine agent files** from AGENT.md §4 (ownership and "must not" columns verbatim; tools minimal per role: `reviewer` Read/Grep/Glob/Bash only; `ux-architect`, `docs-writer`, `parity-scout` Read/Grep/Glob/Write/Edit/Bash; `core-dev`, `web-dev`, `viz-dev`, `desktop-dev`, `qa` the same plus WebFetch), plus the two commands (`/parity-scan` runs the scanner and summarizes the diff; `/new-feature <module>` prints the AGENT.md §5 definition-of-done checklist and the handoff chain).
- [ ] **Step 5: Run** `uv run pytest tests/tools/test_agents.py -v` — Expected PASS.
- [ ] **Step 6: Commit** `feat(agents): role definitions and commands`.

### Task 8: CI workflows

**Files:**
- Create: `.github/workflows/ci.yml`, `.github/workflows/parity-weekly.yml`
- Test: `tests/tools/test_workflows.py`

**Interfaces:**
- Produces: `ci.yml` jobs `backend` (uv sync with the upstream SHA from `docs/parity/UPSTREAM.md` installed from the git URL instead of the local path; `ruff check`; `pytest`), `web` (`npm ci`, `gen:api` then `git diff --exit-code`, `typecheck`, `test`, `build`), `guards` (`check_boundaries`, `check_ownership --base origin/${{ github.base_ref }} --branch ${{ github.head_ref }}`, `gen_api --check`, `gen_design --check`). `parity-weekly.yml`: `schedule` (weekly) + `workflow_dispatch`; scans upstream `ui` HEAD, diffs against the committed snapshot, and opens one issue with `gh issue create` when the diff is non-empty.

- [ ] **Step 1: Write failing tests** — `test_workflows_parse_as_yaml`; `test_ci_has_three_jobs_and_runs_guards` (substring checks for the four guard commands); `test_parity_weekly_has_schedule_and_dispatch`; `test_ci_uses_pinned_sha_not_pypi` (workflow text references the SHA read from UPSTREAM.md or `UPSTREAM.md` itself, and does not contain `pip install integrate_module`).
- [ ] **Step 2: Run** — Expected FAIL.
- [ ] **Step 3: Write both workflows.** Note in the file header comment that they cannot be exercised until a remote exists.
- [ ] **Step 4: Run** `uv run pytest tests/tools/test_workflows.py -v` — Expected PASS.
- [ ] **Step 5: Commit** `ci: workflows`.

### Task 9: Spike S1 — desktop shell (ADR-0004)

**Files:**
- Create: `spikes/s1-shell/` (throwaway), `docs/decisions/ADR-0004-desktop-shell.md`

Spikes are exploratory: no TDD; each has acceptance criteria and ends in an ADR. Time-box: one working session. Code under `spikes/` is not product code and is exempt from the boundary check.

**Interfaces:** Produces the decision: `pywebview` vs `Tauri 2 + Python sidecar` (vs deferring to the browser-only launcher).

- [ ] **Step 1: Build the minimal pywebview launcher** that starts `integrate-ui serve` as a child process on a free port, opens a native window on the built web app (or Vite dev server), and exposes one JS-callable `pick_folder()` that returns an absolute path to the page.
- [ ] **Step 2: Measure** (Linux; Windows/macOS marked "not verified"): window opens; native folder dialog returns a path displayed in the page; closing the window leaves **no** orphan Python process (`pgrep -f integrate-ui`); cold start to first paint (median of 5).
- [ ] **Step 3: Repeat for Tauri 2 with the Python sidecar** if `cargo` is present; if not, record "not evaluated: Rust toolchain missing" and the install cost.
- [ ] **Step 4: Write ADR-0004** with a results table, rule "choose pywebview unless it fails folder dialog or clean shutdown", the decision, and consequences for `src/desktop/` layout and packaging.
- [ ] **Step 5: Commit** `docs(adr): desktop shell spike`.

### Task 10: Spike S2 — interactive rendering at scale (ADR-0005)

**Files:**
- Create: `spikes/s2-render/`, `docs/decisions/ADR-0005-rendering-stack.md`

**Interfaces:** Produces the decision on the Tier-2 rendering stack for map points, Voronoi/polygon cells and sections.

- [ ] **Step 1: Generate synthetic data** (seeded): 10⁵ and 10⁶ sounding points on survey lines with a value and a flag; a 2000 × 100 section grid; 10⁴ polygon cells.
- [ ] **Step 2: Build harnesses for the candidates**: deck.gl (`ScatterplotLayer`, `PolygonLayer`, `BitmapLayer` for the section) vs plain Canvas2D vs custom WebGL for points and the section image.
- [ ] **Step 3: Measure with Playwright (headless Chromium)**: pan/zoom frame rate, rectangle-brush selection latency, and initial render time at 10⁵ and 10⁶. Record `GPU: software rendering` in the ADR — headless numbers are a lower bound; list the exact command so the owner can re-run on a GPU machine.
- [ ] **Step 4: Pass criteria** (from AGENT.md §6): brush/selection < 100 ms and pan ≥ 30 fps at 10⁵ points under software rendering; note behavior at 10⁶.
- [ ] **Step 5: Write ADR-0005** (table, decision, how the selection store interfaces with the chosen renderer, fallback strategy such as server-side decimation).
- [ ] **Step 6: Commit** `docs(adr): rendering stack spike`.

### Task 11: Spike S3 — schema-driven forms (ADR-0006)

**Files:**
- Create: `spikes/s3-forms/`, `docs/decisions/ADR-0006-forms.md`

**Interfaces:** Produces the `ModuleSpec` field vocabulary and the chosen form renderer.

- [ ] **Step 1: Hand-write spec fragments** (pydantic models) for three real library functions — `prior_model_layered`, `integrate_rejection`, `plot_profile` — covering: number with range/unit, choice, bool, file path, h5 key, `advanced` flag, a cross-field rule (e.g. `N_use` must be positive), and `source="integrate.<fn>(<arg>)"`.
- [ ] **Step 2: Count discoverability**: for each function, how many options are visible in the signature vs only via kwargs mining (use `tools/parity_scan.py` output); put the numbers in the ADR as evidence for the upstream "option registry" ask.
- [ ] **Step 3: Render the three forms** with an off-the-shelf JSON-Schema form library and with a ~150-line custom renderer; compare: advanced collapse, units, cross-field errors, custom widgets (file/h5key), bundle size, accessibility (keyboard path).
- [ ] **Step 4: Write ADR-0006** with the field vocabulary, the renderer choice and the extension points for custom widgets.
- [ ] **Step 5: Commit** `docs(adr): schema forms spike`.

### Task 12: Spike S4 — binary array transfer (ADR-0007)

**Files:**
- Create: `spikes/s4-transfer/`, `docs/decisions/ADR-0007-array-transfer.md`

**Interfaces:** Produces the wire format for large numeric arrays and the endpoint conventions.

- [ ] **Step 1: Implement endpoints** returning the same float32 payload (10⁶ soundings × 5 columns, and a 2000 × 100 section) as: JSON, msgpack, Arrow IPC, and raw typed-array bytes with a small JSON header (shape/dtype/endianness).
- [ ] **Step 2: Measure in headless Chromium**: payload size (raw and gzip), time to a usable `Float32Array`, and peak JS heap.
- [ ] **Step 3: Check ergonomics**: OpenAPI representation (how the generated TS client types a binary response), range/viewport query support, caching by file hash.
- [ ] **Step 4: Write ADR-0007** with the table and the decision (default expectation: raw typed arrays + header for dense arrays, JSON for metadata).
- [ ] **Step 5: Commit** `docs(adr): array transfer spike`.

### Task 13: Phase 0 exit

**Files:**
- Create: `docs/ROADMAP.md`
- Modify: `docs/STATUS.md`, `docs/PLAN.md` (§3 shell decision, §4 candidate-tech list updated from ADRs 0004–0007)

- [ ] **Step 1: Write `docs/ROADMAP.md`** — phases 1–8 from PLAN §10 as checkbox lists; Phase 0 checked; each Phase 1 item linked to the ADR it depends on.
- [ ] **Step 2: Run the full gate**: `uv run ruff check . && uv run pytest && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test` — Expected: all pass.
- [ ] **Step 3: Update `docs/STATUS.md`**: Phase 0 done, decisions from ADRs 0004–0007, Phase 1 next steps, and the open item "remote creation (OPEN-F)".
- [ ] **Step 4: Commit** `docs: phase 0 exit`.
- [ ] **Step 5: Ask the owner** whether and where to create the GitHub remote; do nothing remote-facing until answered.
