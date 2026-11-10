"""The cost estimate of a module run (AGENT.md rule 9; `docs/design/module-form.md` §5).

Per-realization costs measured by parity-scout (inventory `docs/parity/modules/prior-generic.md` §5, N = 100,000,
default parameters, one 16-core Linux machine, gzip level 1): seconds, file bytes and worker memory per realization,
at the reference grid size `nz_ref` of those defaults. Here they are scaled linearly in N and in the grid size
`nz = ceil(z_max / dz) + 1` (the /M1 width), plus a fixed start-up (interpreter, library import, scipy for the
smooth copula). A range `[0.6, 2.5] x` the model. With a done preview of the same values the FILE size is
extrapolated from the preview's bytes per realization instead (it sees compression and the sparse width).

Refusals: `disk` when about 1.2 x the file does not fit the free space of the project's file system, `memory` when the
model's memory exceeds the available memory (Linux `MemAvailable`; unknown elsewhere: never refused). Confirm above
10 s or 1 GB. No `integrate` import.
"""

import math
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from integrate_ui.jobs.models import ModuleEstimate

START_SECONDS = 1.5
MARGIN = (0.6, 2.5)
BASE_MEMORY = 115 * 1024 * 1024
DISK_MARGIN = 1.2
CONFIRM_SECONDS = 10.0
CONFIRM_BYTES = 1_000_000_000


@dataclass(frozen=True)
class Unit:
    seconds: float  # per realization
    file_bytes: float  # per realization at nz_ref
    memory_bytes: float  # per realization at nz_ref
    nz_ref: int


# inventory §5, last column and the N = 100,000 column (file / N, extra RSS / N)
UNITS = {
    "prior_model_layered": Unit(30.5e-6, 180.0, 1030.0, 91),
    "prior_model_smooth": Unit(38.7e-6, 311.0, 4030.0, 101),  # the slower copula branch
    "prior_model_blocky": Unit(25.6e-6, 258.0, 3230.0, 101),
    "prior_model_sharp": Unit(58.2e-6, 158.0, 2450.0, 101),
}


def grid_size(params: dict[str, Any]) -> int:
    z_max, dz = float(params.get("z_max", 90)), float(params.get("dz", 1))
    return max(2, math.ceil(z_max / dz) + 1)


def available_memory() -> int | None:
    """`MemAvailable` of `/proc/meminfo` in bytes (Linux); None elsewhere or when unreadable."""
    if not sys.platform.startswith("linux"):
        return None
    try:
        with open("/proc/meminfo", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        return None
    return None


def free_disk(root: Path) -> int | None:
    try:
        return shutil.disk_usage(root).free
    except OSError:
        return None


@dataclass(frozen=True)
class PreviewCost:
    n: int
    file_bytes: int


def estimate(
    module_id: str,
    n: int,
    params: dict[str, Any],
    root: Path | None,
    preview: PreviewCost | None = None,
) -> ModuleEstimate:
    unit = UNITS[module_id]
    scale = grid_size(params) / unit.nz_ref
    model_seconds = START_SECONDS + n * unit.seconds * max(1.0, scale)
    file_bytes = int(n * unit.file_bytes * scale)
    if preview is not None and preview.n > 0:
        file_bytes = int(preview.file_bytes / preview.n * n)
    memory = int(BASE_MEMORY + n * unit.memory_bytes * scale)
    disk = free_disk(root) if root is not None else None
    avail = available_memory()
    refused = None
    if disk is not None and file_bytes * DISK_MARGIN > disk:
        refused = "disk"
    elif avail is not None and memory > avail:
        refused = "memory"
    seconds_max = model_seconds * MARGIN[1]
    return ModuleEstimate(
        n=n,
        seconds_min=round(model_seconds * MARGIN[0], 3),
        seconds_max=round(seconds_max, 3),
        file_bytes=file_bytes,
        memory_bytes=memory,
        free_disk_bytes=disk,
        available_memory_bytes=avail,
        refused=refused,
        confirm=seconds_max > CONFIRM_SECONDS or file_bytes > CONFIRM_BYTES,
        basis="preview" if preview is not None else "model",
        preview_n=preview.n if preview is not None else None,
    )
