"""Library functions as forms (`ModuleSpec`, ADR-0006) and the runs that write their files (ADR-0014).

No `integrate` import anywhere in this package: the specs come from the parity inventory, the worker
(`adapter/module_worker.py`) is the only code that calls the library.
"""

import functools

from integrate_ui.modules import inversion_rejection
from integrate_ui.modules.prior_generic import DEFINITIONS
from integrate_ui.modules.spec import Definition, ModuleSpec, build_spec


class UnknownModule(Exception):
    """No module has this id."""


@functools.cache
def _specs() -> dict[str, tuple[Definition, ModuleSpec]]:
    return {d.id: (d, build_spec(d)) for d in (*DEFINITIONS, inversion_rejection.DEFINITION)}


def module_ids() -> list[str]:
    return list(_specs())


def get_module(module_id: str) -> tuple[Definition, ModuleSpec]:
    """The definition and the served spec of `module_id` (`UnknownModule`)."""
    found = _specs().get(module_id)
    if found is None:
        raise UnknownModule("no such module")
    return found
