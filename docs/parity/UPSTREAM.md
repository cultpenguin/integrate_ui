# Upstream pin

The authoritative pin of the upstream library `integrate_module` (import name `integrate`). CI reads the three
`KEY=value` lines below, so they must stay on their own lines, unquoted, outside any code fence.

UPSTREAM_SHA=4d9c00b29b1937c124497be6b9734e72d7a323e8

UPSTREAM_REMOTE=https://github.com/AUProbGeo/integrate_module.git

UPSTREAM_BRANCH=ui

- Library version at the pin: 1.0.1 (unreleased; PyPI's latest is 1.0.0, see ADR-0002).
- Pinned on: 2026-11-02.
- Baseline: `docs/parity/api_snapshot.json` was scanned at this SHA and records it as `library.git_sha`;
  `tests/tools/test_parity_scan.py` fails if the two disagree.
- Ledger: `docs/parity/PARITY.md`, one row per canonical public symbol.

## How to bump the pin

1. Update `UPSTREAM_SHA` above (and check out that commit in `../integrate_module`).
2. Run `uv run python tools/parity_scan.py diff` and review the added, removed and changed symbols.
3. Run `uv run python tools/parity_scan.py snapshot` to record the new baseline.
4. Run `uv run python tools/parity_scan.py ledger` and update the status of every new or changed row
   (new rows start as `unreviewed`; vanished symbols become `removed-upstream`).
5. Write an ADR in `docs/decisions/` if the change breaks the adapter contract.
6. If the library version at the new SHA differs from the one asserted, update the hard-coded version
   string in the version assertion of `.github/workflows/ci.yml` (job `backend`, the step that asserts the
   installed library version at the pinned commit, including its name) and in `tests/backend/test_adapter.py`
   and `tests/backend/test_health.py`. Otherwise CI and those tests fail after the bump.
