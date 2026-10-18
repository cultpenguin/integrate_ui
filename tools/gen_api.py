"""OpenAPI snapshot for the contract pipeline (AGENT.md rule 4).

The backend's pydantic models are the single source of truth. This script writes the FastAPI
OpenAPI document to ``src/web/openapi.json``; ``npm --prefix src/web run gen:api`` turns that file
into the generated TypeScript types (``src/web/src/api/generated/schema.d.ts``). Neither generated
file is ever edited by hand. The output is deterministic (sorted keys, fixed indent, trailing
newline), and the ``integrate`` library is never imported: only ``integrate_ui.api.app`` is.

Usage: ``python tools/gen_api.py [--out PATH] [--check]``
Exit codes: 0 written (or up to date with ``--check``), 1 ``--check`` found the file missing or
different (the file is never modified by ``--check``).
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from integrate_ui.api.app import create_app

REPO = Path(__file__).resolve().parents[1]
DEFAULT_OUT = REPO / "src" / "web" / "openapi.json"


def render_openapi() -> str:
    """The OpenAPI document as deterministic JSON text."""
    return json.dumps(create_app().openapi(), indent=2, sort_keys=True) + "\n"


def dump_openapi(out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(render_openapi().encode("utf-8"))


def _display(path: Path) -> str:
    try:
        return path.resolve().relative_to(REPO).as_posix()
    except ValueError:
        return str(path)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--out",
        type=Path,
        default=DEFAULT_OUT,
        help="snapshot path (default: src/web/openapi.json)",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="exit 1 if the snapshot is missing or differs; never writes",
    )
    args = parser.parse_args(argv)

    if args.check:
        expected = render_openapi().encode("utf-8")
        if args.out.is_file() and args.out.read_bytes() == expected:
            return 0
        print(
            f"{_display(args.out)} is out of date; run: uv run python tools/gen_api.py",
            file=sys.stderr,
        )
        return 1

    dump_openapi(args.out)
    print(f"wrote {_display(args.out)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
