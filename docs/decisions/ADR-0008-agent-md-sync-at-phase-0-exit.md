# ADR-0008: Sync AGENT.md with the ownership file and the real commands at Phase 0 exit

Accepted 2026-10-20: the owner approved this ADR as written, and the change list in (d) was applied in the commit
`chore: apply ADR-0008 (AGENT.md/ownership sync)` (see "Applied" under (d)). Everything below, up to "Decision",
describes the state before that commit (HEAD `8364179`). AGENT.md section 9 says a change to AGENT.md or the
architecture needs an ADR, and the owner decides. Drafted by the Phase 0 final-review fix pass (2026-10-19).

## Context

At Phase 0 exit three documents describe who may write what, and they disagree; AGENT.md section 8 also lists
commands that do not work today; and AGENT.md rule 3 has exemptions that exist in code but not in the text. The
first Phase 1 dispatch of `core-dev` would break its own instructions (it must regenerate files under `src/web`
that its own agent file forbids touching). Phase 1 was not to start before this was decided; it is decided now.

Facts checked against the files at HEAD (all read directly; "verified" means by reading or running, nothing
here is taken from memory):

- `.claude/agents/<role>.md` "Owns" and "Must not" are copies of AGENT.md section 4, enforced by
  `tests/tools/test_agents.py::test_owns_and_must_not_match_agent_md_verbatim`. So the agent files and AGENT.md
  agree by construction; the divergence is between those two and `.github/agent-ownership.yml`.
- `.github/agent-ownership.yml`: patterns per role, last matching pattern wins, `!` negates, an unmatched path is
  not allowed.
- ADR-0003's "R27" list (update of 2026-10-19) is imprecise. Corrections are marked below.
- `tools/check_ownership.py` is advisory today (ADR-0003 update): it reads the yml from the PR checkout and exits 0
  for branches not named `agent/<role>/<topic>`.

### Exact mismatches, AGENT.md section 4 (= agent files) against `.github/agent-ownership.yml`

| # | Role | AGENT.md section 4 and agent file | `agent-ownership.yml` | Effect |
|---|------|-----------------------------------|-----------------------|--------|
| 1 | `core-dev` | Owns `src/backend/**`, `tools/`, `tests/backend/`. Must not touch `src/web` or `src/desktop`. | Also owns `src/web/openapi.json` and `src/web/src/api/generated/**`; `tests/*.py`; `tests/tools/**`; `tools/**` minus `tools/parity_scan.py` and `tools/gen_design.py` | Every contract change makes `core-dev` rewrite `openapi.json` and `schema.d.ts` (`tools/gen_api.py`), which its instructions forbid. ADR-0003's R27 text said "tools/** minus two scripts" without naming `gen_design.py` as the second one; AGENT.md's `tools/` in fact includes both scripts. |
| 2 | `web-dev` | Owns `src/web/**` except `src/web/src/viz/**`, and `tests/web/` | `src/web/**` minus `src/web/src/viz/**`, minus the two generated contract paths, minus `src/web/src/styles/tokens.css`; plus `tests/web/**` | AGENT.md lets web-dev hand-edit generated files (rule 4 says never hand-write API types). |
| 3 | `web-dev` | `tests/web/` is owned | Same | **`tests/web/` is never run.** Verified 2026-10-19: a probe file `tests/web/probe.test.ts` was not picked up by `npm --prefix src/web test` (vitest root is `src/web`; 4 tests ran, the probe was removed). No file under `tests/web/` exists. |
| 4 | `ux-architect` | Owns `docs/design/**` only; must not write app code | Also `tools/gen_design.py` and `src/web/src/styles/tokens.css` | `tokens.css` is generated from `docs/design/tokens.json` by `tools/gen_design.py`; the person who edits tokens must regenerate it (the first Phase 2 ROADMAP item, R21, does exactly that). `tests/tools/test_gen_design.py` is owned by `core-dev` (via `tests/tools/**`), not by the owner of the script. |
| 5 | `parity-scout` | Owns `docs/parity/**`, `tools/parity_scan.py`, issues | Same | Matches. But `tests/tools/test_parity_scan.py` is owned by `core-dev` (via `tests/tools/**`) while the scanner fix is a Phase 1 `parity-scout` item, so that item cannot update its own test. |
| 6 | `qa` | `tests/e2e/**`, `tests/golden/**`, perf/a11y/visual suites, CI config | `tests/e2e/**`, `tests/golden/**`, `.github/workflows/**` | No path for perf, a11y or visual suites; `.github/dependabot.yml` (ROADMAP) and any CI constraints file match no role at all. |
| 7 | `orchestrator` | `docs/ROADMAP.md`, `docs/decisions/`, triage, merges | Also `AGENT.md`, `CLAUDE.md`, `LICENSE`, `.python-version`, `docs/PLAN.md`, `docs/STATUS.md`, `docs/superpowers/**`, `.claude/**`, `.github/agent-ownership.yml`, `pyproject.toml`, `uv.lock`, `.gitignore`, `spikes/**` | The row understates the role. `uv.lock` is a dead entry (the lock is git-ignored and not committed, ADR-0002). `pyproject.toml` is orchestrator-only, so `core-dev` cannot add a backend dependency, and the Phase 1 ROADMAP item that bundles the UI in the wheel needs `pyproject.toml` edits. |
| 8 | `viz-dev`, `desktop-dev`, `docs-writer`, `reviewer` | as listed in the file | identical | No mismatch (verified by comparing the three sources). |

Unowned paths today (match no role, so no agent branch may touch them): `.github/dependabot.yml`, `.gitattributes`
(both planned in `docs/ROADMAP.md`), and any `tests/<other>/` directory (for example `tests/perf/`).

### AGENT.md section 8 commands that are false today

- The heading says "(to be created in Phase 0)"; Phase 0 is over.
- `uv run integrate-ui serve  # backend + built web app`: `src/backend/integrate_ui/cli.py` starts the API only
  (verified); serving the built web app is a Phase 1 item.
- `npm --prefix src/web run e2e`: no `e2e` script exists in `src/web/package.json` (verified).
- `uv run python tools/parity_scan.py` without a subcommand exits 2 (verified by the controller); the working form
  is `diff --against docs/parity/api_snapshot.json`.
- `uv sync` works only with the sibling checkout `../integrate_module` (path source in `pyproject.toml`).

### Rule 3 exemptions that exist in code but not in the text

`tools/check_boundaries.py` scans `.py` files under `src/` only. These files also import or load the library and
are fine, but AGENT.md does not say so: `tools/parity_scan.py` (loads the library by name through `importlib`,
see its module docstring), `tests/backend/test_package.py` (imports `integrate` to assert its version, line 21),
and everything under `spikes/` (throwaway, not product code).

## Decision

Approved as written by the owner on 2026-10-20 and applied. Replacement text is exact; "was" blocks are for the
diff reader.

### (a) AGENT.md section 4: ownership table made consistent with the yml and with Phase 1

Replace the table (the header and separator rows stay). Cells must stay on one line each, because
`tests/tools/test_agents.py` copies the Owns and Must NOT cells verbatim into the agent files.

```diff
-| `orchestrator` (main session) | `docs/ROADMAP.md`, `docs/decisions/`, triage, merges | write feature code |
+| `orchestrator` (main session) | `docs/ROADMAP.md`, `docs/STATUS.md`, `docs/PLAN.md`, `docs/decisions/**`, `docs/superpowers/**`, `AGENT.md`, `CLAUDE.md`, `.claude/**`, `.github/agent-ownership.yml`, `pyproject.toml` (co-owned with `core-dev`), `.gitignore`, `.gitattributes`, `.python-version`, `LICENSE`, `spikes/**`, triage, merges | write feature code |
-| `ux-architect` | `docs/design/**` (tokens, components, layouts, interaction, a11y, plot-catalog) | write app code |
+| `ux-architect` | `docs/design/**` (tokens, components, layouts, interaction, a11y, plot-catalog), the token generator `tools/gen_design.py` with `tests/tools/test_gen_design.py`, and its generated output `src/web/src/styles/tokens.css` | write app code (the token generator and its output are the only code it may edit) |
-| `parity-scout` | `docs/parity/**`, `tools/parity_scan.py`, issues | edit code; edit upstream (drafts issues only) |
+| `parity-scout` | `docs/parity/**`, `tools/parity_scan.py` with `tests/tools/test_parity_scan.py`, issues | edit other code; edit upstream (drafts issues only) |
-| `core-dev` — *the Python agent* | `src/backend/**`, `tools/`, `tests/backend/` | touch `src/web` or `src/desktop` |
+| `core-dev` — *the Python agent* | `src/backend/**`, `tools/**` except `tools/parity_scan.py` and `tools/gen_design.py`, `tests/*.py`, `tests/backend/**`, `tests/tools/**` except the two script tests above, `pyproject.toml` (backend dependencies and packaging, co-owned with the orchestrator), and the generated contract files `src/web/openapi.json` and `src/web/src/api/generated/**` | touch `src/desktop`, or anything else under `src/web` |
-| `web-dev` | `src/web/**` except `src/web/src/viz/**`, `tests/web/` | import Python; hand-write API types |
+| `web-dev` | `src/web/**` except `src/web/src/viz/**`, the generated contract files `src/web/openapi.json` and `src/web/src/api/generated/**`, and `src/web/src/styles/tokens.css`; web tests live beside the code in `src/web/src/**/*.test.ts(x)` | import Python; hand-write API types; edit generated files |
 | `viz-dev` | `src/web/src/viz/**` (linked views, WebGL/Canvas, Tier-2 renderers, perf) | add science; own selection store design (ux-architect specifies) |
 | `desktop-dev` | `src/desktop/**` (shell, sidecar, packaging, installers, native integration) | fork UI behavior from web |
-| `qa` | `tests/e2e/**`, `tests/golden/**`, perf/a11y/visual suites, CI config | fix product code (files bugs) |
+| `qa` | `tests/e2e/**`, `tests/golden/**`, `tests/perf/**`, `tests/a11y/**`, `tests/visual/**`, CI config (`.github/**` except `.github/agent-ownership.yml`) | fix product code (files bugs) |
 | `reviewer` | nothing (comments only) | edit code |
 | `docs-writer` | `README.md`, `docs/user/**` | change behavior |
```

Notes on the choices (each is the owner's to change):

- Generated files: `core-dev` regenerates `src/web/openapi.json` and `schema.d.ts` with `tools/gen_api.py`; the CI
  drift check (`git diff --exit-code -- src/web/src/api/generated`) stays the safety net. `web-dev` consumes them.
- `pyproject.toml`: co-owned by `core-dev` (dependencies, packaging, wheel bundling) and the orchestrator. The
  alternative, keeping it orchestrator-only, forces an orchestrator hand-off for every backend dependency.
- `tests/web/`: dropped. Web tests are co-located in `src/web/src/` (`App.test.tsx` is already there), where
  vitest runs them and where `web-dev` (or, under `src/web/src/viz/`, `viz-dev`) already owns the path.
  Alternative: keep `tests/web/` and change the vitest `include` to reach outside its root. Not recommended.
- `qa` suite directories `tests/perf/`, `tests/a11y/`, `tests/visual/` are names proposed here; where the e2e and
  visual runner configuration (for example Playwright) lives is not decided and is unverified.
- `uv.lock` is removed from the orchestrator list (dead entry, ADR-0002).
- `.gitattributes` appears because `docs/ROADMAP.md` plans one; no such file exists yet.

### (b) AGENT.md section 8: commands made true today

```diff
-## 8. Commands (to be created in Phase 0)
+## 8. Commands (state at Phase 0 exit; lines marked "later" do not work yet)

 ```bash
-uv sync                               # Python >= 3.11 env
-uv run integrate-ui serve             # backend + built web app
-npm --prefix src/web run dev          # web dev server (proxy to backend)
-uv run pytest ; npm --prefix src/web run test ; npm --prefix src/web run e2e
-uv run python tools/parity_scan.py
+uv sync                               # Python >= 3.11 env; needs the sibling checkout ../integrate_module (README)
+uv run integrate-ui serve             # backend API only; later (Phase 1): also serves the built web app
+npm --prefix src/web run dev          # web dev server (proxy to backend)
+uv run ruff check . && uv run ruff format --check . && uv run pytest -W error   # as CI runs them
+npm --prefix src/web run typecheck ; npm --prefix src/web run test
+# later (Phase 3): npm --prefix src/web run e2e      (no such script yet)
+uv run python tools/parity_scan.py diff --against docs/parity/api_snapshot.json   # exit 0 none, 1 changes, 2 failure
 ```
```

### (c) AGENT.md section 3, rule 3: exemptions stated

```diff
-3. **One boundary.** Only `src/backend/integrate_ui/adapter/` (and worker entry points) imports `integrate`.
+3. **One boundary.** Only `src/backend/integrate_ui/adapter/` (and worker entry points) imports `integrate`.
+   Exempt, by name: `tools/parity_scan.py` (it must load the library to snapshot its public API),
+   `tests/backend/test_package.py` (asserts the installed library version) and everything under `spikes/`
+   (throwaway, not product code). `tools/check_boundaries.py` scans `src/` only.
```

### (d) What changes after approval, and the acceptance check

Files to change, all in one change by the orchestrator (AGENT.md, ownership yml and agent files are all
orchestrator-owned, and `tools/`/`tests/tools/` edits need the `core-dev` path, so use one orchestrator-supervised
branch and say so in the commit):

1. `AGENT.md`: sections 3 (rule 3), 4 and 8 as above.
2. `.github/agent-ownership.yml`: new patterns, keeping last-match-wins order (the `!` lines last in each role):
   `core-dev` gets `pyproject.toml`, `!tests/tools/test_parity_scan.py`, `!tests/tools/test_gen_design.py`;
   `ux-architect` gets `tests/tools/test_gen_design.py`; `parity-scout` gets `tests/tools/test_parity_scan.py`;
   `web-dev` loses `tests/web/**`; `qa` gets `tests/perf/**`, `tests/a11y/**`, `tests/visual/**` and
   `.github/**` followed by `!.github/agent-ownership.yml` (the `!` entry must come after `.github/**`);
   `orchestrator` loses `uv.lock`, gains `.gitattributes`.
3. `.claude/agents/core-dev.md`, `web-dev.md`, `ux-architect.md`, `parity-scout.md` and `qa.md`: the "Owns" and
   "Must not" sections must equal the new section 4 cells character for character (the `orchestrator` has no
   agent file).
4. `tests/tools/test_agents.py`: no change is needed for the verbatim test (it reads the table); add the check
   below. `tests/tools/test_check_ownership.py` may need cases for the new `!` ordering (unverified; verified when
   applying: the existing table of cases did not cover the new `!` entries, so cases were added, see "Applied").
5. `docs/decisions/ADR-0003-agent-definitions.md`: add a pointer that ADR-0008 resolved the R27 divergence;
   `docs/STATUS.md` and `docs/ROADMAP.md`: remove the "owner decisions pending" item and the R27 ROADMAP bullet.

Acceptance check (to run after the change):

- `uv run pytest tests/tools -q` passes (the verbatim Owns/Must-not test is the existing guard for agent files
  against AGENT.md).
- New test in `tests/tools/test_agents.py`: for every role, each backticked path in the AGENT.md Owns cell, other
  than prose, matches at least one pattern of that role in the yml, and every non-negated pattern of the yml role
  appears in the Owns cell; so the two cannot drift again. (Written after approval; not written here.)
- `uv run python tools/check_ownership.py --base origin/main --branch agent/core-dev/probe` on a branch that edits
  `src/web/openapi.json` exits 0, and the same on `agent/web-dev/probe` exits 1.
- `uv run python tools/gen_api.py --check` and `gen_design.py --check` still pass; `npm --prefix src/web test`
  still runs the co-located tests.

Applied (2026-10-20, one commit `chore: apply ADR-0008 (AGENT.md/ownership sync)`; the commit is local until the
owner pushes it):

- (d)1 done: `AGENT.md` sections 3 (rule 3), 4 and 8 carry the exact text of (a), (b) and (c); nothing else in
  `AGENT.md` changed.
- (d)2 done: `.github/agent-ownership.yml` has the listed pattern changes. In `core-dev` the `!` entries now stand
  after all positive patterns (the order is last-match-wins, and no positive pattern matches the negated paths).
  Every tracked file is still owned by at least one role, and no previously allowed tracked file became orphaned
  (compared old against new yml for all tracked files).
- (d)3 done: the Owns and Must-not sections of the `core-dev`, `web-dev`, `ux-architect`, `parity-scout` and `qa`
  agent files equal the new section 4 cells (guarded by the existing verbatim test).
- (d)4 done: `tests/tools/test_agents.py::test_owns_cell_and_ownership_yml_cannot_drift` was added
  (one case per role, all 10 roles; a backticked token in an Owns cell counts as a path unless it is a role name); it was checked to fail on
  three deliberately broken copies (extra yml pattern, removed yml pattern, Owns cell naming an uncovered path).
  `tests/tools/test_check_ownership.py` got 22 new cases in `test_real_rules_encode_the_role_table`, among them
  `qa` on `.github/agent-ownership.yml` (denied: the `!` must stay after `.github/**`; checked to fail when the
  order is swapped).
- (d)5 done: ADR-0003 pointer, `docs/STATUS.md` and `docs/ROADMAP.md` updated.
- The `qa` suite directory names and the location of the e2e runner configuration are still not decided (as noted
  in (a)); the three `tests/<suite>/` names are only ownership patterns until a suite exists.

## Consequences

- The first `core-dev` dispatch can regenerate the API contract files, bundle the UI (`pyproject.toml`), and
  carry out the Phase 1 ROADMAP items without a hand-off to the orchestrator for each dependency.
- `ux-architect` can fix the dark-mode accent token and regenerate `tokens.css` in the same branch (the first
  Phase 2 ROADMAP item).
- Web tests will run, because they sit under the vitest root.
- Costs: more shared paths (`pyproject.toml`, `.github/**` for qa) and a longer table; the three sources must
  still be edited together, which the new acceptance test enforces for the table against the yml.
- Not fixed here: `tools/check_ownership.py` still trusts the yml of the PR checkout and ignores non-agent
  branches (see the ADR-0003 update and the CI hardening item in `docs/ROADMAP.md`).
- If the owner declines, the Phase 1 items that need `src/web` generated files or `pyproject.toml` must be
  dispatched with the orchestrator doing those edits, and `tests/web/` should be removed from the yml anyway.

## Status

Accepted, 2026-10-20 (owner approved as written). Proposed 2026-10-19.
