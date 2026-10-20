# Web UI, slice 1: open a project, browse its files, inspect an HDF5 file — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The first thing a geophysicist can see and use: in the browser (served by `integrate-ui serve`, no Node needed) they type a project folder, open or create it, browse the files, and click an `.h5` file to see what it is (DATA / PRIOR / POST type, attributes, datasets with shape and dtype, PRIOR model parameters).

**Architecture:** Pure web slice over the existing, reviewed, contract-generated API (`/api/project`, `/api/project/open`, `/api/project/files`, `/api/project/h5`, `/api/project/close`). No backend change, no new dependency (React 19 + `openapi-fetch` already there, no router, no state library). New code under `src/web/src/project/`; `App.tsx` stays the shell (token states, health line) and renders `<ProjectView />` when the backend answered. All rendering of file-derived data is plain React text (never `dangerouslySetInnerHTML`; CSP forbids inline script anyway).

**Tech Stack:** React 19, TypeScript strict, `api` client from `src/web/src/api/client.ts` (typed by `schema.d.ts`), vitest + Testing Library with a stubbed `fetch`, CSS with design tokens only (`src/web/src/styles/tokens.css` variables), headless Chromium (playwright under `spikes/s2-render/node_modules`, cached browsers in `~/.cache/ms-playwright`; install nothing) for the real check.

**Spec:** AGENT.md rules 4 (contract-first: no hand-written API types), 5, 6 (one selection model: the selected file lives in ONE place, `useProject`), 7 (tokens only), 11 (WCAG AA, keyboard); ADR-0009 (token handling is already in `api/client.ts`; the open form is the only place an absolute path is typed); `docs/ROADMAP.md` Phase 1 "web Project/Files view" and the h5 inspector "web UI" item.

## Decisions (rulings R65-R68; the owner may amend)

- **R65 (scope):** this is a thin vertical slice, not the final Project/Files view (that needs the ux-architect design contract, Phase 3). Layout: one column on narrow screens, two columns (file browser left, inspector right) from 56rem up. No dock grid, no theme switch, no command palette yet. Cost if wrong: restyle; the data layer (`useProject`) and the components stay.
- **R66 (state):** one hook `useProject()` owns: `project` (summary or none), `dir` (current relative directory, `""` is the root), `listing`, `selectedFile` (project-relative path or none), `inspection`, and per-request status (`idle | loading | ok | error`). Requests are guarded against stale responses (a generation counter per request kind: a late answer for a folder or file the user already left is dropped). Opening/closing a project resets everything below it. No private selection state in components.
- **R67 (errors):** error text is chosen by the UI from the HTTP status (the API bodies are constant and carry no useful detail): 400 "That path is not valid", 404 "Not found" (or "No project is open" for project routes), 403 "Permission denied", 409 "Not an integrate-ui project (tick Create to make one here)" for open / "The file cannot be read as HDF5" for h5 / manifest messages, 415 "Not an HDF5 file", 422 "Invalid request", 503 "The INTEGRATE library is not available", network failure "Backend unavailable", 401 is handled by the existing auth state (nothing to do here). Never print `response.error` bodies, never print a raw exception.
- **R68 (data display):** attribute values (`JsonValue`) are shown as text: strings as-is (truncated to 200 chars with a title attribute holding the rest is NOT allowed, show an explicit "...(+N chars)" suffix instead), numbers and booleans via `String`, arrays/objects as compact JSON truncated to 200 chars (`JSON.stringify` guarded against throw; depth limited), never evaluated, never used as an object key access on a plain object (iterate `Object.entries`). Lists longer than 200 rows are cut with an explicit "showing first 200 of N" line (`truncated` from the API is shown as "list truncated by the server"). The root attributes and datasets are plain `<table>`s with `<th scope>` headers so screen readers work.
- **Out of scope (stated, not forgotten):** writing file roles into the manifest, drag and drop, uploading, the "Copy as Python" action (rule 10: add with the first mutating module action), the file-type colour legend beyond a small badge, light/dark toggle (the page follows the OS via tokens), routing/deep links, persistence of the last project (the typed absolute path is NOT stored anywhere: no localStorage).

## Global Constraints

- Web only: `src/web/**` (not `src/web/src/viz/**`, not the generated contract files, not `tokens.css`) plus docs listed below. No Python edits, no AGENT.md / ADR / `docs/design/tokens.json` edits. Strict TypeScript, no `any`, no `as` casts on API data except through the generated types; API types come ONLY from `components["schemas"][...]` (never hand-written copies).
- Styles: `var(--...)` tokens only; no hex/rgb/hsl literals, no font names, no px spacing literals except `0`/`1px` borders (the repo's `tools/check_boundaries.py` already scans for colours/fonts: keep it green). Use `--color-accent` only as a background behind `--color-accent-text` (the dark-mode accent fails contrast as text or border: ruling R21); links/emphasis use `--color-text` with underline. The file-type badge may use the `--color-kind-*` tokens as a left border or dot only, with the text in `--color-text`.
- Accessible: every input has a visible `<label>`, buttons are real `<button>`s, the file list is a list of buttons (keyboard reachable, Enter/Space work natively), the selected file has `aria-current="true"`, status/errors are in a `role="status"` / `role="alert"` region, focus is moved to the inspector heading after a file loads (`tabIndex={-1}` heading), visible focus ring from `outline` with a token colour.
- Never log or display the typed absolute path after the open request returned (show `summary.name` and `folder_name`); never put it in the URL, `sessionStorage`, `localStorage`, `title`.
- CI-equivalent gate: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test && npm --prefix src/web run build`. Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit locally; do not push. After any task that starts a server: `ps -eo pid,args | grep -E '[i]ntegrate_ui.cli|[i]ntegrate-ui serve'` and `ss -ltnp | grep python`, kill leftovers by exact PID after inspecting (R61).

## Review Focus

1. Contract-first: no hand-written API types; every call goes through `api.GET/POST`; paths and query params typed; `npm --prefix src/web run typecheck` clean; generated files untouched.
2. Stale-response safety: switching folder/file quickly, closing the project while a request is in flight, opening another project while one is open (tests with controllable promises); no state update after unmount (no act warnings: `-W error`-style strictness, vitest output must be clean of React warnings).
3. Hostile data: an attribute value or dataset name like `<img src=x onerror=alert(1)>`, `__proto__`, `constructor`, a 10 MB string, a deeply nested array, a file name with control characters, bidi override characters (`U+202E`) in a file name, an entry list of 5000, a dataset list of 2000: rendering is text only, bounded, and fast; no `dangerouslySetInnerHTML` anywhere (grep test), no raw `JSON.stringify` of unbounded input.
4. Error mapping: every status of R67 for open, files and h5 shows the mapped text and no server text; a 401 does not render a second error (App handles it); network failure shows "Backend unavailable"; the form stays usable after an error.
5. Accessibility and keyboard: labels, roles, focus move, `aria-current`; test with Testing Library role queries (not test ids) so the tests prove the accessible names; the real-browser run reports no console errors and no CSP violations (`page.on("console")`, `page.on("pageerror")`, every request URL same-origin).
6. Tokens only: grep the new CSS for `#`, `rgb`, `hsl`, font names; a test or the existing guard fails on literals; accent used only as background with `--color-accent-text`.
7. No path leaks: after open, the typed absolute path does not appear in the DOM, storage, URL or any later request URL/body (test with a recorder around `fetch`).
8. Honest docs: README "Running the UI" gets a short "Using the UI" paragraph that matches what exists; ROADMAP/STATUS ticks say "slice 1".

---

### Task 1: Data layer, open form, file browser

**Files:**
- Create: `src/web/src/project/useProject.ts`, `src/web/src/project/errors.ts` (status to text, R67), `src/web/src/project/OpenProjectForm.tsx`, `src/web/src/project/FileBrowser.tsx`, `src/web/src/project/ProjectView.tsx`, `src/web/src/project/format.ts` (size/date formatting, safe text helpers)
- Modify: `src/web/src/App.tsx` (render `<ProjectView />` when auth is not unauthorised and the health phase is ready), `src/web/src/styles/app.css` (project styles, tokens only)
- Test: `src/web/src/project/*.test.ts(x)`, `src/web/src/App.test.tsx` (existing tests stay valid; extend)

**Interfaces:**
- Produces: `useProject(): { project, openProject(path, create, name), closeProject(), dir, openDir(relative), listing, selectedFile, selectFile(relativePath | null), inspection }` with status fields per R66; `statusMessage(kind, status): string` (R67); `<ProjectView />`.
- Consumes: `api` from `src/web/src/api/client.ts`; generated types.

- [ ] **Step 1: failing tests.** (a) on mount `GET /api/project` 404 shows the open form, 200 shows the summary (name, folder name, file count) and the root listing; (b) the form submits `POST /api/project/open` with `{path, create, name}` (name only when non-empty), errors per R67; (c) the file browser lists directories first then files (the API sorts by name: keep the API order within kinds), shows size/modified/role, `.h5` entries get a badge; `dir` entries navigate (breadcrumb with a "Project root" button and one button per segment, joined relative paths with `/`, never `..`), `other` entries are not clickable and say "not followed"; (d) stale responses dropped (controllable promises); (e) close resets; (f) the typed path never appears in the DOM or later request URLs/bodies; (g) hostile names render as text. **Step 2:** run, expect FAIL. **Step 3:** implement. **Step 4:** full gate. **Step 5:** commit `feat(web): open a project and browse its files`.

### Task 2: HDF5 inspector panel, real-browser check, docs

**Files:**
- Create: `src/web/src/project/H5Inspector.tsx`, `src/web/src/project/JsonText.tsx` (bounded text rendering of `JsonValue`, R68)
- Modify: `src/web/src/project/ProjectView.tsx`, `src/web/src/project/FileBrowser.tsx` (selection wiring), `src/web/src/styles/app.css`, `README.md` ("Using the UI" paragraph), `docs/ROADMAP.md`, `docs/STATUS.md`
- Test: `src/web/src/project/H5Inspector.test.tsx`, `src/web/src/project/JsonText.test.tsx`

**Interfaces:**
- Consumes: `useProject` from Task 1; `GET /api/project/h5`.
- Produces: the inspector (file name, type badge, size, source, root attributes table, datasets table with shape/dtype/attribute count and an expand for attributes, PRIOR models table, "list truncated by the server" note) and focus management.

- [ ] **Step 1: failing tests** for Review Focus 2-5 (hostile values, `__proto__` keys through `Object.entries`, bounded output for a 10 MB string and deep nesting, 200-row cut, error mapping 400/404/403/409/415/503, focus moves to the heading, `aria-current`, a stale inspection dropped when another file is clicked first). **Step 2:** run, expect FAIL. **Step 3:** implement. **Step 4:** full gate; REAL CHECK: build the UI (`npm --prefix src/web run build`), create a scratch project dir in the scratchpad with a COPY of `../integrate_module/examples/DAUGAARD_CMP_PRIOR_N1000.h5` (never in the repo), start `uv run integrate-ui serve --port 0` under `timeout` (own PID only), drive headless Chromium with the playwright package under `spikes/s2-render/node_modules` from a script in the scratchpad: open the printed `open:` URL, type the project path, tick Create, open, click the h5 file, take a screenshot (light and dark via `colorScheme`), record console messages, page errors and every request URL: expect no CSP violation, no console error, all requests same-origin, PRIOR badge and 3 models visible; report the screenshot paths (scratchpad, not committed) and, if Chromium cannot be driven, say why. Then the leftover check (R61). **Step 5:** docs (README "Using the UI": start `integrate-ui serve`, open the printed link, type an absolute project path, no Node needed; ROADMAP/STATUS ticks "slice 1", missing items listed), commit `feat(web): inspect an HDF5 file from the file browser`.
