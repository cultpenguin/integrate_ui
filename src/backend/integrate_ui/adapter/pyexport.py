"""The runnable Python behind an inspect, scan or figure action (AGENT.md rule 10). Never imports `integrate`.

The library calls are not written twice: the figure call is the worker's own `CallSpec` (`render_worker.call_spec`,
which also makes the `X-Library-Call` header) and the inspect calls use the adapter's `INFO_KWARGS` and model-name
pattern. The project-relative file name is user data: it only ever enters the script as a `repr()` string literal.
No absolute path is written; the user sets `project_dir`.
"""

from typing import Literal

from pydantic import BaseModel

from integrate_ui.adapter.h5 import _MODEL_NAME, INFO_KWARGS, FileType
from integrate_ui.adapter.render import NoFigure, figure_selector
from integrate_ui.adapter.render_worker import KINDS, CallSpec, SoundingWindow, call_spec

Action = Literal["inspect", "figure", "scan"]

PROJECT_LINE = 'project_dir = "path/to/your/project"  # <- set this to your project folder'
_INFO_ARGS = ", ".join(f"{name}={value!r}" for name, value in INFO_KWARGS.items())
INFO_CALL = f"ig.hdf5_info(f, {_INFO_ARGS})"
PRIOR_CALL = "ig.get_prior_model_info(f, im)"


class NotApplicable(Exception):
    """A path or selector the action does not take."""


class PythonExport(BaseModel):
    """A runnable script and the constant, path-free text of the library call it makes."""

    code: str
    library_call: str


def _file_lines(relative: str) -> list[str]:
    return [PROJECT_LINE, f"f = os.path.join(project_dir, {relative!r})"]


def _inspect(relative: str, file_type: FileType) -> PythonExport:
    lines = [
        "# Metadata of one HDF5 file with the INTEGRATE library (what the app's file inspector shows).",
        "import os",
        "import re",
        "",
        "import integrate as ig",
        "",
        *_file_lines(relative),
        "",
        f"info = {INFO_CALL}",
        'print("file type:", info["file_type"])',
        'print("attributes:", info["attributes"])',
        'print("datasets:", info["datasets"])',
    ]
    call = INFO_CALL
    if file_type == "PRIOR":
        pattern = _MODEL_NAME.pattern
        lines += [
            "",
            "# the parameters of every model /M<i> of a PRIOR file",
            f'models = sorted(int(n[1:]) for n in info["datasets"] if re.fullmatch(r"{pattern}", n))',
            "for im in models:",
            f'    print(f"M{{im}}:", {PRIOR_CALL})',
        ]
        call += "; " + PRIOR_CALL + " per model"
    return PythonExport(
        code="\n".join(lines) + "\n", library_call=call.replace("ig.", "integrate.")
    )


def figure_lines(spec: CallSpec, kind: str) -> list[str]:
    """The script lines that make the figure of `spec` (the call line is `spec`'s, written once)."""
    lines: list[str] = []
    window = next((v for _, v in spec.kwargs if isinstance(v, SoundingWindow)), None)
    if window is not None:
        lines += [
            f"# N: number of soundings in /{window.data_key}/d_obs; the app plots a window of soundings around the chosen one",
            "with h5py.File(f, 'r') as handle:",
            f"    N = int(handle[{window.data_key!r}]['d_obs'].shape[0])",
            "",
        ]
    if kind == "POST":
        lines += [
            "# a POST file names its DATA file in the attribute f5_data, relative to the POST file's folder",
            "with h5py.File(f, 'r') as handle:",
            "    f5_data = handle.attrs['f5_data']",
            "if isinstance(f5_data, bytes):",
            "    f5_data = f5_data.decode('utf-8')",
            "assert os.path.isfile(os.path.join(os.path.dirname(f), f5_data)), 'DATA file not found'",
            "os.chdir(os.path.dirname(f))  # the library opens f5_data relative to the working folder",
            "",
        ]
    args = ", ".join(["f", *(f"{name}={spec.kwarg_source(name)}" for name, _ in spec.kwargs)])
    lines += [f"integrate_plot.{spec.function}({args})", "plt.show()"]
    return lines


def _figure(relative: str, kind: str, selector: str | None) -> PythonExport:
    spec = call_spec(kind, selector)
    needs_h5py = kind == "POST" or any(isinstance(v, SoundingWindow) for _, v in spec.kwargs)
    lines = [
        f"# The INTEGRATE library's own {kind} figure of one file (the app shows the first figure of this call).",
        "import os",
        "",
        *(["import h5py"] if needs_h5py else []),
        "import matplotlib.pyplot as plt",
        "from integrate import integrate_plot",
        "",
        *_file_lines(relative),
        "",
        *figure_lines(spec, kind),
    ]
    return PythonExport(code="\n".join(lines) + "\n", library_call=spec.text())


_SCAN = f"""# Find the HDF5 files of a folder and print the file type the INTEGRATE library gives each.
import os

import integrate as ig

{PROJECT_LINE}

for folder, dirs, names in os.walk(project_dir):  # does not follow folder links
    dirs[:] = sorted(d for d in dirs if not d.startswith("."))  # hidden folders are skipped
    for name in sorted(names):
        path = os.path.join(folder, name)
        if name.startswith(".") or not name.lower().endswith((".h5", ".hdf5")):
            continue
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        try:
            info = ig.hdf5_info(path, {_INFO_ARGS})
            file_type = info["file_type"] if info else "UNKNOWN"
        except Exception:
            file_type = "UNKNOWN"  # not readable as HDF5
        print(file_type, os.path.relpath(path, project_dir).replace(os.sep, "/"))
"""


def build_export(
    action: Action,
    relative: str | None,
    file_type: FileType | None,
    model: int | None = None,
    data_key: str | None = None,
    sounding: int | None = None,
) -> PythonExport:
    """The export of `action`. `relative` is the project-relative file (None for `scan`), `file_type` its library type.

    `model`, `data_key` and `sounding` are the figure selectors (already validated by the route). Raises
    `NotApplicable` for a file or selector the action does not take, `NoFigure` for a type without a figure and
    `FigureFailed` for a selector the file type lacks (as the figure route does).
    """
    chosen = (model, data_key, sounding) != (None, None, None)
    if action == "scan":
        if relative is not None or chosen:
            raise NotApplicable("scan takes no file")
        return PythonExport(
            code=_SCAN,
            library_call=f"{INFO_CALL.replace('ig.', 'integrate.')} for every .h5/.hdf5 file",
        )
    if relative is None or file_type is None:
        raise NotApplicable("a file is required")
    if action == "inspect":
        if chosen:
            raise NotApplicable("inspect takes no selector")
        return _inspect(relative, file_type)
    if file_type not in KINDS:
        raise NoFigure("no figure for this file type")
    return _figure(relative, file_type, figure_selector(file_type, model, data_key, sounding))
