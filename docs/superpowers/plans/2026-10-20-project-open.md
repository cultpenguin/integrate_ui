# Project folder, slice 1: open a project and list its files — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The server can open one project folder (a directory with an `integrate_project.json` manifest), report a summary, and list the files of any folder inside it, all through token-protected routes that follow the ADR-0009 "first file route must" checklist.

**Architecture:** `project/manifest.py` (pydantic model + atomic read/write of `integrate_project.json`), `project/service.py` (`ProjectService`: holds at most one open `ProjectRoot`, opens/creates/closes, lists a directory with a size cap), `api/project.py` (router with the four routes), wired in `create_app`. Backend only; no h5 content is read; no web UI in this slice.

**Tech Stack:** FastAPI/pydantic, `project/paths.py` (`ProjectRoot`, `resolve_inside`), `adapter/library.py` (`sanitize_error_text`), pytest + `TestClient`, `tools/gen_api.py`.

**Spec:** `docs/PLAN.md` section 4.3 (project = folder + `integrate_project.json`; files are the state; no database); AGENT.md rule 8; ADR-0009 (Accepted): the "first file route must" checklist and "the open-project route is the only place an absolute path is accepted"; `docs/ROADMAP.md` Phase 1 item "Adapter, project folder + `integrate_project.json`, lineage and staleness" (this slice is its first part; lineage and staleness are later).

## Decisions (rulings R57-R59; the owner may amend)

- **R57 (gate reading):** the owner's gate "CSP and self-hosted docs assets before the first route that returns user data" is read as: file CONTENTS and h5 metadata. This slice returns only file names, sizes, modification times and roles from a folder the user opened, so it may land before the CSP work; the CSP/self-hosted-docs work is the NEXT plan and a hard gate before the h5 inspector. Cost if wrong: do the CSP plan first.
- **Manifest** `integrate_project.json` (pydantic `ProjectManifest`): `schema_version: int = 1`, `name: str` (1-200 chars, no control characters), `created: str` (UTC ISO-8601), `app_version: str`, `files: dict[str, FileRole]` keyed by project-relative path (validated with `resolve_inside` semantics: no absolute, no `..`), where `FileRole = Literal["data", "prior", "prior_data", "posterior", "other"]`. Unknown fields are rejected on read (strict: pydantic `extra="forbid"`), so a future schema bump is explicit: `schema_version` greater than 1 -> a clear `ManifestTooNew` error. Reads cap the file size at 1 MB. Writes are atomic (temp file in the same directory + `os.replace`), mode 0o644, and never follow a symlink at the manifest path (refuse if `integrate_project.json` is a symlink).
- **Service:** `ProjectService` holds `None` or one open project (`ProjectRoot` + `ProjectManifest`); `open(path: str, create: bool, name: str | None)`: `path` must be absolute (the ONLY absolute path accepted anywhere), must exist and be a directory (reuse `ProjectRoot`), then: manifest present -> load; absent and `create=False` -> `NotAProject`; absent and `create=True` -> write a new manifest (`name` defaults to the folder's base name). `close()`; `summary()`; `list_dir(relative: str = "") -> DirListing` via `ProjectRoot.resolve`, entries sorted by name, at most `MAX_ENTRIES = 5000` (more -> `truncated: true`), each entry: `name`, `kind` (`file`/`dir`/`other`), `size` (files only), `modified` (UTC ISO-8601), `role` (from the manifest for files, else `null`), `is_h5` (extension `.h5`/`.hdf5`, case-insensitive; NO content read). Symlinks: entries that are symlinks are listed as `kind: "other"` and never followed; a symlinked directory is not listed into.
- **Routes** (all under the token middleware; mutating ones JSON-only): `POST /api/project/open` body `{"path": str, "create": bool = false, "name": str | null = null}` -> `ProjectSummary`; `GET /api/project` -> `ProjectSummary` or `404 {"detail": "no project is open"}`; `GET /api/project/files?dir=<relative>` -> `DirListing`; `POST /api/project/close` -> `204`-style `{"closed": true}` JSON. `ProjectSummary`: `name`, `folder_name` (base name only, NEVER the absolute path), `schema_version`, `created`, `file_count` (entries in the manifest). Constant error bodies: `400 {"detail": "invalid path"}` for `InvalidProjectPath`/`PathOutsideProject`/a non-absolute open path; `404 {"detail": "not found"}` for a missing path or directory; `403 {"detail": "permission denied"}`; `409 {"detail": "not an integrate-ui project"}` for `NotAProject`; `422` from pydantic for malformed bodies; manifest problems: `409 {"detail": "invalid project manifest"}` / `409 {"detail": "project manifest is newer than this app"}`. No error body or log line sent to the client contains a path; any other exception text is passed through `sanitize_error_text` (logged in full to stderr).
- **Contract:** new schemas appear in `src/web/openapi.json` and `src/web/src/api/generated/schema.d.ts` (regenerated with `uv run python tools/gen_api.py` then `npm --prefix src/web run gen:api`, never hand-edited).

## Global Constraints

- Only `src/backend/integrate_ui/adapter/` imports `integrate`; the new `project/` and `api/project.py` modules must not (check `tools/check_boundaries.py`). No h5py or file-content reads in this slice.
- Existing hardening unchanged (host check, token, JSON-only, no CORS); the new routes sit under `/api` so the token middleware covers them without changes: prove it with tests (401 without a token for all four routes and for HEAD/OPTIONS variants).
- Never return or log an absolute path or the root; the ONLY input that may be absolute is the `path` field of `POST /api/project/open`.
- CI-equivalent gate: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test`.
- Do not edit AGENT.md, `docs/design/tokens.json`, ADR-0001..0009 (ADR-0009 may only get a one-line pointer if needed: avoid). Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit locally; do not push.

## Review Focus

1. Absolute-path hygiene: a response, a header, an exception message, a log record sent to the client, or `openapi.json` examples never contain the root or any resolved path; `open` with a relative path, `~`, a Windows drive, NUL, a file, a missing path, a symlink-to-file, a symlink-to-directory (opened: the REAL directory is the root: allowed, but the summary shows only the base name of the typed path? choose: the real directory's base name, and test), a directory without read permission, a very long path, `/` (allowed? it is the user's explicit choice: allowed but `list_dir` caps entries: test with a big tmp dir).
2. `list_dir`: `dir` values `""`, `.`, `a/b`, `..`, absolute, `a//b`, backslashes, NUL, reserved names, a file used as a directory, a symlink inside the project pointing outside (listed as `other`, `dir=link` refused: `PathOutsideProject` -> 400), a symlink loop, 6000 entries (truncated flag, size/time cost bounded: do not stat more than the cap), entries with weird names (control characters, very long, non-UTF-8 bytes: `os.fsdecode` surrogateescape: what is returned in JSON? never a 500), hidden files, the manifest file itself (listed normally), race: an entry disappears between `scandir` and `stat` (skip it, no 500).
3. Manifest: symlinked `integrate_project.json` refused, > 1 MB refused, invalid JSON, wrong types, unknown fields, `schema_version` 2, file keys with `..` or absolute paths, duplicate keys, a directory named `integrate_project.json`, a read error: each maps to the constant `409`/`404` bodies, never a 500 or a path; atomic write leaves no temp file behind on failure; concurrent opens in two threads do not corrupt state (the service uses a lock).
4. Routes: token required on all four (401), JSON-only on the two POSTs (415 otherwise), host check first; `GET /api/project` before any open is 404; `open` twice replaces the open project; `close` is idempotent; `files` before open -> `404 {"detail": "no project is open"}`; HEAD/OPTIONS variants do not leak; the OpenAPI schema documents the models and error responses (409/404/400/403) and `gen_api --check` passes after regeneration.
5. Statelessness: the open project lives in `app.state`; two `create_app()` instances do not share it; tests do not leak state.

---

### Task 1: Manifest and project service (no HTTP)

**Files:**
- Create: `src/backend/integrate_ui/project/manifest.py`, `src/backend/integrate_ui/project/service.py`
- Test: `tests/backend/test_project_manifest.py`, `tests/backend/test_project_service.py`

**Interfaces:**
- Produces: `FileRole`, `ProjectManifest`, `ManifestError` (base), `ManifestTooNew(ManifestError)`, `NotAProject(Exception)`, `read_manifest(root: ProjectRoot) -> ProjectManifest`, `write_manifest(root: ProjectRoot, manifest: ProjectManifest) -> None`, `ProjectService` (`open`, `close`, `summary`, `list_dir`, `current`), dataclasses/models `ProjectSummary`, `DirEntry`, `DirListing` (pydantic models with exactly the fields of the Decisions list), constant `MAX_ENTRIES = 5000`, `MANIFEST_NAME = "integrate_project.json"`.
- Consumes: `ProjectRoot`, `resolve_inside`, `InvalidProjectPath`, `PathOutsideProject` from `project/paths.py`.

- [ ] **Step 1: failing tests** for Review Focus 1-3 and 5 at the service level (real files, real symlinks in `tmp_path`, threads for the lock). **Step 2:** run, expect FAIL. **Step 3:** implement. **Step 4:** full gate. **Step 5:** commit `feat(project): manifest and project service`.

### Task 2: Routes, contract and docs

**Files:**
- Create: `src/backend/integrate_ui/api/project.py`
- Modify: `src/backend/integrate_ui/api/app.py` (router, `app.state.project`), `src/backend/integrate_ui/api/schemas.py` (only if the models belong there), `src/web/openapi.json` and `src/web/src/api/generated/schema.d.ts` (regenerated), `docs/ROADMAP.md`, `docs/STATUS.md`, `README.md` (a short "Projects" paragraph with a `curl` example using the token)
- Test: `tests/backend/test_project_api.py`

**Interfaces:**
- Consumes: `ProjectService` and models from Task 1.
- Produces: the four routes and error mapping from the Decisions list.

- [ ] **Step 1: failing tests** for Review Focus 1, 2 (at the HTTP level), 4 and the 401/415/host-order cases for all four routes; a test that scans every response body and header of the whole test run for the tmp root path (a fixture that records responses). **Step 2:** run, expect FAIL. **Step 3:** implement the router and wire it; regenerate the contract (state the diff: only the new paths and schemas). **Step 4:** full gate; real check: `serve --port 0` under `timeout`, `curl` open (create) + files + project + close with the token, confirm no absolute path appears in any output (grep the temp project root string), stop only your own PID. **Step 5:** commit `feat(api): open a project folder and list its files`.
