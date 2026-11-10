# ROADMAP

Owner: orchestrator (AGENT.md section 4). Source of the phases: [`PLAN.md`](PLAN.md) section 10. Current state and
pending owner decisions: [`STATUS.md`](STATUS.md). Last updated 2026-10-21 (ADR-0008 and ADR-0009 accepted; CSP gate cleared, local).

Read this before relying on an ADR: **ADR-0004, ADR-0005 and ADR-0007 are Proposed, not decided; ADR-0006 was accepted on 2026-11-10 (custom form renderer).** (ADR-0008, the AGENT.md and ownership sync, was accepted on 2026-10-20 and applied.)
Each one names the owner decision or check that settles it (table below). Phase 1 and later items that depend on
them say so and may have to change if the owner decides differently.

| ADR | Topic | Status | What settles it |
|-----|-------|--------|-----------------|
| [ADR-0001](decisions/ADR-0001-architecture.md) | One TypeScript UI, two shells | Accepted | n/a |
| [ADR-0002](decisions/ADR-0002-library-pin.md) | Library pinned by git SHA | Accepted | n/a (bump procedure in `docs/parity/UPSTREAM.md`) |
| [ADR-0003](decisions/ADR-0003-agent-definitions.md) | Agent definitions | Accepted | n/a (the R27 divergence from the ownership file was resolved by ADR-0008) |
| [ADR-0004](decisions/ADR-0004-desktop-shell.md) | Desktop shell: pywebview | **Proposed** | Owner runs the 1-minute human check on Linux (folder dialog by click, title-bar X leaves no orphan); Windows and macOS NOT VERIFIED; Tauri not evaluated |
| [ADR-0005](decisions/ADR-0005-rendering-stack.md) | Tier-2 rendering: custom WebGL2 | **Proposed** | (1) owner confirms the ownership trade-off of a custom WebGL layer, (2) same harness run in WebKitGTK/WKWebView, (3) a CI performance budget for 4 logical CPUs |
| [ADR-0006](decisions/ADR-0006-forms.md) | Forms: custom renderer over an `x-*` vocabulary | Accepted 2026-11-10 | n/a (owner chose the custom renderer; keyboard path, large-form timing and real file widgets are product requirements) |
| [ADR-0007](decisions/ADR-0007-array-transfer.md) | Arrays: raw typed-array bytes + `X-Array-Meta` | **Proposed** | Owner picks raw or Arrow IPC; network time, peak heap, FastAPI binary route not evaluated |
| [ADR-0008](decisions/ADR-0008-agent-md-sync-at-phase-0-exit.md) | AGENT.md sections 3, 4, 8 synced with the ownership file and the real commands | Accepted 2026-10-20 | n/a (applied; the drift test in `tests/tools/test_agents.py` guards the table against the ownership file) |

## Phase 0: Bootstrap and spikes (done 2026-10-19)

- [x] Repo, MIT licence, uv/pyproject, `CLAUDE.md` importing `AGENT.md`, ADR-0001 and ADR-0002
- [x] Backend skeleton: `integrate_ui.adapter.library_info()`, FastAPI `create_app()`, `GET /api/health`
- [x] Guards: `tools/check_boundaries.py`, `tools/check_ownership.py` + `.github/agent-ownership.yml`
- [x] Web skeleton (Vite, React, strict TypeScript, vitest) and the contract pipeline (`tools/gen_api.py` -> `openapi.json` -> generated types)
- [x] Design token pipeline (`docs/design/tokens.json` -> `tools/gen_design.py` -> `tokens.css`)
- [x] Parity scanner and baseline at upstream SHA `0b5e6bf` (`docs/parity/`)
- [x] Agent definitions and slash commands (ADR-0003)
- [x] CI: `ci.yml` and `parity-weekly.yml`
- [x] Spike S1 desktop shell -> ADR-0004 (Proposed)
- [x] Spike S2 rendering at scale -> ADR-0005 (Proposed)
- [x] Spike S3 schema forms -> ADR-0006 (Proposed)
- [x] Spike S4 array transfer -> ADR-0007 (Proposed)
- [x] Phase 0 exit: this roadmap, STATUS, PLAN sync, full gate run

## Phase 1: Backend foundation (core-dev, parity-scout)

Outcome: adapter, project/lineage, jobs, API + OpenAPI, ModuleSpec -> schema, h5 inspector, Tier-1 figure service, parity baseline.

- [ ] **First, before the first file or job route: local-server threat model** (core-dev; from the final whole-branch review, I4). Binding to loopback (`cli.py` default host `127.0.0.1`) does not stop DNS rebinding or cross-site "simple" POSTs from a web page open in the same browser, and Phase 1 adds endpoints that read files and start jobs. Add before any such route exists:
  - [x] Host allow-list: only `127.0.0.1`, `localhost` and `[::1]` (plus names given with `--allowed-host`); implemented as `AllowedHostMiddleware` (a strict, standalone ASGI middleware; a specific IP-literal `--host` or, with `--allow-network`, a typed host name is allowed automatically) in `api/security.py`;
  - [x] no CORS (the UI is same-origin: the Vite proxy in development, the served `dist` in production);
  - [x] JSON-only mutating requests: `JsonOnlyMutations` answers 415 to `POST`, `PUT`, `PATCH`, `DELETE` under `/api` unless the Content-Type is `application/json` (so a cross-site form post or no-content-type post is refused, also without a body);
  - [x] a per-launch random token for `integrate-ui serve` (the desktop shell's side is specified in ADR-0009 (Accepted 2026-10-20) and ADR-0004's "Update 2026-10-20 (token)" section, and built with the shell; `src/desktop` does not exist yet), printed as an `open:` URL (Jupyter style, in the URL fragment) and required on every `/api` call as `Authorization: Bearer`; `TokenAuthMiddleware` in `api/auth.py`, `INTEGRATE_UI_TOKEN` for development and the shell, bearer scheme and `401` in the OpenAPI contract; [ADR-0009](decisions/ADR-0009-local-server-token-and-project-root.md) (Accepted 2026-10-20). Backend side and web client + dev proxy done locally (the UI reads the fragment, keeps the token in `sessionStorage`, sends the header; the Vite proxy adds it from `INTEGRATE_UI_TOKEN`);
  - [x] no WebSocket under `/api`: the token middleware closes a `websocket` scope before accept (progress streaming uses `fetch`; ADR-0009);
  - [x] file access rooted at the open project folder (no arbitrary paths from the client): path service done locally (`project/paths.py`: `resolve_inside`, `ProjectRoot`; rejects absolute, drive, UNC, `~`, NUL, backslash, `..`, reserved device names and any symlink that leaves the real root); the open-project route (the only place an absolute path is accepted) and the first file route (`GET /api/project/files`, project-relative `dir`) use it and follow the ADR-0009 "first file route must" checklist (constant error bodies, no absolute path in any response, a constant 422 and 500, symlinks never followed, token and JSON-only on every route); local, not pushed. [ADR-0009](decisions/ADR-0009-local-server-token-and-project-root.md) (Accepted 2026-10-20);
  - [x] the absolute library `path` is gone from `GET /api/health` (`LibraryInfoModel`; the adapter's own dataclass keeps it); the `error` text of `/api/health` is sanitised too (`sanitize_error_text`: first line, absolute paths replaced by `<path>`, at most 300 characters; the full detail goes to the `integrate_ui.adapter` log on stderr);
  - [x] a non-loopback `--host` is refused (exit 2, nothing bound) unless `--allow-network` is given (owner decision 2026-10-20: the token travels over plain HTTP in clear text, so a network bind is unsupported and at risk); with the flag, `serve` warns on stderr, a typed host name or specific IP is allowed as a `Host` (the printed URL answers; the hostname `--host` gap is closed; a typed name is trusted as a `Host`, so keep it under your own DNS), wildcard binds allow only loopback plus `--allowed-host`; local commit, not pushed;
  - [x] move FastAPI's `/docs`, `/redoc` and `/openapi.json` to `/api/docs`, `/api/redoc` and `/api/openapi.json` so they never collide with single-page-app routes (`tools/gen_api.py` uses `app.openapi()` and is unaffected);
  - Part 1 (host list, no CORS, JSON-only, health path, warning, docs paths) is done and pushed; part 2 is the token (backend and web client done locally) and project-rooted access (path service, open-project route and first file route done locally). The parent item stays open until part 2 is done.
  - [ADR-0009](decisions/ADR-0009-local-server-token-and-project-root.md) (Accepted 2026-10-20) records the token protocol, the shell launch change (ADR-0004 carries an "Update 2026-10-20 (token)" section: a second stdout line to ignore and `INTEGRATE_UI_TOKEN`; its Status stays Proposed) and the project-rooted path rule.
- [ ] Adapter, project folder + `integrate_project.json`, lineage and staleness (AGENT.md rule 8; PLAN section 4.3). No ADR dependency
  - [x] Slice 1 (local, not pushed): manifest (`project/manifest.py`), `ProjectService`, the open, summary, list-files and close routes (`api/project.py`), contract regenerated; plan `docs/superpowers/plans/2026-10-20-project-open.md`. Backend only: no web UI yet.
  - [ ] Later: lineage, staleness, run history, writing file roles into the manifest. The web Project/Files view is **slice 1 done** (local, not pushed): open a folder (typed path or `serve ./folder`), automatic scan listing HDF5 files grouped by type, close; still missing: the final layout (needs the ux-architect design contract), file roles, drag and drop, upload, routing, remembering the last project.
- [ ] Jobs: spawned workers, progress, cancel, cost estimate (AGENT.md rule 9; PLAN section 4.4). No ADR dependency. Requirement from ADR-0009: job workers get a scrubbed environment without `INTEGRATE_UI_TOKEN` (`serve` already deletes it from its own `os.environ`; a worker must not inherit it by any other route), and progress streams over `fetch`, not WebSocket or `EventSource`.
- [x] **Gate cleared 2026-10-21 (local, not pushed; owner decision 2026-10-20): CSP and self-hosted API-docs assets.** Every response carries a strict `Content-Security-Policy` and companion security headers (commit `90e5c5f`); `/api/docs` is self-hosted from the `swagger-ui-bundle` package at `/docs-assets/`, ReDoc is removed, the token-exempt set is two GET paths (see the "Update 2026-10-21" section of ADR-0009). Plan: `docs/superpowers/plans/2026-10-21-csp-and-docs.md`.
- [x] h5 inspector, **slice 1 done** (local, not pushed): `GET /api/project/h5?path=...` returns file type, root attributes, datasets (shape, dtype, attributes) and PRIOR model parameters, metadata only, through `hdf5_info` and `get_prior_model_info` plus a small `h5py` walk; upstream requests drafted in `docs/parity/upstream-requests.md`. Plan: `docs/superpowers/plans/2026-10-21-h5-inspector.md`. The web inspector panel is **slice 1 done** (local, not pushed): type, size, attributes, datasets, PRIOR models. The web **Explore** view (map and section of a posterior, linked by one selection) is **slice 1 done** (local, not pushed): statistics at a depth layer or scalars (EV, CHI2, T), line and focus by click, section, colourbar, keyboard, and the sounding panel (observed and predicted data, accepted models, median and std); discrete models (Mode, Entropy, probability of one class; class names and colours from the PRIOR) are done; region selection (lasso, box, value range, add/subtract, statistics and histogram of the region) is done; the **Decision** view is **slice 1 done** (local, not pushed): question form, probability map as a job with estimate, progress and cancel, coherent area or lasso region, volume p5/p50/p95, session comparison, JSON and Markdown export; missing: natural-language questions, hypothesis probabilities, saving results into the project (lineage), comparing several regions on one map, SAMSOE-size priors (the 4 GiB query limit); QC, the dock layout, saving views and regions, timings on a real GPU, region statistics and decision functions through the library, probability maps drawn by the library itself. Still missing: data statistics / `load_data=True`, running as a job when a file is slow, lineage; demo data from the library's `examples/` (never commit more than 1 MB). No ADR dependency (metadata only; bulk arrays would follow ADR-0007). The CSP gate stays cleared.
- [ ] Tier-1 figure service (library figures rendered by the library). No ADR dependency (images, not numeric arrays; ADR-0007 covers numeric arrays)
- [ ] **Serve the built web app and bundle it for end users** (core-dev). Owner requirement (ruling R33): end users must
  never need Node or npm; npm stays a contributor and CI tool. Done and pushed (commits from `abd35ce` on; `ci` green on `aa15780`, including the first run of the `wheel` job):
  - [x] `integrate-ui serve` serves the built web app same-origin (`<package>/web_dist`, else `src/web/dist`; API routes keep priority).
  - [x] The wheel bundles the prebuilt UI (`tools/hatch_build.py`, `INTEGRATE_UI_REQUIRE_WEB_DIST=1` makes a missing dist fail the build); the `wheel` job in `ci.yml` builds the UI and asserts the wheel contains `integrate_ui/web_dist/index.html` and an asset.
  - [x] `serve --port 0` picks a free port and prints the bound port.
  - [x] PEP 639 licence in `pyproject.toml`; the `dist/` ignore line is anchored (`/dist/`).
  - [x] README "Running the UI" updated.
  - [ ] AGENT.md section 8 still marks `serve` as `later (Phase 1)`; dropping the marker needs an ADR and the owner (AGENT.md section 9; see `docs/STATUS.md`, owner decisions).
  - [ ] Minor, from the reviews of the serve and wheel tasks: the sdist and vendored files, and `web_dist` inside the package directory vs the git ignore rules.
  - Depends on: [ADR-0004](decisions/ADR-0004-desktop-shell.md) (Proposed) for the shell's use of `--port 0`.
- [ ] **Array endpoints** per [ADR-0007](decisions/ADR-0007-array-transfer.md) (Proposed; owner picks raw or Arrow first): raw typed arrays plus an `X-Array-Meta` header, content-hash `ETag`, `Range`; `ArrayMeta` pydantic model shared with the header and reconciled with the OpenAPI schema (the spike's header and OpenAPI schema disagree on `hash`, `byteAlignment`, `offsetRows`); `cols=` slicing for soundings still to be designed; explicit `responses` entry per binary route. With a single `fetchArray` client wrapper in `src/web/src/api/` (web-dev) that owns `parseAs: "arrayBuffer"` and validates `X-Array-Meta`.
- [ ] **ModuleSpec fields** per [ADR-0006](decisions/ADR-0006-forms.md) (Accepted 2026-11-10, custom renderer): the `x-*` vocabulary; `x-rules` cross-field rules as data, with two evaluators (Python `check_rules`, JavaScript `rules.js`) that need one shared file of test vectors; one stated rule for the `source` / `x-source` format including the module-path form for functions in sub-modules (`integrate.integrate_plot.plot_profile(im)`); decide where rules live (`ModuleSpec.rules` or `params_schema["x-rules"]`, not both).
- [ ] Upstream pin and weekly parity scan wired to real issues (parity-scout). No ADR dependency
- [ ] Parity ledger rows for gallery examples and CLI entry points (the ledger covers symbols only today). No ADR dependency

### Phase 1 items for other roles

- [ ] parity-scout: the scanner misses `kwargs` read in delegate functions (`plot_profile`: 8 in the signature, 0 mined by the snapshot, about 26 by a regular-expression grep of the delegates); fix the scanner and re-snapshot. No ADR dependency (`tests/tools/test_parity_scan.py` is parity-scout's since [ADR-0008](decisions/ADR-0008-agent-md-sync-at-phase-0-exit.md)).
- [ ] parity-scout: **draft an upstream issue** (we never edit upstream) about the library's git-install defect: `git submodule update --init` fails because `scripts/ga-aem` is a gitlink with no `.gitmodules` entry and `experimental` has an ssh URL (CI works around it with `GIT_CONFIG_*`, see ADR-0002). No ADR dependency.
- [ ] parity-scout: **draft an upstream issue** for the option registry (PLAN section 9, item 1), using the ADR-0006 discoverability numbers (kwargs-only options: `prior_model_layered` 3 of 17, `integrate_rejection` 7 of 24, `plot_profile` about 26 of 34 by grep). Cites [ADR-0006](decisions/ADR-0006-forms.md) (Accepted 2026-11-10) as evidence.
- [ ] qa and core-dev, CI hardening (from the Task 8 review and the final whole-branch review). No ADR dependency:
  - `tools/check_ownership.py` should load `.github/agent-ownership.yml` from the base branch, not the PR checkout (a PR can edit its own role patterns today; ADR-0003 update, M3): `git show origin/$BASE_REF:.github/agent-ownership.yml`. Decide separately whether a non-`agent/*` branch may change protected paths (it exits 0 unchecked today).
  - **`parity-weekly.yml`: split into TWO jobs** (M2, replaces the earlier "split the step" text). Today `uv sync` builds the freshly cloned, unpinned upstream checkout (a path source, so its build code runs and can write `GITHUB_ENV`/`GITHUB_PATH`) in the same job that holds `issues: write`. Job `scan` has `contents: read` only, clones upstream, runs `uv sync` and `parity_scan.py diff`, and uploads the diff and the upstream head SHA as an artifact. Job `issues` (`needs: scan`, `issues: write`) downloads the artifact, opens or updates the issue with `gh`, and never checks out or runs upstream code.
  - **Weekly issue de-duplication** (M10): the title today embeds the upstream `sha7`, so every week with a new upstream commit opens a near-identical issue (AGENT.md section 7 says one issue per gap). De-duplicate on any open issue labelled `parity` and add a comment with the new diff instead of opening another issue.
  - [x] Runner pinned: every job of `ci.yml` and `parity-weekly.yml` runs on `ubuntu-24.04` (`ubuntu-latest` migrates to Ubuntu 26 from 2026-10-19); move all jobs together, on purpose.
  - **Supply chain** (M6): add Dependabot for `github-actions` (and `npm`/`pip` if wanted; `.github/dependabot.yml` is a qa path since ADR-0008), pin the `uv` version in CI (the `version:` input of `astral-sh/setup-uv`), and move `setup-uv` to its current major tag (the final review found `@v7` in use while a newer major existed; not re-verified here).
  - **Unpinned transitive dependencies** (R14 follow-up): `uv.lock` is not committed, so a new release of a transitive dependency of the library (for example `jax`) can break CI with no change in this repository. Add a CI-only lock or constraints file (not committed with the local path source in it, ADR-0002) and refresh it by a reviewed bump.
  - Add `timeout-minutes` to every job; set `GH_REPO` on the weekly scan step.
  - De-duplicate the pin-reading shell script (three copies: `ci.yml` twice, `parity-weekly.yml`); make the `guards` job install identical to `backend`.
  - Replace the hard-coded `"1.0.0"` in `ci.yml` (and in `tests/backend/test_adapter.py` and `test_health.py`) with a value read from the pin; today the bump list in `docs/parity/UPSTREAM.md` tells you to edit all three.
  - Add `.gitattributes` (`src/web/openapi.json` and `schema.d.ts` with `eol=lf`) before the desktop shell, because the generated-file check is byte-exact.

## Phase 2: Design v1 and shell (ux-architect, web-dev)

Outcome: tokens, shell, dock, palette, component gallery, workspace layouts.

- [ ] **First item, before any code uses `--color-accent` (R21, ux-architect):** fix the dark-mode accent token. `#4338ca` is 2.38:1 on the dark background and fails WCAG 1.4.11 (3:1); use dark accent `#818cf8` and dark accent-text `#0b1120` in `docs/design/tokens.json`, then regenerate `tokens.css`. Also consider darker light-mode `kind-*` colours if colour is ever the only carrier of meaning (light values are 1.96 to 3.61:1 today).
- [ ] Interaction spec `docs/design/interaction.md` including the selection store (`soundings`, `line`, `region`, `focus`); ADR-0005 proposes the typed-array form and needs ux-architect to confirm
- [ ] App shell, dock layout, command palette, saved layouts, component gallery with visual regression
- [ ] Status announcements for assistive technology (`role="status"`) in the shell (from the Task 4 review)
- [ ] Form renderer in `src/web` per [ADR-0006](decisions/ADR-0006-forms.md) (Accepted 2026-11-10, custom renderer), including the keyboard path that the spike did not try
- [ ] Mock-ups still missing: plot workbench, module form + run panel, visual identity (OPEN-D)

## Phase 3: Vertical slice (all)

Outcome: Project/Files + Explore (map + section + sounding linked) + one Tier-1 plot, in browser and desktop shell; perf and visual tests green.

- [ ] Project/Files view and Explore with linked map, section, sounding (viz-dev, web-dev)
- [ ] **WebGL renderer decision** per [ADR-0005](decisions/ADR-0005-rendering-stack.md) (Proposed), viz-dev:
  - the owner confirms the ownership trade-off of a custom WebGL layer in a TypeScript codebase (AGENT.md section 1 anti-goal "a UI only its author can change");
  - run the S2 harness (`spikes/s2-render/`, commands in the ADR; write to `/tmp`, not over the committed evidence) inside WebKitGTK and WKWebView;
  - the 4-CPU software result is a known miss: custom WebGL2 reaches 29.1 fps on points and 22.4 fps on cells (n = 5), below the 30 fps bar, so a CI budget for such runners must be set (point budget, decimation, or a lower bar);
  - mitigations to build in: the thin layer on luma.gl, and a deck.gl-backed renderer behind the same renderer interface for GPU machines.
- [ ] **Desktop shell** per [ADR-0004](decisions/ADR-0004-desktop-shell.md) (Proposed), desktop-dev: pywebview with the OS engine, Qt as Linux fallback; take from the spike `start_child` + `_die_with_parent`, `wait_health`, `stop_child` and the `Api` JS bridge; spawn the child from the main thread (`PR_SET_PDEATHSIG` is per spawning thread); Windows job object and macOS parent-pipe mechanisms are untested; the owner's 1-minute human check settles the status; Tauri not evaluated
  - the shell must keep draining the child's stdout after it reads the port line (uvicorn's access log goes to stdout, and a full 64 KB pipe buffer would block the server), or `serve` adds `--no-access-log`
- [ ] Accessibility and brush semantics for canvas views (viz-dev, ux-architect), not covered by [ADR-0005](decisions/ADR-0005-rendering-stack.md): AGENT.md rule 11 (colour accessibility, a keyboard path for brushing, assistive-technology access) is not addressed for canvas or WebGL views; there is a possible tension between rule 2 (use the Tier-1 library figure's colormap) and rule 11 (perceptually uniform colourblind-safe default) that needs a ux-architect ruling; the S2 spike did not exercise the real brush semantics (its cell brush tests Voronoi seed points, not polygon overlap, and its section brush tests one contiguous interval, not a non-contiguous soundings selection mapped to several intervals)
- [ ] Tier-2 vs Tier-1 golden tests (qa); performance, visual and accessibility suites have ownership paths (`tests/perf/`, `tests/a11y/`, `tests/visual/`, ADR-0008); the e2e/visual runner configuration location is not decided
- [ ] Interaction latency and first-paint budgets measured on a 10^5-sounding project, inside the real shell

## Deferred minors from Phase 0 reviews (final reviewer, then the owning role)

- [ ] Spike S2 (evidence only): the deck.gl diagnostics `?deck=nopick|noaa|noblend` and the `--browser shell` option of the harness have no recorded results (report or remove); ADR-0005 does not fully label n and frame counts for the Canvas2D variants; one `wall_s` outlier (2564.6 against about 56 for its siblings) in `results/gpu-diag-canvas2d-bitmap.json`
- [ ] Spike S4 (evidence only): ADR-0007 `ct=text/plain` fetch of 350 ms (about 3 times the others, in `results/diag.txt`) is unexplained and unmentioned; `wire_bytes_hint` is collected in `src/client.js` but never asserted against `/info`; the tsc outputs of the ergonomics experiment were not saved
- [ ] Task 4 (web-dev): `App.tsx` renders "integrate " or "library unavailable: " with nothing after when the value is null; the `mockHealth` test helper is not tied to the generated `HealthResponse` type; unverified: `gen_api.py` fails under `python -OO` (`__doc__` is None); `src/web/package.json` has no `engines` field
- [ ] Tasks 1 to 7 code-level minors (core-dev unless noted): `pyproject.toml` licence uses the deprecated table form (PEP 639: `license = "MIT"` plus `license-files`) and `.gitignore` `dist/` is unanchored (both moved into the wheel-bundling item of Phase 1); `uv.lock` is a dead entry in the ownership file because the lock is ignored; `adapter/library.py` demotes an importable library to unavailable on narrow failures such as `PackageNotFoundError` (one broad `except Exception`); unverified: `check_boundaries.py` gaps (dynamic-import bypasses, colour/font regex gaps, mistyped root exits 0, `SyntaxError` exits 1 like a violation); unverified: `gen_design.py` does not validate token values and keys; `parity_scan.py` writes its snapshot with a plain `write_bytes`, not atomically; `tests/tools/test_agents.py` imports `agent_md_roles` from a sibling test module and its `sections()` helper is dict-based (duplicates and preambles pass); `.claude/agents/reviewer.md` tells a no-write agent to work in its own branch and worktree

## 3D posterior view (ADR-0011, ADR-0012)

- [x] Web 3D tab: Voronoi prisms from `ig.post_to_voronoi_columns`, threshold/opacity, X/Y/Z slices, focus link, `.vtu` (branch `feat/voronoi3d`, 2026-11-02)
- [ ] Golden test vs pyvista, real-GPU timing, `line` per column, upstream commit + pin bump, parity rows
- [ ] Native pyvistaqt viewer `integrate-ui view3d` (ADR-0012, after ADR-0011 is accepted)

## Phase 4: Pipeline modules (all)

Owner order (2026-11-10): generic prior first, then the rejection sampler, EM forward, geoprior1d, boreholes, Pipeline home.

- [ ] `data`, `prior` (+ geoprior1d), `forward`, `inversion` modules from their `ModuleSpec`s
- [ ] Job tray, lineage actions, staleness badges, "Copy as Python" per action

## Phase 5: Plot workbench (web-dev, core-dev)

- [ ] Full Tier-1 plot catalog, live parameter tweak, figure board, exports

## Phase 6: QC and Results (viz-dev, web-dev)

- [ ] Evidence, T and N_unique dashboards, outlier workflows, hypothesis comparison

## Phase 7: Decision cockpit (all)

- [ ] Question -> probability -> region -> volume -> compare -> report (PLAN section 6; v1 scope steps 1 to 6 unless OPEN-C changes)

## Phase 8: Release (orchestrator, desktop-dev, docs-writer)

- [ ] PyPI wheel with the prebuilt web app inside (the CI check from Phase 1), CLI, MCP server
- [ ] Desktop installers (pywebview packaging per ADR-0004; GA-AEM GPL excluded unless the owner decides otherwise, OPEN-E)
- [ ] User docs, weekly parity live, upstream clean-up (delete the library's `frontend/`, point here)
- [ ] Repo move to `AUProbGeo` if the owner still wants it (URLs in README, PLAN, STATUS, `origin`)
