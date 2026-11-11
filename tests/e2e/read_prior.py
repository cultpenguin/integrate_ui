"""Print what the e2e tests check in a PRIOR file the app wrote, as JSON on stdout (owner: qa).

    uv run --no-sync python tests/e2e/read_prior.py PRIOR.h5

`provenance`: the root attribute `integrate_ui_provenance` parsed (null when absent); `models`: shape, dtype and
SHA-256 of the bytes of every `/M*` dataset; `attributes`: the names of the root attributes. Reads with h5py only (no
`integrate` import: AGENT.md rule 3).
"""

import hashlib
import json
import sys

import h5py


def main(path: str) -> None:
    with h5py.File(path, "r") as handle:
        raw = handle.attrs.get("integrate_ui_provenance")
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8")
        models = {
            key: {
                "shape": list(handle[key].shape),
                "dtype": str(handle[key].dtype),
                "sha256": hashlib.sha256(handle[key][...].tobytes()).hexdigest(),
            }
            for key in sorted(handle)
            if key.startswith("M") and isinstance(handle[key], h5py.Dataset)
        }
        out = {
            "provenance": None if raw is None else json.loads(raw),
            "models": models,
            "attributes": sorted(handle.attrs),
        }
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main(sys.argv[1])
