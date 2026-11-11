"""The cost estimate of an `integrate_rejection` run (AGENT.md rule 9; design §6; inventory §5).

Model (no preview), from the inventory's measurements on one 16-core Linux machine (`nr` 1000, 38 values):
`t = t_load + a × N_use × n × n_values / 38 + t_stats`, with
- `a` per (realization × sounding): numpy serial 0.19 µs; numpy parallel `a ÷ (0.55 × Ncpu)` to `a ÷ (0.35 × Ncpu)`
  (measured 0.044 to 0.065 µs on 8 workers); jax on a CPU 0.053 to 0.059 µs; jax on a GPU about 0.0002 µs (the
  example POST: 155,820 soundings × 1,000,000 realizations in 22 s);
- `t_load` = interpreter and library start (2 s) + the PRIOR data of the used types read whole at 400 MB/s (`N_use`
  does not lower it, R-U22) + 1 s of jax compilation;
- `t_stats` = 0.3 ms per sounding at `nr` 1000 (scaled with `nr`).
A range `[0.6, 2.5] ×` the model. With a done preview of the same inputs, `N_use`, `nr` and backend the load time and
the serial per-sounding rate are the preview's own (`phase_seconds`), the range `[1, 1.5] ×`, and the file size is the
preview file's (it has a row for every sounding, like the run's).

Memory: 150 MB + 2 × the used prior data (the shared-memory copy) + the largest model (the statistics read it whole) +
the statistics' batches (`cores × 64 × nr × nm × 16 B`); jax adds 6 × the prior data. File: `Ndp × nr × 8 B` (`/i_use`)
+ `Ndp ×` the statistics (6 float32 per model value). Refusals and the confirm flag as `modules/cost.py`. No
`integrate` import.
"""

from dataclasses import dataclass
from pathlib import Path

from integrate_ui.jobs.models import ModuleEstimate
from integrate_ui.modules.cost import (
    CONFIRM_BYTES,
    CONFIRM_SECONDS,
    DISK_MARGIN,
    MARGIN,
    available_memory,
    free_disk,
)
from integrate_ui.modules.inversion_rejection import InversionInputs, RejectionCall, cores

A_SERIAL = 0.19e-6
PARALLEL_EFFICIENCY = (0.55, 0.35)  # best, worst
A_JAX = {"cpu": (0.053e-6, 0.059e-6), "gpu": (0.0002e-6, 0.0004e-6)}
REFERENCE_VALUES = 38
START_SECONDS = 2.0
JAX_COMPILE = 1.0
LOAD_RATE = 400e6  # bytes per second
STATS_PER_SOUNDING = 0.3e-3  # seconds at nr 1000
BASE_MEMORY = 150 * 1024 * 1024
STATS_BATCH = 64
PREVIEW_MARGIN = (1.0, 1.5)


@dataclass(frozen=True)
class PreviewTiming:
    """What a done preview of the same inputs measured."""

    n: int  # soundings of the preview
    library_seconds: float
    phase_seconds: dict[str, float]
    file_bytes: int
    device: str | None


def _rates(call: RejectionCall, device: str | None) -> tuple[float, float]:
    """Seconds per (realization × sounding) at 38 values: (best, worst)."""
    if call.backend == "jax":
        return A_JAX.get(device or "cpu", A_JAX["cpu"])
    if call.parallel and call.ncpu and call.ncpu > 1:
        return (
            A_SERIAL / (PARALLEL_EFFICIENCY[0] * call.ncpu),
            A_SERIAL / (PARALLEL_EFFICIENCY[1] * call.ncpu),
        )
    return A_SERIAL, A_SERIAL


def _speedup(call: RejectionCall) -> tuple[float, float]:
    if call.backend == "numpy" and call.parallel and call.ncpu and call.ncpu > 1:
        return PARALLEL_EFFICIENCY[0] * call.ncpu, PARALLEL_EFFICIENCY[1] * call.ncpu
    return 1.0, 1.0


def estimate(
    call: RejectionCall,
    inputs: InversionInputs,
    root: Path | None,
    preview: PreviewTiming | None = None,
) -> ModuleEstimate:
    used = [t for t in inputs.data_types if t.id in call.id_use]
    n_values = sum(t.n_values for t in used) or 1
    nr = int(call.library_kwargs().get("nr", 1000))
    n = call.n
    work = call.n_use * n * n_values / REFERENCE_VALUES
    stats = n * STATS_PER_SOUNDING * nr / 1000
    device = preview.device if preview is not None else None
    phases = preview.phase_seconds if preview is not None else {}
    if preview is not None and "sampling" in phases and "saving" in phases:
        load = START_SECONDS + phases["sampling"]
        per = max(0.0, phases["saving"] - phases["sampling"]) / max(1, preview.n - 1)
        stats_fixed = max(0.0, preview.library_seconds - phases.get("post_processing", 0.0))
        fast, slow = _speedup(call)
        low = load + n * per / fast + stats_fixed + stats
        high = (load + n * per / slow + stats_fixed + stats) * PREVIEW_MARGIN[1]
        basis = "preview"
    else:
        load = START_SECONDS + inputs.prior_data_bytes / LOAD_RATE
        if call.backend == "jax":
            load += JAX_COMPILE
        best, worst = _rates(call, device)
        low = (load + work * best + stats) * MARGIN[0]
        high = (load + work * worst + stats) * MARGIN[1]
        basis = "model"
    n_models = max(1, len(inputs.prior_models))
    file_bytes = int(
        inputs.n_soundings * nr * 8
        + inputs.n_soundings * n_models * inputs.prior_model_width * 6 * 4
    )
    if preview is not None and preview.file_bytes > 0:
        file_bytes = preview.file_bytes
    memory = (
        BASE_MEMORY
        + 2 * inputs.prior_data_bytes
        + inputs.prior_model_bytes
        + cores() * STATS_BATCH * nr * max(1, inputs.prior_model_width) * 16
    )
    if call.backend == "jax":
        memory += 6 * inputs.prior_data_bytes
    disk = free_disk(root) if root is not None else None
    avail = available_memory()
    refused = None
    if disk is not None and file_bytes * DISK_MARGIN > disk:
        refused = "disk"
    elif avail is not None and memory > avail:
        refused = "memory"
    return ModuleEstimate(
        n=n,
        unit="soundings",
        backend=call.backend,
        device=device,
        ncpu=call.ncpu,
        repeatable=call.repeatable,
        seconds_min=round(low, 3),
        seconds_max=round(max(high, low), 3),
        file_bytes=file_bytes,
        memory_bytes=int(memory),
        free_disk_bytes=disk,
        available_memory_bytes=avail,
        refused=refused,
        confirm=high > CONFIRM_SECONDS or file_bytes > CONFIRM_BYTES,
        basis=basis,  # type: ignore[arg-type]
        preview_n=preview.n if preview is not None else None,
    )
