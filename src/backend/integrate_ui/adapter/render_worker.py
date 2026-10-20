"""Worker process: render ONE library figure of an HDF5 file to a PNG (Tier 1, AGENT.md rule 2).

Run as `python -m integrate_ui.adapter.render_worker <kind> <abs file> <out.png> <project root>` by
`adapter/render.py` (kind is `PRIOR`, `DATA` or `POST`). The parent supplies a scrubbed environment (`MPLBACKEND=Agg`,
a private `MPLCONFIGDIR`) and a private working directory; this process never opens a window.

- The figure is made by the library's own plot function with its default arguments plus `hardcopy=False` (several
  library plots save a PNG next to the input by default, and none may write into the project). The first figure the
  call opens is saved; the others are dropped.
- The library puts the path it is given into some titles (`plot_prior_stats` does). So it is given the bare file
  name of a symlink in the private working directory, never the real path: the PNG shows no folder names.
- Size stays small: `dpi` is 100 unless the figure is bigger than `MAX_PIXELS` on its long side.
- POST: `plot_T_EV` (temperature map; read-only, needs the DATA file's geometry). `plot_post_stats` and
  `plot_profile` are not used: they need the posterior statistics groups and otherwise make the library compute and
  WRITE them into the POST file, which a figure route must never do.
- A POST file names its DATA (and PRIOR) file in the root attribute `f5_data` (`f5_prior`), as a path relative to the
  working directory of whoever made it. Here a relative reference is read relative to the POST file's folder: a
  symlink is laid at the same relative spot below the (nested) private working directory, so the library finds the
  file without any change of its code. The referenced DATA file must be a regular file inside the project root;
  anything else fails the render (a crafted POST cannot make the figure show a file outside the project).

Exit status: 0 figure written, 2 anything else (the parent shows a constant message and logs the last output line).
`integrate` and matplotlib are imported lazily in `main`, so the parent can import the constants of this module.
"""

import os
import sys
from pathlib import Path
from typing import Any

MAX_PIXELS = 1400
DPI = 100
# Up to this many `..` in a relative reference stay inside the private directory.
WORK_DEPTH = 4

# (library call as shown to the user, function that makes the figure). The text is constant and carries no path.
KINDS = ("PRIOR", "DATA", "POST")
CALLS: dict[str, str] = {
    "PRIOR": "integrate_plot.plot_prior_stats(f_prior_h5=<file>, hardcopy=False); first figure, PNG at dpi<=100",
    "DATA": "integrate_plot.plot_data(f_data_h5=<file>, hardcopy=False); first figure, PNG at dpi<=100",
    "POST": "integrate_plot.plot_T_EV(f_post_h5=<file>, hardcopy=False); first figure, PNG at dpi<=100",
}


class RenderError(Exception):
    pass


def _inside(path: Path, base: Path) -> bool:
    return path == base or base in path.parents


def _attribute_text(value: Any) -> str:
    if isinstance(value, bytes):
        value = value.decode("utf-8")
    if not isinstance(value, str) or not value or "\x00" in value:
        raise RenderError("bad reference")
    return value


def link_references(post: Path, root: Path, cwd: Path) -> None:
    """Lay the symlinks that make the references of a POST file resolve from `cwd` (see the module docstring)."""
    import h5py

    with h5py.File(post, "r") as handle:
        references = [
            _attribute_text(handle.attrs["f5_data"])
        ]  # `plot_T_EV` reads only the DATA file
    real_root = Path(os.path.realpath(root))
    for reference in references:
        absolute = os.path.isabs(reference)
        wanted = Path(reference) if absolute else post.parent / reference
        target = Path(os.path.realpath(os.path.normpath(wanted)))
        if not _inside(target, real_root) or not target.is_file():
            raise RenderError("reference outside the project or missing")
        if absolute:
            continue
        link = Path(os.path.normpath(cwd / reference))
        if not _inside(link, cwd.parents[WORK_DEPTH - 1]):
            raise RenderError("reference leaves the working directory")
        link.parent.mkdir(parents=True, exist_ok=True)
        if not link.is_symlink() and not link.exists():
            os.symlink(target, link)


def _draw(kind: str, file: str) -> None:
    """Call the library with `file` (a bare name in the working directory)."""
    from integrate import integrate_plot

    if kind == "PRIOR":
        integrate_plot.plot_prior_stats(file, hardcopy=False)
    elif kind == "DATA":
        integrate_plot.plot_data(file, hardcopy=False)
    elif kind == "POST":
        integrate_plot.plot_T_EV(file, hardcopy=False)
    else:
        raise RenderError("unknown kind")


def main(argv: list[str]) -> int:
    if len(argv) != 4 or argv[0] not in KINDS:
        print(
            "usage: render_worker <PRIOR|DATA|POST> <file> <out.png> <project root>",
            file=sys.stderr,
        )
        return 2
    kind, file, out, root = argv
    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        if kind == "POST":
            link_references(Path(file), Path(root), Path.cwd())
        name = Path(file).name
        os.symlink(file, Path.cwd() / name)
        _draw(kind, name)
        numbers = plt.get_fignums()
        if not numbers:
            raise RenderError("the library drew no figure")
        figure = plt.figure(numbers[0])
        width, height = figure.get_size_inches()
        dpi = min(DPI, MAX_PIXELS / max(width, height, 1e-6))
        figure.savefig(out, dpi=max(dpi, 20), format="png", bbox_inches="tight")
    except BaseException as exc:  # noqa: BLE001 - the parent only needs "failed"; the last output line is logged
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
