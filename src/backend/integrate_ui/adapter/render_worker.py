"""Worker process: render ONE library figure of an HDF5 file to a PNG (Tier 1, AGENT.md rule 2).

Run as `python -m integrate_ui.adapter.render_worker <kind> <abs file> <out.png> <project root> [selector]` by
`adapter/render.py` (kind is `PRIOR`, `DATA` or `POST`; selector is `im=<1..99>` for PRIOR, which `/M{im}` the library
plots, or for DATA `Dkey=D<1..999>` (which `/D{i}`) and/or `sounding=<0..10000000>` (a window of soundings, see
`HALF_WINDOW`), joined by a comma; all are validated again here). The parent supplies a scrubbed environment (`MPLBACKEND=Agg`,
a private `MPLCONFIGDIR`) and a private working directory; this process never opens a window.

- The figure is made by the library's own plot function with its default arguments plus `hardcopy=False` (several
  library plots save a PNG next to the input by default, and none may write into the project). The first figure the
  call opens is saved; the others are dropped.
- The library puts the path it is given into some titles (`plot_prior_stats` does). So it is given the bare file
  name of a symlink in the private working directory, never the real path: the PNG shows no folder names.
- Size stays small: `dpi` is 100 unless the figure is bigger than `MAX_PIXELS` on its long side.
- POST: `plot_T_EV` (temperature map; read-only, needs the DATA file's geometry). `plot_post_stats` and
  `plot_profile` are not used for project files: they need the posterior statistics groups and otherwise make the
  library compute and WRITE them into the POST file, which a figure route must never do.
- POST_FIT / POST_STATS (an `integrate_rejection` preview file only, which has its statistics):
  `plot_data_prior_post(f_post_h5, i_plot=<sounding>, id=<data id>)` and `plot_post_stats(f_post_h5,
  i_plot=<sounding>, im=<model>)`, both with `hardcopy=False`; the DATA and the PRIOR the file names are linked.
- A POST file names its DATA (and PRIOR) file in the root attribute `f5_data` (`f5_prior`), as a path relative to the
  working directory of whoever made it. Here a relative reference is read relative to the POST file's folder: a
  symlink is laid at the same relative spot below the (nested) private working directory, so the library finds the
  file without any change of its code. The referenced DATA file must be a regular file inside the project root;
  anything else fails the render (a crafted POST cannot make the figure show a file outside the project).

Exit status: 0 figure written, 2 anything else (the parent shows a constant message and logs the last output line).
`integrate` and matplotlib are imported lazily in `main`, so the parent can import the constants of this module.
"""

import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

MAX_PIXELS = 1400
DPI = 100
# Up to this many `..` in a relative reference stay inside the private directory.
WORK_DEPTH = 4

KINDS = ("PRIOR", "DATA", "POST", "POST_FIT", "POST_STATS")
# Optional selectors: the only values that ever reach the library call. They arrive as ONE argv value, `name=value`
# pairs joined by commas. `im` is the library's own 1-based model number (`Mkey = 'M%d' % im`), so im=1 is /M1;
# `Dkey` names the data group; `sounding` is a 0-based index into the sounding axis N of /D{i}/d_obs.
# The library's `plot_data` has no single-sounding view (a single `i_plot` index draws empty panels), so
# `sounding` becomes a window of soundings around it: `i_plot=range(max(0, s-HALF_WINDOW), min(N, s+HALF_WINDOW+1))`.
HALF_WINDOW = 25
MAX_SOUNDING = 10_000_000
_SOUNDING = re.compile(r"(0|[1-9][0-9]{0,7})")
_IM = re.compile(r"[1-9][0-9]?")
SELECTORS: dict[str, dict[str, re.Pattern[str]]] = {
    "PRIOR": {"im": _IM},
    "DATA": {"Dkey": re.compile(r"D[0-9]{1,3}"), "sounding": _SOUNDING},
    "POST_FIT": {"id": re.compile(r"[1-9][0-9]{0,2}"), "sounding": _SOUNDING},
    "POST_STATS": {"im": _IM, "sounding": _SOUNDING},
}
_ORDER = ("im", "Dkey", "id", "sounding")
# which attributes of a POST file name files the figure reads
REFERENCES = {
    "POST": ("f5_data",),
    "POST_FIT": ("f5_data", "f5_prior"),
    "POST_STATS": ("f5_prior",),
}


@dataclass(frozen=True)
class SoundingWindow:
    """The `i_plot` of `plot_data` for one sounding: a window of soundings in the `d_obs` of group `data_key`."""

    sounding: int
    data_key: str = "D1"

    def source(self) -> str:
        """Python source of the window, with `N` the sounding count of `/{data_key}/d_obs`."""
        s = self.sounding
        return f"range(max(0, {s}-{HALF_WINDOW}), min(N, {s}+{HALF_WINDOW + 1}))"

    def resolve(self, count: int) -> list[int]:
        """The window for a file with `count` soundings; RenderError if the sounding is not in it."""
        if self.sounding >= count:
            raise RenderError("sounding out of range")
        window = list(
            range(max(0, self.sounding - HALF_WINDOW), min(count, self.sounding + HALF_WINDOW + 1))
        )
        if len(window) < 2:  # the library draws empty panels for one index
            raise RenderError("too few soundings")
        return window


@dataclass(frozen=True)
class CallSpec:
    """THE library figure call: used by the worker (to call) and the `X-Library-Call` header."""

    function: str  # in `integrate.integrate_plot`
    file_argument: str  # the library's name of the first parameter (text only; the file is passed positionally)
    kwargs: tuple[tuple[str, int | str | bool | SoundingWindow], ...]

    def text(self) -> str:
        """The constant `X-Library-Call` text (no path)."""
        parts = [f"{self.file_argument}=<file>"]
        for name, value in self.kwargs:
            shown = value.source() if isinstance(value, SoundingWindow) else value
            parts.append(f"{name}={shown}")
        return f"integrate_plot.{self.function}({', '.join(parts)}); first figure, PNG at dpi<=100"


_FUNCTIONS = {
    "PRIOR": ("plot_prior_stats", "f_prior_h5"),
    "DATA": ("plot_data", "f_data_h5"),
    "POST": ("plot_T_EV", "f_post_h5"),
    "POST_FIT": ("plot_data_prior_post", "f_post_h5"),
    "POST_STATS": ("plot_post_stats", "f_post_h5"),
}


def call_spec(kind: str, selector: str | None) -> CallSpec:
    """The library call of `kind` with the validated selectors; RenderError if the selector is not valid."""
    if kind not in _FUNCTIONS:
        raise RenderError("unknown kind")
    function, argument = _FUNCTIONS[kind]
    chosen = parse_selector(kind, selector)
    kwargs: list[tuple[str, int | str | bool | SoundingWindow]] = []
    if kind in ("POST_FIT", "POST_STATS"):
        if "sounding" not in chosen:
            raise RenderError("a sounding is required")
        kwargs.append(("i_plot", int(chosen["sounding"])))
        if "id" in chosen:
            kwargs.append(("id", int(chosen["id"])))
        if "im" in chosen:
            kwargs.append(("im", int(chosen["im"])))
        kwargs.append(("hardcopy", False))
        return CallSpec(function, argument, tuple(kwargs))
    if "im" in chosen:
        kwargs.append(("im", int(chosen["im"])))
    if "Dkey" in chosen:
        kwargs.append(("Dkey", chosen["Dkey"]))
    if "sounding" in chosen:
        kwargs.append(("i_plot", SoundingWindow(int(chosen["sounding"]), chosen.get("Dkey", "D1"))))
    kwargs.append(("hardcopy", False))
    return CallSpec(function, argument, tuple(kwargs))


def call_text(kind: str, selector: str | None) -> str:
    """The constant `X-Library-Call` text, with the validated selectors (`im=2`, `Dkey=D2`, `i_plot=...`) inserted."""
    return call_spec(kind, selector).text()


def parse_selector(kind: str, selector: str | None) -> dict[str, str]:
    """The validated `{parameter: value}` of a selector argument (empty for none); RenderError if it is not valid."""
    if not selector:
        return {}
    allowed = SELECTORS.get(kind, {})
    chosen: dict[str, str] = {}
    for pair in selector.split(","):
        name, _, value = pair.partition("=")
        pattern = allowed.get(name)
        if pattern is None or name in chosen or not pattern.fullmatch(value):
            raise RenderError("bad selector")
        chosen[name] = value
    if int(chosen.get("sounding", 0)) > MAX_SOUNDING:
        raise RenderError("bad selector")
    return chosen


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


def link_references(
    post: Path, root: Path, cwd: Path, names: tuple[str, ...] = ("f5_data",)
) -> None:
    """Lay the symlinks that make the references of a POST file resolve from `cwd` (see the module docstring);
    `names`: the attributes the figure reads (`plot_T_EV`: only the DATA file)."""
    import h5py

    with h5py.File(post, "r") as handle:
        references = [_attribute_text(handle.attrs[name]) for name in names]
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


def _draw(kind: str, file: str, selector: dict[str, str] | None = None) -> None:
    """Call the library with `file` (a bare name in the working directory), exactly as `call_spec` says."""
    from integrate import integrate_plot

    spec = call_spec(kind, ",".join(f"{k}={v}" for k, v in (selector or {}).items()) or None)
    kwargs: dict[str, Any] = {}
    for name, value in spec.kwargs:
        if isinstance(value, SoundingWindow):
            import h5py

            with h5py.File(file, "r") as handle:
                count = int(handle[value.data_key]["d_obs"].shape[0])
            kwargs[name] = value.resolve(count)
        else:
            kwargs[name] = value
    getattr(integrate_plot, spec.function)(file, **kwargs)


CALLS: dict[str, str] = {kind: call_text(kind, None) for kind in ("PRIOR", "DATA", "POST")}


def main(argv: list[str]) -> int:
    if len(argv) not in (4, 5) or argv[0] not in KINDS:
        print(
            "usage: render_worker <PRIOR|DATA|POST> <file> <out.png> <project root> [selector]",
            file=sys.stderr,
        )
        return 2
    kind, file, out, root = argv[:4]
    try:
        selector = parse_selector(kind, argv[4] if len(argv) == 5 else None)
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        if kind in REFERENCES:
            link_references(Path(file), Path(root), Path.cwd(), REFERENCES[kind])
        name = Path(file).name
        os.symlink(file, Path.cwd() / name)
        _draw(kind, name, selector)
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
