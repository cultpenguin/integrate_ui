"""THE library call of a module run, built once on the server (ADR-0014 "Copy as Python").

`prepare(module_id, params, output)` checks the values with the spec (`spec.check_params`) and the output name, and
returns a `ModuleCall`: the library keyword arguments (only keys of the spec, `x-app` fields removed, schema order),
the seed and the output file name. From that one object come

- `call_line()`: `integrate.<fn>(k=v, ..., f_prior_h5='<name>')` (Python literals, `repr`);
- `python()`: the "Copy as Python" text: `import numpy as np`, `import integrate`, `np.random.seed(<seed>)`, the
  call line. The same text is the `call` of the provenance attribute in the written file;
- `library_kwargs()`: what the worker passes to the library (it adds `f_prior_h5` = its staging path, `showInfo=-1`
  and its `progress_callback`, which change nothing in the output).

Output names (ADR-0010 slug rules, ADR-0014): a plain file name in the project root, letters, digits, `-`, `_`, `.`,
starting with a letter or digit, at most 120 characters; `.h5` is added unless it ends in `.h5` or `.hdf5`. Empty:
`PRIOR_<generator>_N<N>.h5`. When the name is taken the writer appends `_2`, `_3`, ... (`free_name`).
"""

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from integrate_ui.modules import get_module
from integrate_ui.modules.prior_generic import SHORT_NAMES
from integrate_ui.modules.spec import FieldError, ParamCheck, check_params
from integrate_ui.project.paths import InvalidProjectPath, validate_relative_path

OUTPUT_FIELD = "output"
SEED_FIELD = "seed"
OUTPUT_ARGUMENT = "f_prior_h5"
MAX_NAME = 120
MAX_SUFFIX = 999
NAME_RULE = "Use a plain file name (letters, digits, - _ .)."
_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
_SUFFIXES = (".h5", ".hdf5")
TEMP = "<temp>"


def output_name(text: str) -> str | None:
    """The file name for the user's `text` (`.h5` added), or `None` when it breaks the name rules."""
    if not isinstance(text, str) or len(text) > MAX_NAME or not _NAME.fullmatch(text):
        return None
    name = text if text.lower().endswith(_SUFFIXES) else f"{text}.h5"
    try:
        segments = validate_relative_path(name)  # reserved device names, trailing dots, ...
    except InvalidProjectPath:
        return None
    return name if segments == [name] else None


def default_output(module_id: str, n: int) -> str:
    return f"PRIOR_{SHORT_NAMES[module_id]}_N{n}.h5"


def candidates(name: str) -> list[str]:
    """`name`, then `<stem>_2<suffix>` ... `<stem>_999<suffix>`."""
    stem, dot, suffix = name.rpartition(".")
    return [name, *(f"{stem}_{i}{dot}{suffix}" for i in range(2, MAX_SUFFIX + 1))]


def free_name(root: Path, name: str) -> str | None:
    """The first of `candidates(name)` that names nothing (not even a link) in `root`; `None` when all are taken."""
    for candidate in candidates(name):
        if not os.path.lexists(root / candidate):
            return candidate
    return None


def _literal(value: Any) -> str:
    return repr(value)


@dataclass(frozen=True)
class ModuleCall:
    module_id: str
    function: str
    kwargs: tuple[tuple[str, Any], ...]  # library arguments, schema order, no output argument
    seed: int | None
    output: str  # file name in the project root
    n: int

    def library_kwargs(self) -> dict[str, Any]:
        return dict(self.kwargs)

    def call_line(self, output: str | None = None) -> str:
        """The call with `f_prior_h5` = the output name (or the literal text `output`, e.g. `<temp>`)."""
        parts = [f"{name}={_literal(value)}" for name, value in self.kwargs]
        parts.append(f"{OUTPUT_ARGUMENT}={_literal(self.output) if output is None else output}")
        return f"integrate.{self.function}({', '.join(parts)})"

    def python(self) -> str:
        """The Copy as Python text (= the provenance `call`); a missing seed is drawn at Run (a comment says so)."""
        seed = (
            f"np.random.seed({self.seed})"
            if self.seed is not None
            else "# np.random.seed(<seed>): the seed is drawn when the run starts"
        )
        return f"import numpy as np\nimport integrate\n{seed}\n{self.call_line()}"

    def with_seed(self, seed: int) -> "ModuleCall":
        return ModuleCall(self.module_id, self.function, self.kwargs, seed, self.output, self.n)

    def with_output(self, output: str) -> "ModuleCall":
        return ModuleCall(self.module_id, self.function, self.kwargs, self.seed, output, self.n)


@dataclass(frozen=True)
class Prepared:
    check: ParamCheck
    errors: list[FieldError]
    call: ModuleCall | None  # None when there are errors
    requested_output: str | None  # the checked name the user gave (None: the default is used)


def prepare(
    module_id: str,
    params: Mapping[str, Any],
    output: str | None = None,
    overrides: Mapping[str, Any] | None = None,
) -> Prepared:
    """Check `params` (+ the request's `output`, + server `overrides` such as the preview's N) for `module_id`.

    `UnknownModule` when there is no such module. `output` may also come inside `params` (the form's field); both
    given and different is an error on `output`.
    """
    definition, spec = get_module(module_id)
    values = dict(params)
    extra: list[FieldError] = []
    if output is not None:
        if OUTPUT_FIELD in values and values[OUTPUT_FIELD] != output:
            extra.append(FieldError(field=OUTPUT_FIELD, message=NAME_RULE))
        values[OUTPUT_FIELD] = output
    values.update(overrides or {})
    check = check_params(spec, values)
    errors = [*check.errors, *extra]
    requested: str | None = None
    raw = check.sent.get(OUTPUT_FIELD)
    if raw is not None:
        requested = output_name(raw)
        if requested is None:
            errors.append(FieldError(field=OUTPUT_FIELD, message=NAME_RULE))
    if errors:
        return Prepared(check, errors, None, None)
    app = {name for name, prop in spec.params_schema["properties"].items() if prop.get("x-app")}
    n = int(check.sent["N"])
    call = ModuleCall(
        module_id=module_id,
        function=definition.function,
        kwargs=tuple((k, v) for k, v in check.sent.items() if k not in app),
        seed=check.sent.get(SEED_FIELD),
        output=requested or default_output(module_id, n),
        n=n,
    )
    return Prepared(check, [], call, requested)
