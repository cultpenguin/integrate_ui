# Serve the built UI, no npm for users — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `integrate-ui serve` serves the built web app same-origin, the release wheel bundles it, and `serve --port 0` prints the port it bound, so an end user needs one command and no Node or npm.

**Architecture:** A small module `api/web_ui.py` mounts the built `dist` on the FastAPI app after the `/api` router (API keeps priority; unknown non-API GET paths fall back to `index.html`). `dist` is found in the installed package (`integrate_ui/web_dist/`) or, in a source checkout, at `src/web/dist`. Hatch copies `src/web/dist` into the wheel when it exists. CI builds the UI, builds the wheel and asserts `index.html` is inside.

**Tech Stack:** FastAPI/Starlette (`StaticFiles`, `FileResponse`), uvicorn, hatchling (wheel `force-include`), pytest + `TestClient`, GitHub Actions.

**Spec:** `docs/ROADMAP.md` Phase 1 item "Serve the built UI" (lines 53-60); ruling R33 in `docs/decisions/` context: end users never need Node or npm; ADR-0004 (the shell's use of `--port 0`, Proposed); `docs/superpowers/plans/2026-10-18-phase0-bootstrap.md` for conventions. Executed on `main` with local commits, as in Phase 0 (ruling R37); nothing is pushed without the owner.

## Global Constraints

- Only `src/backend/integrate_ui/adapter/` imports `integrate` (AGENT.md rule 3). The new module must not import it, and `import integrate_ui.cli` must stay lazy about the library (existing laziness tests must pass).
- API routes keep priority; `/api/*` unknown paths return a JSON 404, never `index.html`.
- `uv sync` must keep working with no Node, no `src/web/dist` and no network beyond today's needs. A missing `dist` must not break install, import, tests or the API.
- No data or build output over 1 MB committed (AGENT.md rule 12); `dist/` stays git-ignored.
- OpenAPI contract unchanged: static routes use `include_in_schema=False`; `uv run python tools/gen_api.py --check` must still pass.
- CI-equivalent gate must pass: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test`.
- Commit messages end with the trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Do not push.
- Do not edit `AGENT.md` (changing it needs an ADR, AGENT.md section 9), `docs/design/tokens.json`, or ADR-0004..0007.

## Review Focus

1. Path traversal: `GET /..%2f..%2fsecret.txt`, `/%2e%2e/secret.txt` and a symlink inside `dist` must never return a file outside `dist` (test with a secret file beside `dist`).
2. Unknown `/api/nope` returns JSON 404 (not the HTML shell); `POST` or `PUT` to a UI path returns 405, not `index.html`.
3. `dist` missing or empty: `/` returns a clear 503 message naming `npm --prefix src/web run build`; `/api/health` still returns 200; the process does not crash.
4. Fixed port already in use: `serve --port <busy>` exits non-zero with a readable one-line error (no traceback); `--port 0` prints exactly one `http://HOST:PORT` line that is the real bound port.
5. Caching: `index.html` is never cached (`Cache-Control: no-cache`), hashed files under `/assets/` are `public, max-age=31536000, immutable`, so a new release is picked up.

---

### Task 1: Serve the built UI and `serve --port 0`

**Files:**
- Create: `src/backend/integrate_ui/api/web_ui.py`
- Modify: `src/backend/integrate_ui/api/app.py` (`create_app`), `src/backend/integrate_ui/cli.py`
- Test: `tests/backend/test_web_ui.py`, `tests/backend/test_cli.py` (extend if it exists, else create)

**Interfaces:**
- Produces: `find_web_dist() -> Path | None` (first existing directory containing `index.html` among: `<package dir>/web_dist`, then `<repo root>/src/web/dist` located relative to the package file; `None` if neither);
  `mount_web_ui(app: FastAPI, web_dist: Path | None) -> None` (a `None` or index-less directory means "UI not built" mode: `GET /` and other non-API GETs return 503 plain text naming `npm --prefix src/web run build`);
  `create_app(web_dist: Path | None = None) -> FastAPI` — `None` means call `find_web_dist()`; a given path is used as is (tests pass a tmp dir, or a missing dir for the not-built case).
- Produces: `integrate-ui serve [--host H] [--port P]`; `--port 0` binds a socket itself, hands it to uvicorn (no pick-then-bind race) and prints one line `integrate-ui serving on http://H:PORT` (flushed) before serving; for a fixed port the same line is printed. A port already in use exits with code 1 and one stderr line `error: cannot bind H:P: <reason>`.

- [ ] **Step 1: Write the failing tests** in `tests/backend/test_web_ui.py` (fixture builds a tmp `dist` with `index.html` containing the marker `UI-SHELL`, `assets/app.abc123.js`, and a `secret.txt` one level above `dist`): `test_root_serves_index_no_cache` (200, contains `UI-SHELL`, `Cache-Control: no-cache`), `test_hashed_asset_is_immutable` (200, `public, max-age=31536000, immutable`), `test_spa_fallback_serves_index_for_unknown_ui_path` (`/explore/map` → 200 with `UI-SHELL`), `test_api_unknown_is_json_404` (`/api/nope` → 404, `application/json`, no `UI-SHELL`), `test_api_health_still_served` (200 JSON), `test_post_to_ui_path_is_405`, `test_path_traversal_never_leaves_dist` (the encoded traversal URLs above never return the secret's content), `test_missing_dist_gives_503_message_and_api_works` (`web_dist=tmp/"missing"`: `/` → 503 and text contains `npm --prefix src/web run build`; `/api/health` → 200), `test_openapi_has_no_ui_routes` (`/openapi.json` paths all start with `/api`).
  In `tests/backend/test_cli.py`: `test_port_zero_prints_real_port_and_serves` (spawn `[sys.executable, "-c", "from integrate_ui.cli import main; raise SystemExit(main())", "serve", "--port", "0"]`, read the first stdout line with a 20 s timeout, regex `http://127\.0\.0\.1:(\d+)`, `GET /api/health` on that port → 200, then terminate and wait), `test_busy_fixed_port_exits_1_with_one_line_error` (occupy a port with a socket, run `serve --port <it>`, expect return code 1 and a single `error: cannot bind` stderr line, no `Traceback`).
- [ ] **Step 2: Run to verify they fail:** `uv run pytest tests/backend/test_web_ui.py tests/backend/test_cli.py -q` → FAIL (module/arguments missing).
- [ ] **Step 3: Implement** `web_ui.py` (static files via Starlette `StaticFiles(directory=dist/"assets")` mounted at `/assets` with the immutable header; one catch-all `GET`/`HEAD` route registered after the API router that serves `dist/<path>` only if `Path.resolve()` stays inside `dist.resolve()` and is a file, else `index.html`, never for paths starting with `api/`; `include_in_schema=False` on every route) and wire it into `create_app` after `app.include_router(router)`. In `cli.py` bind the socket (`socket.socket`, `SO_REUSEADDR`), pass it to uvicorn via `uvicorn.Config(app, fd=sock.fileno())`/`Server.run(sockets=[sock])`, print the line, map `OSError` on bind to the exit-1 message. Keep `import integrate_ui.cli` free of heavy imports.
- [ ] **Step 4: Run the tests to verify they pass:** same command → PASS; also `uv run pytest -W error -q` (whole suite, including the laziness tests) and `uv run python tools/gen_api.py --check`.
- [ ] **Step 5: Commit** `feat(backend): serve the built web app and serve --port 0`.

### Task 2: Bundle the UI in the wheel, PEP 639 licence, anchored `.gitignore`

**Files:**
- Modify: `pyproject.toml`, `.gitignore`
- Test: `tests/backend/test_wheel_bundle.py`

**Interfaces:**
- Consumes: `find_web_dist()` (Task 1) looks in `<package dir>/web_dist`.
- Produces: a wheel containing `integrate_ui/web_dist/index.html` (and `assets/`) whenever `src/web/dist/index.html` exists at build time; a wheel and an editable install that still build and install when it does not (no error, no `web_dist`).

- [ ] **Step 1: Write the failing test** `test_wheel_contains_built_ui` (builds with `uv build --wheel -o <tmp>`; skips with a clear reason when `src/web/dist/index.html` is absent; asserts `integrate_ui/web_dist/index.html` is in the zip and that no file in the wheel is larger than 5 MB) and `test_wheel_builds_without_dist` (copies the repo tree files needed for a build, or temporarily points the hook at an empty dir, to prove the build succeeds with no `dist`; the implementer chooses a method that does not touch the real `src/web/dist` and does not leave files behind).
- [ ] **Step 2: Run to verify** `test_wheel_contains_built_ui` fails: `npm --prefix src/web run build && uv run pytest tests/backend/test_wheel_bundle.py -q`.
- [ ] **Step 3: Implement.** In `pyproject.toml` add the conditional inclusion of `src/web/dist` as `integrate_ui/web_dist` (hatch `force-include` if it tolerates a missing source in wheel and editable builds; otherwise a tiny hatch build hook that adds it only when the directory exists, placed in a file the implementer names and documents). Switch the licence to PEP 639 (`license = "MIT"`, `license-files = ["LICENSE"]`; raise the `hatchling` floor in `[build-system]` to the first version that supports it, verified). Anchor `.gitignore`'s `dist/` to `/dist/` and keep `src/web/dist/`. Verify with `git check-ignore -v src/web/dist integrate_ui/web_dist` that the intended paths are ignored or not as described, and that `uv sync` still succeeds on a tree without `src/web/dist` (run it in a clean copy or after temporarily moving `dist`, then restore).
- [ ] **Step 4: Run to verify** both tests pass and the whole gate still passes (`uv sync` must not require Node).
- [ ] **Step 5: Commit** `build: bundle the built UI in the wheel; PEP 639 licence; anchor dist ignore`.

### Task 3: CI wheel check, docs, runner pin

**Files:**
- Modify: `.github/workflows/ci.yml`, `README.md`, `docs/ROADMAP.md`, `docs/STATUS.md`
- Test: existing `tests/tools` workflow tests (extend where they pin workflow structure)

**Interfaces:**
- Consumes: Task 2's wheel layout `integrate_ui/web_dist/index.html`.

- [ ] **Step 1: Write/extend the failing test** in the existing workflow test file: a `wheel` job exists, it builds the UI (`npm --prefix src/web ci` and `run build`) before `uv build --wheel`, it asserts `integrate_ui/web_dist/index.html` is in the wheel, and no `run:` block interpolates `${{ github.head_ref` / `github.base_ref` / `github.event.` (the existing R29 test must still pass).
- [ ] **Step 2: Run to verify it fails:** `uv run pytest tests/tools -q`.
- [ ] **Step 3: Implement** the `wheel` job in `ci.yml` (reuse the pin-reading and install steps pattern of the backend job; top-level `permissions: contents: read` unchanged; pin the runner of the new job and all jobs to `ubuntu-24.04` because `ubuntu-latest` migrates to Ubuntu 26 from 2026-10-19, and say so in a comment). Update `README.md` "Running the UI": from a source checkout run `npm --prefix src/web run build` once (contributors), then `uv run integrate-ui serve` serves everything on http://127.0.0.1:8000, `--port 0` prints a free port; the two-terminal dev workflow stays for UI development; released wheels will include the UI (no Node). Update `docs/ROADMAP.md` (tick the sub-items done, add the runner-pin line to CI hardening) and `docs/STATUS.md`. Do NOT edit `AGENT.md`; add to `docs/STATUS.md` "Owner decisions pending" the item "AGENT.md section 8: drop the `later (Phase 1)` marker on the `serve` line (needs an ADR)".
- [ ] **Step 4: Run to verify** `uv run pytest tests/tools -q` and the full gate pass; run `actionlint` on the workflow if available (else say not run).
- [ ] **Step 5: Commit** `ci: build the UI and assert the wheel contains it; docs for serving the built UI`.
