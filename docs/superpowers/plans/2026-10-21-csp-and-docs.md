# CSP, security headers and self-hosted API docs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clear the owner's gate before the h5 inspector (decision of 2026-10-20, ADR-0009 "Owner decisions"): every response carries a strict Content-Security-Policy and companion security headers, and the interactive API docs no longer load anything from a third-party CDN.

**Architecture:** A pure-ASGI `SecurityHeaders` middleware (outermost, so even 400/401/404/415 responses carry the headers). The Swagger UI page is served by the app itself: assets come from a small pip package (`swagger-ui-bundle`), mounted at `/docs-assets/` (a public static path outside `/api`, like `/assets`), the page's initialisation is an external script (no inline script), ReDoc is removed. The token rule is unchanged: exactly three `GET` paths stay exempt.

**Tech Stack:** Starlette `StaticFiles`, `swagger-ui-bundle` (verify it installs with `uv`, its licence (must be permissive, no GPL: AGENT.md rule 13) and its file layout), pytest, headless Chromium via the playwright package already installed under `spikes/s2-render/node_modules` (cached browsers in `~/.cache/ms-playwright`; install nothing).

**Spec:** ADR-0009 (Accepted) "Owner decisions of 2026-10-20" item 3 and the Swagger/CDN residual-risk paragraph; `docs/ROADMAP.md` CSP gate line before the h5 inspector; AGENT.md rules 12, 13.

## Decisions (ruling R60; owner chose the pip-package option on 2026-10-21)

- **Policy on every response (HTML and JSON, success and error):**
  `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'`; plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`. The headers are SET by the middleware (an inner response cannot weaken them: the middleware overwrites any existing value of these names).
- If, and only if, the built UI or the Swagger page demonstrably cannot work under `style-src 'self'` (check in a real browser: console CSP violations), the policy for THAT page may add `'unsafe-inline'` to `style-src` only (never to `script-src`), with a comment and an entry in ADR-0009's residual list; `script-src` stays `'self'` everywhere. The implementer measures and reports.
- **Docs:** `GET /api/docs` returns a small HTML page whose scripts and stylesheets are all `src`/`href` to `/docs-assets/...` (same origin); its initialisation (`SwaggerUIBundle({url: "/api/openapi.json", dom_id: "#swagger-ui", ...})`) is an external file `/docs-assets/swagger-initializer.js` shipped in our package (`src/backend/integrate_ui/api/docs_assets/`, tiny, hand-written, included in the wheel). `/docs-assets/` is mounted BEFORE the SPA catch-all and is public (host-checked, headers applied); `/api/redoc` is removed (`redoc_url=None`), `/api/docs` and `/api/openapi.json` stay token-exempt GETs (unchanged rule). OAuth redirect page stays disabled or unreachable (state which).
- **Dependency:** add `swagger-ui-bundle` to `pyproject.toml` dependencies (core-dev co-owns `pyproject.toml`, ADR-0008). If the package cannot be used (not installable, licence problem, no usable files), STOP and report instead of vendoring files into the repo (owner's option 3 was rejected); the fallback then is to remove the interactive page and keep only `/api/openapi.json` (state it as a ruling in the report).

## Global Constraints

- Only `src/backend/integrate_ui/adapter/` imports `integrate`. Existing middleware order and rules stay (host 400 -> token 401 -> JSON 415); the new header middleware is OUTERMOST. The stdout/stderr contracts of `serve` are unchanged.
- No network access at test time and no CDN URLs anywhere in served HTML/JS/CSS responses from our app (a test scans the docs page and the initializer for `http://` / `https://` / `//` URLs to other origins).
- No file over 1 MB added to the repository (the package is a dependency, not vendored); the wheel must still build (`INTEGRATE_UI_REQUIRE_WEB_DIST=1 uv build --wheel`) and contain the initializer file.
- Do not edit AGENT.md, `docs/design/tokens.json`, ADR-0001..0008. ADR-0009 may get a short "Update" section (Task 2). OpenAPI contract: the docs routes are not part of the schema; `gen_api.py --check` must pass without regeneration.
- CI-equivalent gate: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test`. Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit locally; do not push.

## Review Focus

1. Headers present and exact on: `/`, an SPA path, `/assets/...`, `/docs-assets/...`, `/api/health` 200/401/415/404, a bad-Host 400, `/api/docs`, `/api/openapi.json`, a 503 not-built page, HEAD and OPTIONS responses, a websocket rejection response; an inner response that sets its own `Content-Security-Policy` is overwritten; duplicates (two headers with the same name) never emitted.
2. The built UI works under the policy in a real browser: no CSP violations in the console, the page renders the library line (use `serve --port 0`, open the printed link in headless Chromium, record `page.on("console")`, `page.on("pageerror")` and every request URL: all same-origin).
3. The Swagger page works under the policy: loads, renders the operations list, "Authorize" works with a token (optional), no request leaves the origin (record all request URLs), no CSP violations except explicitly documented ones; `/docs-assets/` serves only the package's static files (no directory listing, no traversal: `../`, encoded, backslash, symlink), correct MIME types (`text/javascript`, `text/css`), no `.map` surprises, cache headers sensible (`Cache-Control: public, max-age=3600` or immutable for hashed names: state), HEAD works.
4. Token rule unchanged: exactly three exempt GET paths (`/api/docs`, `/api/redoc` removed -> 404 or 401? decide: `/api/redoc` now 401 without a token like any unknown `/api/...` path (it is not exempt anymore), `/api/openapi.json`) — update the exempt list and its tests accordingly (this is a change to `auth.py`'s exempt set: state it explicitly in the report and keep the "no variants exempt" tests).
5. No third-party origins: scan served docs page, initializer and the package's JS/CSS responses for absolute URLs to other hosts (the Swagger bundle may contain URLs as strings, e.g. `https://swagger.io` links in text: list them, they are links not loads; ensure none is fetched at runtime in the browser run).
6. The wheel contains the initializer and `swagger-ui-bundle` is a declared dependency; `uv sync` works from a clean environment (state if network was needed); `check_boundaries` passes.

---

### Task 1: SecurityHeaders middleware

**Files:**
- Create: `src/backend/integrate_ui/api/headers.py`
- Modify: `src/backend/integrate_ui/api/app.py` (outermost middleware)
- Test: `tests/backend/test_headers.py`

**Interfaces:**
- Produces: `SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...]` (the exact names/values of the Decisions list), `SecurityHeadersMiddleware(app)` pure ASGI (`http` scopes only; wraps `send` to remove any existing header with these names (case-insensitive) and append ours on `http.response.start`; non-http scopes untouched).

- [ ] **Step 1: failing tests** for Review Focus 1 (table of requests through `TestClient(app, base_url="http://localhost")` with a token fixture, plus a raw-ASGI test with an inner app that sets its own CSP and duplicate headers; websocket scope untouched). **Step 2:** run, expect FAIL. **Step 3:** implement; wire it OUTERMOST in `create_app`. **Step 4:** full gate; real check: `serve --port 0` (under `timeout`, own PID only), `curl -sI` for `/`, `/api/health` (401), `/api/docs`, `/assets/<a built file>`; and headless Chromium loads the printed `open:` URL: no CSP violations and the library line renders (report; if Chromium cannot be driven, say why). If the UI needs `'unsafe-inline'` in `style-src`, report the exact violation and apply the Decisions rule. **Step 5:** commit `feat(api): security headers and a strict Content-Security-Policy on every response`.

### Task 2: Self-hosted Swagger page; token exempt set; docs

**Files:**
- Create: `src/backend/integrate_ui/api/docs_assets/swagger-initializer.js`, `src/backend/integrate_ui/api/docs_page.py` (or equivalent)
- Modify: `pyproject.toml` (dependency), `src/backend/integrate_ui/api/app.py` (docs wiring, `redoc_url=None`, `/docs-assets` mount before the SPA catch-all), `src/backend/integrate_ui/api/auth.py` (exempt set: remove `/api/redoc`), `docs/decisions/ADR-0009-local-server-token-and-project-root.md` (short "Update 2026-10-21" section: CSP shipped, docs self-hosted from `swagger-ui-bundle`, ReDoc removed, any `style-src` exception), `docs/ROADMAP.md` (gate cleared: remove or tick the CSP gate line; tick the CSP follow-up), `docs/STATUS.md`, `README.md` (docs URL, offline)
- Test: `tests/backend/test_docs.py`, `tests/backend/test_auth.py` (exempt set updates)

**Interfaces:**
- Consumes: `SecurityHeadersMiddleware` from Task 1.
- Produces: `GET /api/docs` (HTML, token-exempt), `GET /docs-assets/*` (public static), `/api/redoc` gone.

- [ ] **Step 1: failing tests** for Review Focus 3-6 (page content scan for foreign origins, `/docs-assets/` traversal table, MIME types, HEAD, exempt-set change, `/api/redoc` now 401, wheel contains the initializer, dependency declared). **Step 2:** run, expect FAIL. **Step 3:** implement (first verify `swagger-ui-bundle`: `uv add`-style install into the project env via `pyproject.toml` + `uv sync`, inspect its package files and licence; report). **Step 4:** full gate; real browser check: open `/api/docs` in headless Chromium: operations list renders, all request URLs same-origin, no CSP violations (or documented), no console errors; also re-run the UI check. **Step 5:** commit `feat(api): self-host the Swagger page from swagger-ui-bundle; drop ReDoc; CSP gate cleared`.
