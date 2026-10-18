---
description: Scan the upstream integrate library for API changes against the recorded parity snapshot
---

Run the parity scanner against the recorded snapshot and summarize the result.

1. From the repository root, run this command:

   `PYTHONDONTWRITEBYTECODE=1 uv run python tools/parity_scan.py diff --against docs/parity/api_snapshot.json`

2. Read the exit code. This is the exit-code contract of `tools/parity_scan.py`:

   - 0: no API changes against the snapshot.
   - 1: API changes found. Each output line is `+ name` (added), `- name` (removed) or `~ name` (changed).
   - 2: failure (library import error, bad input). The tool prints one `error:` line on stderr. Report it as a failed scan, not as an API change.

3. Summarize for the reader:

   - Exit 0: say that the snapshot is current.
   - Exit 1: count the added, removed and changed symbols, name the notable ones, and say which rows of `docs/parity/PARITY.md` need a new status (`covered | partial | planned | excluded`). Suggest one issue per gap.
   - Exit 2: quote the `error:` line and stop.

Do not edit any file. The `parity-scout` role owns `docs/parity/**` and the snapshot.
