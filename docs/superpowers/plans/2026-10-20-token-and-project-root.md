# Local-server hardening, part 2: per-launch token and project-rooted paths — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop any local process or page from using the API without the launch token, and make sure no file path from a client can leave the open project folder, before the first file or job route exists.

**Architecture:** One random token per `serve` launch, required as `Authorization: Bearer <token>` on every `/api` call (a pure-ASGI middleware inside the host check). The web UI receives it in the URL fragment printed by `serve`, keeps it for the tab, and sends it with every call; the desktop shell generates its own and passes it in the environment. A small `project/paths.py` resolves client-supplied relative paths strictly inside a project root. The library's error text is sanitised so it cannot carry an absolute path.

**Tech Stack:** FastAPI/Starlette pure-ASGI middleware, `secrets`, `hmac.compare_digest`, openapi-fetch middleware, Vite proxy, vitest, pytest.

**Spec:** `docs/ROADMAP.md` Phase 1 item "local-server threat model" (the unticked token and project-rooted bullets); ADR-0004 (Proposed; the stdout line 1 contract is unchanged); ADR-0008. Ruling R45 (the owner said "carry on" with no further input): the controller chooses the defaults below, records them in ADR-0009 (Status Proposed, the owner may amend) and builds on them; cost if wrong: rework of one middleware and one client wrapper.

## Decisions (these go into ADR-0009; every task relies on them)

- **Token:** `secrets.token_urlsafe(32)`, in memory only, never written by our code to disk or to any log. `INTEGRATE_UI_TOKEN` in the environment fixes it for dev and for the desktop shell (charset `[A-Za-z0-9._~-]`, 16-128 characters, else exit 2 with a one-line error that never contains the value); otherwise `serve` generates one. After reading it, `serve` deletes `INTEGRATE_UI_TOKEN` from `os.environ`, and job workers get a scrubbed environment without it (R48 a, d).
- **Enforcement:** every request under `/api` (all methods, including `OPTIONS`) needs `Authorization: Bearer <token>`, compared with `hmac.compare_digest`; failure is `401` JSON `{"detail": "missing or invalid token"}` with `WWW-Authenticate: Bearer`. Exempt, exactly these three `GET` paths: `/api/docs`, `/api/redoc`, `/api/openapi.json` (the schema is public). A `websocket` scope under `/api` is always rejected (close before accept, HTTP 403); only `lifespan` passes; progress streaming uses `fetch` streaming (R48 b). The token is never accepted from a query string or a cookie. UI files (`/`, `/assets/...`, SPA paths) stay public.
- **Order (outermost first):** host check (400), token (401), JSON-only (415).
- **Delivery to the web UI:** `serve` prints stdout line 1 unchanged (`integrate-ui serving on http://HOST:PORT`) and, ONLY when `serve` generated the token (not when `INTEGRATE_UI_TOKEN` supplied it), a second stdout line `integrate-ui open: http://HOST:PORT/#token=<token>` (HOST as shown to the user; wildcard binds show `127.0.0.1`, `[::1]` for `::`) (R48 c). The fragment never reaches the server, logs or referrers. The UI reads `location.hash`, keeps the token in `sessionStorage`, removes the fragment with `history.replaceState`, and sends the header on every API call; a 401 clears the stored token and shows "Open the link printed by `integrate-ui serve`" (R48 f).
- **Desktop shell:** generates its own token, passes it as `INTEGRATE_UI_TOKEN` in the child environment, opens the window at `http://127.0.0.1:PORT/#token=...`. (Same-user processes can read `/proc/<pid>/environ`; a same-user attacker can already read process memory: out of scope.)
- **Dev workflow:** `INTEGRATE_UI_TOKEN=<value> uv run integrate-ui serve` and `INTEGRATE_UI_TOKEN=<value> npm --prefix src/web run dev`; the Vite proxy adds the header from the same variable, so the dev page needs no fragment.
- **Project-rooted paths:** the server has at most one open project root (a directory chosen by the user; the first project route defines how (ADR-0009); the only place an absolute path is accepted). Everything else takes project-relative paths: `resolve_inside(root, relative)` returns the resolved root for `""` and `"."` (R47) and rejects absolute (POSIX, Windows drive, UNC) paths, `~`, NUL, backslashes that would escape on Windows, `..` segments, and any path whose resolved real path (symlinks followed) is not inside the resolved root.
- **Non-loopback bind:** the token travels in cleartext, so it stays unsupported; the stderr warning no longer says "without authentication" but that the token is sent unencrypted (Task 2 rewords it) (R48 e).
- **No auth bypass flag.** There is no `--no-token`.

- **Forward-looking requirement (not built or tested here):** job workers, when they exist, get a scrubbed environment without `INTEGRATE_UI_TOKEN`; recorded for the jobs work on the ROADMAP.

## Global Constraints

- Only `src/backend/integrate_ui/adapter/` imports `integrate` (AGENT.md rule 3); `import integrate_ui.cli` stays lazy about the library.
- Stdout line 1 `integrate-ui serving on http://HOST:PORT` is byte-for-byte unchanged (ADR-0004); the new `open:` line is line 2 and is printed only when `serve` generated the token; warnings stay on stderr; the token is never written to stderr, logs, files or error messages.
- Existing hardening stays (host allow-list, no CORS, JSON-only mutating calls, `/api/docs`), the order above holds, and the Vite dev proxy keeps working (`Host: localhost:5173`).
- Contract changes are regenerated with `uv run python tools/gen_api.py` then `npm --prefix src/web run gen:api` (never hand-edited); `uv run python tools/gen_api.py --check` passes. The only contract change allowed is documenting the bearer security scheme and the `401` responses.
- Do not edit AGENT.md, `docs/design/tokens.json`, ADR-0001..0008 (ADR-0009 is new; ADR-0004 gets a pointer line only inside ADR-0009's text, not an edit of ADR-0004).
- CI-equivalent gate: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test`.
- Commit messages end with the trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit locally; do not push (the owner pushes).

## Review Focus

1. Token compare is constant-time and the header parse is strict: `Bearer <token>` only (case-insensitive scheme), exactly one `Authorization` header, no extra whitespace tricks, empty token, `Basic`, `Bearer` without a value, a token in a query string or cookie, a token that is a prefix of the real one, a different-length token: all 401; the 401 body never echoes the supplied value.
2. Order: bad Host + no token → 400; good Host + no token + bad content type → 401 (not 415); token + bad content type → 415.
3. Exempt paths are exactly the three `GET`s; `POST /api/openapi.json`, `/api/docs/` variants, `/api/docs/oauth2-redirect`, `/api/openapi.jsonx`, `/api/DOCS` are NOT exempt and get 401 (or 405/404 after auth).
4. `OPTIONS /api/health` without a token gets 401 and no `access-control-*` headers; UI paths stay public; a `websocket` scope under `/api` is rejected (403 close, with and without a token), a websocket scope outside `/api` is not touched by the token middleware, `lifespan` passes.
5. The token never appears in: stderr, any exception text, any response body or header, `/api/openapi.json`, test failure output (assertion messages), or the git history (no committed secret); `INTEGRATE_UI_TOKEN` outside the rule (fewer than 16 or more than 128 characters, or a character outside `[A-Za-z0-9._~-]` such as `#`, `&`, `%`, `+`, space, non-ASCII) exits 2 with a one-line error that does not print the value; a supplied token is not printed on stdout (no `open:` line) and is removed from `os.environ` after being read; `INTEGRATE_UI_TOKEN` is absent from the environment handed to job workers.
6. Project paths: `..`, `a/../../b`, absolute POSIX, `C:\x`, `\\host\share`, `~/x`, NUL, the empty string and `.` (both return the resolved root, R47: test exactly that), trailing slashes, a symlink to a file outside, a symlink to a directory outside, a symlink loop, a path component that is a file used as a directory, a very long path, and the case where the project root itself is a symlink are all handled safely (`""` and `"."` return the resolved root; the rest raise a specific `PathOutsideProject`/`InvalidProjectPath` error, never return a path outside the real root).
7. `/api/health` `error` text contains no absolute path (POSIX or Windows) for any exception message; the full detail goes to stderr via `logging` without the token.

---

### Task 1: ADR-0009 (docs)

**Files:**
- Create: `docs/decisions/ADR-0009-local-server-token-and-project-root.md`
- Modify: `docs/ROADMAP.md` (link the ADR from the token and project-rooted bullets; keep them unticked until Tasks 2-4 land), `docs/STATUS.md` (one line: ADR-0009 Proposed, defaults chosen by the controller under ruling R45; decision for the owner: amend or accept)

**Interfaces:**
- Produces: the written decision record every later task cites. Use `docs/decisions/TEMPLATE.md` and the house style of ADR-0004/-0008 (Context, Decision, Consequences, Status). Contents: the "Decisions" list above verbatim in substance, the alternatives considered and rejected with a line each (cookie token, query-string token, `--no-token`, per-request signed URLs, OS-level sockets/named pipes for the desktop shell, a database of sessions), the threat model in five lines (DNS rebinding, cross-site requests, malicious local web app on another loopback port, other local user or process, same-user attacker: which are stopped by which control and which are out of scope), the consequences for ADR-0004 (second stdout line, `INTEGRATE_UI_TOKEN` env for the shell), the dev workflow, the web client behaviour, and the follow-ups (project open route, session expiry, token rotation: not now). Status: Proposed, "defaults chosen under R45; the owner may amend".

- [ ] **Step 1:** write the ADR and the two doc edits. **Step 2:** `uv run ruff check . && uv run pytest tests/tools -q -W error` (docs tests, link/ownership tests). **Step 3:** commit `docs(adr): ADR-0009 per-launch token and project-rooted paths (Proposed)`.

### Task 2: Backend token authentication

**Files:**
- Create: `src/backend/integrate_ui/api/auth.py`
- Modify: `src/backend/integrate_ui/api/app.py` (`create_app(..., *, token: str | None = None)`), `src/backend/integrate_ui/cli.py`, existing tests that call the API (use a fixture), `src/web/openapi.json` and `src/web/src/api/generated/schema.d.ts` (regenerated), `docs/ROADMAP.md` (tick the token sub-bullet), `docs/STATUS.md`, `README.md` (token link, dev recipe)
- Test: `tests/backend/test_auth.py`, `tests/backend/test_cli.py` (extend), `tests/backend/conftest.py` (shared token fixture)

**Interfaces:**
- Produces: `generate_token() -> str`; `validate_token(value: str) -> str` (16-128 characters, only `[A-Za-z0-9._~-]`, raises `ValueError` with a message that never contains the value); `TokenAuthMiddleware(app, token: str)` pure ASGI (spec above); `create_app(..., *, token=None)` — `None` generates a random token, stored as `app.state.token`; auth is never disabled; bearer security scheme documented in OpenAPI via a router-level `Security` dependency or equivalent that does not read the header itself.
- Produces: `serve` reads `INTEGRATE_UI_TOKEN` and deletes it from `os.environ`, prints line 1 unchanged and, only when it generated the token, line 2 `integrate-ui open: http://HOST:PORT/#token=<token>` (flushed); the non-loopback stderr warning is reworded (cleartext token, no longer "without authentication"); `TokenAuthMiddleware` rejects `websocket` scopes under `/api` (close before accept) and passes `lifespan`.

- [ ] **Step 1: failing tests** for Review Focus 1-5 (parametrized tables through `TestClient(base_url="http://localhost")` and raw ASGI helpers where TestClient cannot express the case), CLI tests (line 2 format when generated, no line 2 and no token anywhere in stdout/stderr when supplied, env var accepted/rejected/not echoed, charset and length table including `#`, `&`, `%`, `+`, space, non-ASCII, 15, 16, 128 and 129 characters, `INTEGRATE_UI_TOKEN` removed from `os.environ` after reading, token absent from stderr, stdout line 1 unchanged, reworded non-loopback warning), and a `websocket` scope under `/api` rejected with and without a token. **Step 2:** run, expect FAIL. **Step 3:** implement; update existing tests through the shared fixture. **Step 4:** regenerate the contract (state the diff: only the security scheme and 401s) and run the full gate; real check: start `serve --port 0` with `timeout`, `curl` without a token (401), with the printed token (200), stop only your own PID. **Step 5:** commit `feat(backend): require a per-launch bearer token on every API call`.

### Task 3: Web client token handling and dev proxy

**Files:**
- Create: `src/web/src/api/token.ts`, `src/web/src/api/token.test.ts`
- Modify: `src/web/src/api/client.ts`, `src/web/src/App.tsx`, `src/web/src/App.test.tsx`, `src/web/vite.config.ts`, `README.md` (dev recipe), `docs/STATUS.md`

**Interfaces:**
- Consumes: Task 2's contract (bearer scheme, `401`).
- Produces: `readTokenFromLocation(): string | null` (parses `#token=...` from `location.hash`, strict: exactly one `token` param, URL-decoded, non-empty), `storeToken(token)`, `getToken()` (`sessionStorage` key `integrate_ui_token`; never `localStorage`, never a cookie), `clearFragment()` (`history.replaceState` removing the hash, keeping path and query); `client.ts` registers an openapi-fetch middleware adding `Authorization: Bearer <token>` when a token exists; `App` shows "Open the link printed by `integrate-ui serve`" on a 401. `vite.config.ts`: the `/api` proxy adds `Authorization: Bearer ${process.env.INTEGRATE_UI_TOKEN}` when that variable is set (dev only).

- [ ] **Step 1: failing vitest tests:** fragment parsing table (valid, missing, empty, duplicate, encoded, other fragments), storing and stripping the fragment, the middleware adds the header only when a token exists, 401 renders the message and clears the stored token (re-opening the `open:` URL stores the new one), no token in `localStorage`, the token is not rendered in the DOM. **Step 2:** run, expect FAIL. **Step 3:** implement (strict TypeScript, no `any` in public props). **Step 4:** `npm --prefix src/web run typecheck && npm --prefix src/web test`, then the real end-to-end check: build the UI, start `serve --port 0`, fetch `/api/health` with and without the token via `curl`, and (if headless Chromium from `~/.cache/ms-playwright` is easy to drive with the playwright package already installed under `spikes/s2-render/node_modules`) load the printed `open:` URL and confirm the page shows the library line and the URL has no fragment afterwards; if not easy, say so. **Step 5:** commit `feat(web): send the launch token with every API call`.

### Task 4: Project-rooted paths and a path-free health error

**Files:**
- Create: `src/backend/integrate_ui/project/__init__.py`, `src/backend/integrate_ui/project/paths.py`
- Modify: `src/backend/integrate_ui/adapter/library.py` (error text), `docs/ROADMAP.md` (tick the project-rooted bullet as "path service done; open-project route comes with the project feature"; note the health `error` fix), `docs/STATUS.md`
- Test: `tests/backend/test_project_paths.py`, `tests/backend/test_adapter.py` (extend)

**Interfaces:**
- Produces: `class InvalidProjectPath(ValueError)`, `class PathOutsideProject(InvalidProjectPath)`; `resolve_inside(root: Path, relative: str) -> Path` per the Decisions list (returns the resolved real path, which exists-or-not is the caller's concern, but its real parent chain must stay inside the real root; `""`/`"."` returns the root); `class ProjectRoot` with `ProjectRoot(path: Path)` (must be an existing directory; stores the resolved path) and `.resolve(relative: str) -> Path`. No HTTP routes in this task.
- Produces: `LibraryInfo.error` becomes `f"{type(exc).__name__}: <message with absolute POSIX/Windows paths replaced by <path>>"` (first line only, at most 300 characters), and the full exception detail is logged with `logging.getLogger("integrate_ui.adapter").warning(..., exc_info=True)`; the token is not involved.

- [ ] **Step 1: failing tests** for Review Focus 6 (`""` and `"."` return the resolved root; a table of hostile inputs including real symlinks created in `tmp_path`, platform-specific cases guarded with `pytest.mark.skipif` and stated) and 7 (exceptions whose message contains `/home/u/x/y.py`, `C:\Users\u\x.py`, `\\host\share\f`, and a message with no path stays readable). **Step 2:** run, expect FAIL. **Step 3:** implement. **Step 4:** full gate. **Step 5:** commit `feat(backend): project-rooted path resolution; keep absolute paths out of the health error`.
