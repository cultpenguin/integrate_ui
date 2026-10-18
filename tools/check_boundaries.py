"""Boundary guard (AGENT.md rules 3 and 7).

* Only ``src/backend/integrate_ui/adapter/`` and the worker entry point may import the upstream
  ``integrate`` library. Checked on product Python code under ``src/`` with ``ast``, so the
  ``integrate_ui`` package is never mistaken for the library.
* Web code under ``src/web/src`` must not hard-code colors or fonts; design tokens are the only
  visual truth. ``styles/tokens.css`` (the generated token sheet) and ``api/generated/``
  (machine-generated client) are exempt. Comments are blanked before scanning (line numbers are
  preserved), so issue references like ``// fixes #123`` are not colors. There is deliberately no
  inline allow marker. Known remaining false positives: a TS private field ``#add``, ``url(#fade)``
  and URL fragments such as ``https://x.y/#abc`` look like hex colors and are flagged.

Usage: ``python tools/check_boundaries.py [ROOT]`` prints ``path:line: rule: message``; exit 1 if any.
"""

from __future__ import annotations

import argparse
import ast
import os
import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path

LIBRARY = "integrate"

# Repo-relative POSIX paths. An entry ending in "/" allows everything beneath that directory.
ALLOWED_INTEGRATE = ("src/backend/integrate_ui/adapter/", "src/backend/integrate_ui/jobs/worker.py")

WEB_SRC = "src/web/src"
WEB_SUFFIXES = (".css", ".ts", ".tsx")
WEB_EXEMPT = ("src/web/src/styles/tokens.css", "src/web/src/api/generated/")

SKIP_DIRS = frozenset({"node_modules", ".venv", "dist", "__pycache__"})

# Valid CSS hex lengths only (3, 4, 6, 8 digits); `#add-btn` and 5/7-digit tokens are not colors.
HEX_COLOR = re.compile(r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-])")
COLOR_FUNCTION = re.compile(r"\b(rgb|rgba|hsl|hsla)\(")
# A font-family declaration whose value does not start with a token reference `var(`.
FONT_FAMILY = re.compile(r"font-family\s*:(?!\s*var\()")

# Comment stripping. String literals are matched first and kept, so a comment marker inside a string
# (a glob like '**/*.ts') cannot open a "comment" that swallows real code. A `//` preceded by `:` is
# not a comment (`https://...` in JSX text). CSS has block comments only.
_STRING = r"""'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`"""
_BLOCK_COMMENT = r"/\*.*?\*/"
_LINE_COMMENT = r"(?<!:)//[^\n]*"
_CSS_TOKENS = re.compile(f"{_STRING}|{_BLOCK_COMMENT}", re.DOTALL)
_TS_TOKENS = re.compile(f"{_STRING}|{_BLOCK_COMMENT}|{_LINE_COMMENT}", re.DOTALL)


@dataclass(frozen=True)
class Violation:
    path: str
    line: int
    rule: str  # "integrate-import" | "hardcoded-color" | "hardcoded-font"
    message: str


def _walk(root: Path, base: str, suffixes: tuple[str, ...]) -> Iterator[tuple[Path, str]]:
    """Yield (file, repo-relative POSIX path) for matching files under root/base, sorted."""
    start = root / base
    for dirpath, dirnames, filenames in os.walk(start):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            if name.endswith(suffixes):
                file = Path(dirpath) / name
                yield file, file.relative_to(root).as_posix()


def _is_under(rel: str, entries: Sequence[str]) -> bool:
    return any(rel.startswith(e) if e.endswith("/") else rel == e for e in entries)


def _is_library(dotted: str | None) -> bool:
    """True for `integrate` and `integrate.x.y`, never for `integrate_ui` or `integrates`."""
    return dotted is not None and dotted.split(".")[0] == LIBRARY


def _constant_str(node: ast.expr | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _dynamic_import_target(call: ast.Call) -> str | None:
    """The constant module name of `importlib.import_module(...)`, `import_module(...)`, `__import__(...)`."""
    func = call.func
    is_import_call = (isinstance(func, ast.Attribute) and func.attr == "import_module") or (
        isinstance(func, ast.Name) and func.id in ("import_module", "__import__")
    )
    if not is_import_call:
        return None
    if call.args:
        return _constant_str(call.args[0])
    for keyword in call.keywords:
        if keyword.arg == "name":
            return _constant_str(keyword.value)
    return None


def _python_violations(file: Path, rel: str) -> list[Violation]:
    tree = ast.parse(file.read_text(encoding="utf-8"), filename=rel)
    found: list[Violation] = []

    def flag(line: int, what: str) -> None:
        message = (
            f"{what}: only {ALLOWED_INTEGRATE[0]} (and the worker entry point) may import "
            f"the `{LIBRARY}` library"
        )
        found.append(Violation(rel, line, "integrate-import", message))

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if _is_library(alias.name):
                    flag(node.lineno, f"`import {alias.name}`")
        elif isinstance(node, ast.ImportFrom):
            # Relative imports (level > 0) resolve inside this package, never to the library.
            if node.level == 0 and _is_library(node.module):
                flag(node.lineno, f"`from {node.module} import ...`")
        elif isinstance(node, ast.Call):
            target = _dynamic_import_target(node)
            if _is_library(target):
                flag(node.lineno, f"dynamic import of `{target}`")
    return found


def _strip_comments(text: str, suffix: str) -> str:
    """Blank out comments, keeping every newline (and column) so line numbers stay correct."""
    tokens = _CSS_TOKENS if suffix == ".css" else _TS_TOKENS

    def blank(match: re.Match[str]) -> str:
        token = match.group(0)
        return re.sub(r"[^\n]", " ", token) if token.startswith("/") else token

    return tokens.sub(blank, text)


def _web_violations(file: Path, rel: str) -> list[Violation]:
    text = _strip_comments(file.read_text(encoding="utf-8"), file.suffix)
    found: list[Violation] = []

    def scan(pattern: re.Pattern[str], rule: str, describe: str) -> None:
        for match in pattern.finditer(text):
            line = text.count("\n", 0, match.start()) + 1
            message = f"{describe} `{match.group(0)}`; use a design token (var(--...))"
            found.append(Violation(rel, line, rule, message))

    scan(HEX_COLOR, "hardcoded-color", "hard-coded hex color")
    scan(COLOR_FUNCTION, "hardcoded-color", "hard-coded color function")
    scan(FONT_FAMILY, "hardcoded-font", "hard-coded font")
    return found


def find_violations(root: Path) -> list[Violation]:
    root = Path(root)
    found: list[Violation] = []
    for file, rel in _walk(root, "src", (".py",)):
        if not _is_under(rel, ALLOWED_INTEGRATE):
            found.extend(_python_violations(file, rel))
    for file, rel in _walk(root, WEB_SRC, WEB_SUFFIXES):
        if not _is_under(rel, WEB_EXEMPT):
            found.extend(_web_violations(file, rel))
    return sorted(found, key=lambda v: (v.path, v.line, v.rule))


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("root", nargs="?", default=".", help="repository root (default: .)")
    args = parser.parse_args(argv)
    violations = find_violations(Path(args.root))
    for v in violations:
        print(f"{v.path}:{v.line}: {v.rule}: {v.message}")
    return 1 if violations else 0


if __name__ == "__main__":
    raise SystemExit(main())
