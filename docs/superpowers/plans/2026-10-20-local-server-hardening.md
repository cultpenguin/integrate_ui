# Local-server hardening, part 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `integrate-ui serve` safe to leave running next to a browser: only loopback host names are served, no CORS, mutating API calls must be JSON, the API docs live under `/api`, the library's absolute path is no longer exposed, and a non-loopback `--host` prints a warning.

**Architecture:** A small `api/security.py` holds the host allow-list handling and a pure-ASGI middleware that rejects non-JSON mutating requests under `/api`. `create_app` wires them and moves FastAPI's docs URLs. `cli.py` adds `--allowed-host` and the non-loopback warning. The `path` field leaves the health response (a contract change: regenerate `src/web/openapi.json` and `src/web/src/api/generated/schema.d.ts`).

**Tech Stack:** FastAPI/Starlette (`TrustedHostMiddleware`, Starlette 1.8), pytest + `TestClient`, `tools/gen_api.py`, openapi-typescript.

**Spec:** `docs/ROADMAP.md` Phase 1 item "First, before the first file or job route: local-server threat model" (the sub-bullets that need no design decision); AGENT.md rules 3, 4, 12; ADR-0004 (the `serve --port 0` line format stays exactly as is). Executed on `main` with local commits (ruling R37); nothing is pushed.

**Out of scope (needs an ADR and the owner first; stays open on the ROADMAP):** the per-launch token and its delivery to the web UI and the desktop shell; file access rooted at the open project folder (no project folder exists yet). Ruling R41: part 1 builds everything that needs no protocol decision; the token and project-rooted access are designed before the first file or job route.

## Global Constraints

- Only `src/backend/integrate_ui/adapter/` imports `integrate` (AGENT.md rule 3); `import integrate_ui.cli` stays lazy about the library.
- The line `integrate-ui serving on http://HOST:PORT` (stdout, one line, flushed) is unchanged: the desktop shell depends on it (ADR-0004). Warnings go to stderr.
- The Vite dev proxy (`src/web/vite.config.ts`, forwards `Host: localhost:5173`) and the served UI on `127.0.0.1:8000` and `[::1]:8000` must keep working; so must `serve --port 0`.
- The only OpenAPI contract change is the removal of `path` from the health response; `src/web/openapi.json` and `src/web/src/api/generated/schema.d.ts` are regenerated and committed (`uv run python tools/gen_api.py` then `npm --prefix src/web run gen:api`); `uv run python tools/gen_api.py --check` must pass. Never hand-edit generated files.
- No data over 1 MB committed. Do not edit AGENT.md, `docs/design/tokens.json`, ADR-0004..0008.
- CI-equivalent gate must pass: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test`.
- Commit messages end with the trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Do not push.

## Review Focus

1. Host header variants: `127.0.0.1:8000`, `localhost:5173`, `[::1]:8000`, `LOCALHOST:8000` are accepted; `evil.example`, `127.0.0.1.evil.example`, `localhost.` (trailing dot), `localhost.evil.example`, an empty or missing Host, and a spoofed `X-Forwarded-Host: localhost` with a bad `Host` are rejected with 400, for `/`, `/api/health`, `/assets/...` and the SPA fallback alike.
2. CORS: a request with `Origin: http://evil.example` and a preflight `OPTIONS` with `Access-Control-Request-Method` get no `access-control-allow-*` headers; the app has no CORS middleware.
3. JSON-only: `POST`, `PUT`, `PATCH`, `DELETE` under `/api` with `text/plain`, `application/x-www-form-urlencoded`, `multipart/form-data`, a missing Content-Type, or `application/jsonx` get 415 with a JSON body; `application/json`, `Application/JSON; charset=utf-8` pass; `GET`, `HEAD`, `OPTIONS` are unaffected; a UI path still answers `POST` with 405.
4. API docs: `/api/docs`, `/api/redoc`, `/api/openapi.json` work; `/docs`, `/redoc`, `/openapi.json` no longer return Swagger, ReDoc or the schema (they are SPA paths now).
5. CLI: `--host 0.0.0.0` prints exactly one warning line on stderr and the unchanged stdout line; `--host 127.0.0.1` and `localhost` and `::1` print no warning; `--allowed-host` is repeatable and rejects values containing a scheme, port, path or whitespace with a usage error (exit 2).

---

### Task 1: Host allow-list, no CORS, docs under `/api`, non-loopback warning

**Files:**
- Create: `src/backend/integrate_ui/api/security.py`
- Modify: `src/backend/integrate_ui/api/app.py` (`create_app`), `src/backend/integrate_ui/cli.py`
- Test: `tests/backend/test_security.py`, `tests/backend/test_cli.py` (extend), `tests/backend/test_web_ui.py` (adjust only where `/docs` or `/openapi.json` are used)

**Interfaces:**
- Produces: `LOOPBACK_HOSTS: tuple[str, ...]` = `("127.0.0.1", "localhost", "[::1]")` (verify what form Starlette 1.8 matches for IPv6 and use that form; the tests pin the behaviour), `is_loopback(host: str) -> bool` (true for `127.0.0.0/8` literals, `localhost`, `::1`; false for `0.0.0.0`, `::`, names, empty), `allowed_hosts(extra: Sequence[str] = ()) -> list[str]`.
- Produces: `create_app(web_dist: Path | None = None, allowed_hosts: Sequence[str] | None = None) -> FastAPI` — `None` means loopback only; FastAPI constructed with `docs_url="/api/docs"`, `redoc_url="/api/redoc"`, `openapi_url="/api/openapi.json"`; `TrustedHostMiddleware` installed; no CORS middleware.
- Produces: `integrate-ui serve [--host H] [--port P] [--allowed-host NAME ...]` — when `H` is not loopback print once to stderr `warning: serving on H exposes the UI and the API to the network without authentication; use --allowed-host to name the host names you expect`; `--allowed-host` values are added to the allow-list (validated: bare host names or IPs only).

- [ ] **Step 1: Write the failing tests** in `tests/backend/test_security.py` for every Review Focus item 1, 2 and 4 (host variants against `/`, `/api/health`, `/assets/x.js`, `/explore/map`; CORS preflight; docs paths) using `TestClient(app, base_url="http://localhost")` and explicit `headers={"host": ...}`; `test_is_loopback` table; in `tests/backend/test_cli.py` the Review Focus item 5 cases (stderr warning once, stdout line unchanged, no warning for loopback, `--allowed-host` validation, host list reaches the app).
- [ ] **Step 2: Run to verify they fail:** `uv run pytest tests/backend/test_security.py tests/backend/test_cli.py tests/backend/test_web_ui.py -q` → FAIL.
- [ ] **Step 3: Implement** `security.py`, wire `create_app` and `cli.py`; keep the already-written Task-1 behaviours of the serve code (bind-once socket, `--port` validation, one-line errors) intact. Existing tests that used `/docs` or `/openapi.json` are updated to the new paths.
- [ ] **Step 4: Run the tests and the gate** → PASS; also verify by hand that `uv run integrate-ui serve --port 0` still prints the one stdout line and `curl -H 'Host: evil.example' <url>/api/health` returns 400 while `curl <url>/api/health` returns 200 (stop only your own process).
- [ ] **Step 5: Commit** `feat(backend): allow only loopback hosts, move API docs under /api, warn on non-loopback --host`.

### Task 2: JSON-only mutating requests, drop the library path from health

**Files:**
- Modify: `src/backend/integrate_ui/api/security.py`, `src/backend/integrate_ui/api/app.py`, `src/backend/integrate_ui/api/schemas.py`, `src/web/src/App.test.tsx` (mock only), `docs/ROADMAP.md`, `docs/STATUS.md`
- Regenerate: `src/web/openapi.json`, `src/web/src/api/generated/schema.d.ts`
- Test: `tests/backend/test_security.py` (extend), `tests/backend/test_health.py` (adjust)

**Interfaces:**
- Consumes: `create_app` from Task 1.
- Produces: `JsonOnlyMutations` — a pure-ASGI middleware class (no `BaseHTTPMiddleware`) that answers `415 {"detail": "mutating requests must use Content-Type: application/json"}` for `POST`, `PUT`, `PATCH`, `DELETE` on paths starting with `/api/` unless the media type (case-insensitive, parameters ignored, exact match `application/json`) is JSON; installed by `create_app`; applies even to requests without a body (a cross-site no-content-type POST is a "simple request"). UI paths are not affected (they keep answering 405).
- Produces: the health response without `path` (`LibraryInfoModel` loses `path`; `adapter/library.py`'s dataclass keeps it for the adapter's own tests).

- [ ] **Step 1: Write the failing tests:** Review Focus item 3 against a test-only router with `POST`/`PUT`/`PATCH`/`DELETE` routes added to the app inside the test (not to the product app); health JSON has no `path` key; the real OpenAPI schema's `LibraryInfoModel` has no `path` property; `uv run python tools/gen_api.py --check` fails before regeneration (state the output) and passes after.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement** the middleware (registered so the host check runs first), remove `path` from the API model and the response construction (do not use `**asdict(...)` blindly), regenerate the two contract files with the project commands, fix the `App.test.tsx` mock, run `npm --prefix src/web run typecheck`.
- [ ] **Step 4: Docs.** `docs/ROADMAP.md`: tick the sub-bullets done (TrustedHost, no CORS, JSON-only, health `path`, non-loopback warning, `/api/docs`); leave the token and project-rooted file access open with the note "needs an ADR (token protocol, shell launch: ADR-0004) before the first file or job route"; keep the parent item open. `docs/STATUS.md`: one line on what is now enforced and that part 2 (token, project-rooted access) is the next security step; local commits are not pushed. Do NOT edit AGENT.md.
- [ ] **Step 5: Run the full gate and commit** `feat(backend): require JSON for mutating API calls; drop the library path from health`.
