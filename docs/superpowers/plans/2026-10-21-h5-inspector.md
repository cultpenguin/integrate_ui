# HDF5 inspector, slice 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `GET /api/project/h5?path=<project-relative>` returns the structure of an HDF5 file in the open project (file type, root attributes, datasets with shape/dtype/attributes, PRIOR model parameters), reading metadata only, through the adapter and the library's own functions where they exist, following the ADR-0009 "first file route must" checklist.

**Architecture:** `adapter/h5.py` (the only place that imports `integrate` and `h5py` for this): `inspect_h5(path: Path) -> H5Inspection` calls the library's `hdf5_info(path, verbose=False, load_data=False)` for `file_type`, dataset paths and root attributes, and `get_prior_model_info(path, im)` for PRIOR model parameters; a small metadata-only `h5py` walk supplies per-dataset shape/dtype/attributes because the library does not (see R62). `ProjectService.resolve_file(relative)` turns a client path into a real file path inside the open project. `api/h5.py` holds the route.

**Tech Stack:** `h5py` (already a dependency of the library; declare it in `pyproject.toml` if the backend imports it directly), FastAPI/pydantic, the existing project service and path rules, pytest with tiny generated `.h5` fixtures.

**Spec:** `docs/ROADMAP.md` Phase 1 item "h5 inspector (`hdf5_scan`, `hdf5_info`, `get_prior_model_info`)"; ADR-0009 checklist; AGENT.md rules 1 (reuse, never reimplement), 3 (one boundary), 9 (library calls > 300 ms run as jobs), 12 (no data > 1 MB committed).

## Decisions (rulings R62-R64; the owner may amend)

- **R62 (what the library does not give):** `hdf5_info(..., verbose=False)` returns `{file_type, datasets (names only), attributes (root attributes), structure, load_data}` but `structure` is never filled upstream (verified in `integrate_io.py`: only the `{}` initialiser), and `hdf5_scan` only prints. So per-dataset `shape`, `dtype` and attributes come from a metadata-only `h5py` walk in `adapter/h5.py` (no dataset contents are read, only `.shape`, `.dtype`, `.attrs`). This is a deliberate, small, labelled deviation from "reuse, never reimplement" (AGENT.md rule 1); the response carries `source` strings saying which fields came from which library call, and an upstream request is drafted in `docs/parity/upstream-requests.md` (fill `structure`, or return shapes/dtypes from `hdf5_scan`). Cost if wrong: replace the walk by the library call when upstream provides it.
- **R63 (execution):** `hdf5_info` is metadata-only and fast, so the route is a plain synchronous route (FastAPI threadpool), not a job. All library/h5py access in `adapter/h5.py` runs under one module-level `threading.Lock` and with `contextlib.redirect_stdout`/`redirect_stderr` into buffers (the library prints on error and `redirect_*` is process-global: the lock makes it safe and keeps the `serve` stdout contract clean); captured text is logged (full, via `logging.getLogger("integrate_ui.adapter")`, passed through `sanitize_error_text` first) and never sent to the client. The first call imports the library (seconds); that cost is accepted and documented.
- **R64 (caps, errors, JSON safety):** at most `MAX_DATASETS = 2000` datasets (then `truncated: true`), at most `MAX_ATTRS = 100` attributes per object, each attribute value reduced to a JSON-safe form: strings (decode bytes, replace undecodable and control characters, truncate to 500 chars), numbers/bools as is, numpy scalars converted, NaN/Inf as `null`, arrays with more than 64 elements summarised as `{"array": true, "shape": [...], "dtype": "..."}`, everything else `{"unsupported": "<type name>"}`; dataset and group names sanitised like file names in `list_dir`. Errors (constant bodies, never a path or library text): `400 invalid path` (path rules), `404 not found` (missing or not a regular file), `403 permission denied`, `404 no project is open`, `415 {"detail": "not an HDF5 file"}` when the file does not have the HDF5 signature (check the first 8 bytes `\x89HDF\r\n\x1a\n` BEFORE calling h5py/the library: never call the library on a non-HDF5 file), `422`-style `{"detail": "unreadable HDF5 file"}` is `409 {"detail": "unreadable HDF5 file"}` when h5py/the library fails on a signature-valid file, `503 {"detail": "library unavailable"}` when `library_info().status != "ok"`.
- **Path rules for files (ADR-0009 checklist 1, 6):** `ProjectService.resolve_file(relative: str) -> Path` validates with the existing rules, refuses when ANY component of the path inside the project is a symlink (check each component with `os.lstat` on the unresolved joined path), requires a regular file (`stat.S_ISREG`), and returns the resolved real path; TOCTOU between check and open is documented (read-only access).
- **Response (pydantic, in `api/schemas.py` or the new module):** `H5Inspection {file_name, file_type: Literal["DATA","PRIOR","POST","FORWARD","UNKNOWN"], size_bytes, root_attributes: dict[str, JsonValue], datasets: list[H5Dataset], truncated: bool, prior_models: list[PriorModel] | null, source: dict[str, str]}`, `H5Dataset {name, shape: list[int], dtype: str, attributes: dict[str, JsonValue]}`, `PriorModel {index, name, is_discrete, depth_min, depth_max, n_layers, class_names: list[str] | null}` (from `get_prior_model_info`). `file_name` is the base name only (never a path). `JsonValue` is a recursive alias (pydantic) or `Any` with a documented schema, whichever generates clean OpenAPI/TypeScript (check `gen_api` output).
- **Contract:** regenerate `src/web/openapi.json` and `schema.d.ts` with the project commands; never hand-edit.
- **Test data:** tiny `.h5` files GENERATED at test time with `h5py` in `tmp_path` (DATA-like, PRIOR-like with `M1`/`M2` + attrs `name`, `is_discrete`, `x`, `class_id`, `class_name`, POST-like with `i_use`/`T`/`EV`, plain unknown, empty, huge attribute, 3000 datasets, non-UTF-8 names) and, for one real-world smoke test marked `skipif` when the sibling checkout is absent, the library's `examples/DAUGAARD_CMP_PRIOR_N1000.h5` (80 KB, read from `../integrate_module/examples`, NEVER copied into the repo).

## Global Constraints

- Only `src/backend/integrate_ui/adapter/` imports `integrate` (and may import `h5py` for the metadata walk); `api/h5.py`, `project/*` must not (`tools/check_boundaries.py` must pass). `import integrate_ui.cli` stays lazy about the library.
- Never return or log-to-client an absolute path, a root, library/h5py exception text, or captured stdout/stderr. Full detail goes to the log only (sanitised).
- Existing hardening unchanged (security headers, host, token, JSON-only); the new route is a `GET` under `/api/project/` so it inherits them: prove with tests (401 without a token, headers present).
- CI-equivalent gate: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test`.
- Do not edit AGENT.md, `docs/design/tokens.json`, ADR-0001..0009 (no ADR change needed). Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit locally; do not push. After any task that starts a server, check `ps`/`ss -ltnp` for leftovers and kill them by exact PID (R61).

## Review Focus

1. Signature check first: a text file, an empty file, a file with the HDF5 signature but truncated/corrupt, a directory, a FIFO, a symlink (to a valid h5 inside the project: refused), a file in a symlinked directory, a path through a file: none reaches h5py/the library unless it has the signature and is a regular file; constant bodies; no path/library text in any response or header; stdout/stderr of the process stays clean (the library prints on error: captured).
2. Output safety: attributes with bytes, non-UTF-8, control characters, 1 MB strings, nested/compound/vlen/object-reference/region-reference values, enums, NaN/Inf, huge arrays, numpy scalar types, empty attributes; dataset/group names with control characters or non-UTF-8; 3000 datasets (cap and `truncated`); deeply nested groups (recursion limit: walk iteratively or bound depth); soft/external links (an HDF5 ExternalLink pointing outside the project must NOT be followed: h5py follows external links on access: use `getlink`/`get(..., getlink=True)` and refuse to traverse links; state what is returned for link entries); JSON always serialisable (`allow_nan` semantics: NaN -> null).
3. PRIOR/DATA/POST detection comes from the LIBRARY (`file_type` from `hdf5_info`), not re-derived; `prior_models` only for PRIOR files via `get_prior_model_info` with the model indices found from `M<i>` datasets; a PRIOR file whose model attrs are missing (`x` absent: the library raises KeyError) degrades per model (that model reported with nulls, no 500).
4. Concurrency/cleanliness: the module lock serialises library/h5py use; `redirect_stdout/stderr` restored on every path (exceptions included); two concurrent requests do not interleave captured output; the file handle is closed (no leaked descriptors: check with `/proc/self/fd` count before/after in a test).
5. Contract and docs: OpenAPI schemas generated cleanly; `source` strings accurate; the upstream request draft is precise (what, why, minimal API); README gets a short "Inspecting HDF5 files" paragraph with a `curl` example; ROADMAP ticks the inspector item (slice 1) and notes what is missing (data statistics, `load_data=True`, lineage, Tier-1 figures: later); STATUS lines accurate.

---

### Task 1: Adapter `inspect_h5` and `ProjectService.resolve_file`

**Files:**
- Create: `src/backend/integrate_ui/adapter/h5.py`
- Modify: `src/backend/integrate_ui/project/service.py` (`resolve_file`), `pyproject.toml` (declare `h5py` if the backend imports it directly: check whether it is already a transitive dependency of `integrate_module`; declare it explicitly with a lower bound anyway)
- Test: `tests/backend/test_adapter_h5.py`, `tests/backend/test_project_service.py` (extend for `resolve_file`)

**Interfaces:**
- Produces: `H5Inspection`, `H5Dataset`, `PriorModel` (pydantic models, in `adapter/h5.py` or `api/schemas.py`: choose so that `api` can import them without importing `integrate`), `MAX_DATASETS`, `MAX_ATTRS`, exceptions `NotHdf5(Exception)`, `UnreadableHdf5(Exception)`, `LibraryUnavailable(Exception)`, `inspect_h5(path: Path) -> H5Inspection`, `json_safe(value) -> JsonValue`.
- Produces: `ProjectService.resolve_file(relative: str) -> Path` as in the Decisions.

- [ ] **Step 1: failing tests** for Review Focus 1-4 at adapter/service level (fixtures generated with `h5py`; one real-example smoke test with skipif). **Step 2:** run, expect FAIL. **Step 3:** implement. **Step 4:** full gate; `tools/check_boundaries.py` must pass. **Step 5:** commit `feat(adapter): inspect HDF5 metadata through the library; resolve project files safely`.

### Task 2: Route, contract, docs

**Files:**
- Create: `src/backend/integrate_ui/api/h5.py`, `docs/parity/upstream-requests.md`
- Modify: `src/backend/integrate_ui/api/app.py` (router), `src/web/openapi.json` and `src/web/src/api/generated/schema.d.ts` (regenerated), `README.md`, `docs/ROADMAP.md`, `docs/STATUS.md`
- Test: `tests/backend/test_h5_api.py`

**Interfaces:**
- Consumes: Task 1.
- Produces: `GET /api/project/h5?path=<relative>` with the error table from the Decisions.

- [ ] **Step 1: failing tests** for Review Focus 1, 2 (HTTP level), 5 and the 401/headers/host checks; a whole-module "no tmp path / no library text in any response or header" recorder like `test_project_api.py`. **Step 2:** run, expect FAIL. **Step 3:** implement the route (error mapping like `api/project.py`), regenerate the contract. **Step 4:** full gate; real check: `serve --port 0` under `timeout`, open the example project (create a tmp project folder with a symlink-free COPY of `../integrate_module/examples/DAUGAARD_CMP_PRIOR_N1000.h5` placed in the scratchpad dir, never in the repo), `curl` open/files/h5 with the token, confirm no absolute path in any output (grep), capture the stdout/stderr of the server and confirm no library chatter beyond lines 1/2; kill ONLY your own PID; then `ps`/`ss` leftover check. **Step 5:** commit `feat(api): inspect an HDF5 file in the open project`.
