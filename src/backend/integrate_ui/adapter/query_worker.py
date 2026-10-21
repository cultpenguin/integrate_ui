"""Worker process: ONE probability query of the library on a POST file (`integrate_query.query`, AGENT.md rules 1, 9).

Run as `python -m integrate_ui.adapter.query_worker <private dir>` by `jobs/registry.py`, with the POST file's folder
as the working directory (the library opens the PRIOR named in the POST attribute `f5_prior` relative to it; the
parent has checked that it is a regular file inside the project). The parent supplies a scrubbed environment.

- Input: `<private dir>/spec.json` = `{"post": "<file name in the working directory>", "query": {"constraints": [...]}}`,
  validated again here with the same pydantic model as the route.
- The library loops over the soundings with its own `tqdm` (`integrate_query.tqdm`): that name is replaced by a
  pass-through iterator that writes `progress.json` (`{"done", "total"}`, atomically, at most 5 times a second). The
  library's computation is untouched.
- Output: `P.npy` (float64, one probability per sounding) and, last, `meta.json` (`n`, `mean`, `n_above_half`, `min`,
  `max`). Nothing is written to the working directory. No path is ever printed.

Exit status: 0 done, 2 library or input error, 3 out of memory (the parent shows constant texts, never this output).
`integrate` and numpy are imported lazily in `main`, so the parent can import the constants of this module.
"""

import json
import os
import sys
import time
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

from integrate_ui.jobs.models import QuerySpec

SPEC = "spec.json"
PROGRESS = "progress.json"
RESULT = "P.npy"
META = "meta.json"
EXIT_OK, EXIT_ERROR, EXIT_MEMORY = 0, 2, 3
PROGRESS_INTERVAL = 0.2  # seconds between progress writes


def call_text(spec: QuerySpec) -> str:
    """The exact library call (constant text, no path): shown with every result."""
    return f"integrate_query.query(f_post_h5=<POST>, query_dict={json.dumps(spec.library_query())})"


def _write_json(path: Path, value: object) -> None:
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value))
    os.replace(temp, path)


def _progress_hook(directory: Path) -> Any:
    """A stand-in for `tqdm`: iterates like it, writes the progress file while doing so."""

    class Progress:
        def __init__(self, iterable: Iterable[Any], *args: Any, **kwargs: Any) -> None:
            self._items = iterable
            self._total = int(kwargs.get("total") or len(iterable))  # type: ignore[arg-type]

        def __iter__(self) -> Iterator[Any]:
            done, last = 0, 0.0
            _write_json(directory / PROGRESS, {"done": 0, "total": self._total})
            for item in self._items:
                yield item
                done += 1
                now = time.monotonic()
                if now - last >= PROGRESS_INTERVAL:
                    _write_json(directory / PROGRESS, {"done": done, "total": self._total})
                    last = now
            _write_json(directory / PROGRESS, {"done": done, "total": self._total})

    return Progress


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: query_worker <private dir>", file=sys.stderr)
        return EXIT_ERROR
    directory = Path(argv[0])
    try:
        raw = json.loads((directory / SPEC).read_text())
        spec = QuerySpec.model_validate(raw["query"])
        post = str(raw["post"])
        if not post or "/" in post or "\\" in post or "\x00" in post:
            raise ValueError("bad file name")
        import numpy as np
        from integrate import integrate_query

        integrate_query.tqdm = _progress_hook(directory)
        P, _ = integrate_query.query(post, spec.library_query())
        if P is None:
            raise ValueError("the library returned no result")
        P = np.asarray(P, dtype=np.float64)
        if P.ndim != 1 or not np.all(np.isfinite(P)):
            raise ValueError("the library returned an unexpected result")
        np.save(directory / "P.tmp.npy", P)
        os.replace(directory / "P.tmp.npy", directory / RESULT)
        _write_json(
            directory / META,
            {
                "n": int(P.size),
                "mean": float(P.mean()),
                "n_above_half": int((P > 0.5).sum()),
                "min": float(P.min()),
                "max": float(P.max()),
            },
        )
    except MemoryError:
        print("MemoryError", file=sys.stderr)
        return EXIT_MEMORY
    except BaseException as exc:  # noqa: BLE001 - the parent only needs "failed"; the last output line is logged
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return EXIT_ERROR
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
