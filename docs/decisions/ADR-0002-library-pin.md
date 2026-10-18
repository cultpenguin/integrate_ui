# ADR-0002: Pin the upstream library by git SHA

## Context

integrate-ui depends on `integrate_module`. The version it needs is 1.0.0, which is unreleased:
the latest release on PyPI is 0.99.9.1, which is older than the local 1.0.0 source, so PyPI cannot
satisfy the dependency. A plain, unversioned `integrate_module` requirement would silently install
that older release and then fail in confusing ways.

## Decision

- `pyproject.toml` declares `integrate_module>=1.0.0`. Without a source override, resolution fails
  loudly (`only integrate-module<=0.99.9.1 is available and you require integrate-module>=1.0.0`)
  instead of installing PyPI 0.99.9.1.
- Local development uses a uv path source so `import integrate` resolves to the sibling checkout:

  ```toml
  [tool.uv.sources]
  integrate_module = { path = "../integrate_module", editable = true }
  ```

  uv accepted this combination of a version constraint and a path source without any workaround.
- Reproducible builds and CI pin the upstream commit by SHA, recorded in
  `docs/parity/UPSTREAM.md`: `c0715a81842ed3d06bad31e9b83385d7d880242c` (branch `ui`, remote
  `git@github.com:AUProbGeo/integrate_module.git`). CI installs the library from that git URL
  instead of the local path.
- `uv.lock` is not committed. It embeds the relative path source (which does not exist in CI) and is
  over 1 MB.

How to bump the pin:

1. Update the SHA in `docs/parity/UPSTREAM.md`.
2. Run the parity scan (`uv run python tools/parity_scan.py`) and review the diff against
   `docs/parity/api_snapshot.json`.
3. Update the parity ledger (`docs/parity/PARITY.md`) for new, changed or removed symbols.
4. Write a new ADR if the change breaks the adapter contract.

When upstream releases 1.0.0 to PyPI, revisit this ADR: the path source can stay for local
development, and CI can switch from the git URL to the released version.

## Consequences

- A fresh clone without `../integrate_module` fails at `uv sync` with a clear message. Developers
  must check out the library next to this repository, or use the git URL pin.
- The local checkout can be ahead of the pinned SHA. The parity scan, not the dev environment, is
  the source of truth for what upstream looked like at the pin.
- Bumping the library is an explicit, reviewed step with a parity diff, not a side effect of
  dependency resolution.

## Status

Accepted, 2026-10-18.
