"""Tests for tools/parity_scan.py: API snapshot, diff and ledger of the upstream library.

The scanned package is a throwaway ``fakelib`` written into ``tmp_path`` (never the real, heavy
``integrate`` library), so the suite stays fast and independent of the sibling checkout.
"""

import inspect
import json
import math
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from integrate_ui.adapter.library import LibraryInfo

from tools import parity_scan
from tools.parity_scan import diff, main, snapshot, write_ledger

REPO = Path(__file__).resolve().parents[2]
PARITY = REPO / "docs" / "parity"

MakeLib = Callable[[dict[str, str]], Path]

PLAIN_LIB = {
    "fakelib/__init__.py": "from .a import f\n",
    "fakelib/a.py": 'def f(x):\n    """Add one."""\n    return x + 1\n',
}


@pytest.fixture
def make_lib(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Write files under tmp_path and make ``fakelib`` importable; forget it afterwards."""

    def _make(files: dict[str, str]) -> Path:
        for relative, text in files.items():
            target = tmp_path / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text, encoding="utf-8")
        monkeypatch.syspath_prepend(str(tmp_path))
        return tmp_path

    yield _make
    for name in [n for n in sys.modules if n == "fakelib" or n.startswith("fakelib.")]:
        del sys.modules[name]


def sym(signature: str = "(x)", kwargs_keys: list[str] | None = None, **extra) -> dict:
    return {
        "kind": "function",
        "signature": signature,
        "kwargs_keys": kwargs_keys or [],
        "aliases": [],
        "doc_first_line": "",
        "source_available": True,
        **extra,
    }


def snap(**symbols: dict) -> dict:
    return {
        "library": {"version": None, "git_sha": None, "status": "unavailable"},
        "symbols": symbols,
        "exports": {},
        "gallery": [],
        "cli": [],
    }


def error_line(capsys: pytest.CaptureFixture[str]) -> str:
    """The one-line ``error: ...`` report on stderr (and no traceback)."""
    err = capsys.readouterr().err
    assert "Traceback" not in err
    lines = err.splitlines()
    assert len(lines) == 1, err
    assert lines[0].startswith("error: "), err
    return lines[0]


LAZY_LIB = {
    "fakelib/__init__.py": (
        "from .a import f\n"
        "def __dir__():\n"
        "    return ['f', 'missing', 'multiline', 'needs_dep', 'needs_extra']\n"
        "def __getattr__(name):\n"
        "    if name == 'needs_extra':\n"
        "        raise ImportError('optional dependency not installed')\n"
        "    if name == 'needs_dep':\n"
        "        import no_such_dependency_xyz\n"
        "    if name == 'multiline':\n"
        "        raise ImportError('first line\\nsecond line')\n"
        "    raise AttributeError(name)\n"
    ),
    "fakelib/a.py": "def f(x):\n    return x\n",
}

EXPLODING_LIB = {
    "fakelib/__init__.py": (
        "from .a import f\n"
        "def __dir__():\n"
        "    return ['f', 'explodes']\n"
        "def __getattr__(name):\n"
        "    raise RuntimeError('boom')\n"
    ),
    "fakelib/a.py": "def f(x):\n    return x\n",
}


# --- snapshot: symbols and exports --------------------------------------------------------------


def test_snapshot_describes_a_function(make_lib: MakeLib):
    make_lib(PLAIN_LIB)

    result = snapshot("fakelib")

    assert result["exports"] == {"f": "fakelib.a.f"}
    assert result["symbols"] == {
        "fakelib.a.f": {
            "kind": "function",
            "signature": "(x)",
            "kwargs_keys": [],
            "aliases": [],
            "doc_first_line": "Add one.",
            "source_available": True,
        }
    }


def test_alias_collapses_to_one_symbol(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": "from .a import f\nfrom .a import f as g\n",
            "fakelib/a.py": "def f(x):\n    return x\n",
        }
    )

    result = snapshot("fakelib")

    assert list(result["symbols"]) == ["fakelib.a.f"]
    assert result["symbols"]["fakelib.a.f"]["aliases"] == ["g"]
    assert result["exports"] == {"f": "fakelib.a.f", "g": "fakelib.a.f"}


def test_alias_without_the_original_name_exported(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": "from .a import f as g\nfrom .a import f as h\n",
            "fakelib/a.py": "def f(x):\n    return x\n",
        }
    )

    result = snapshot("fakelib")

    assert list(result["symbols"]) == ["fakelib.a.f"]
    assert result["symbols"]["fakelib.a.f"]["aliases"] == ["g", "h"]


def test_class_is_a_symbol_and_mines_its_init(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": "from .a import Thing\n",
            "fakelib/a.py": (
                "class Thing:\n"
                '    """A thing.\n\n    Longer text."""\n\n'
                "    def __init__(self, size=1, **options):\n"
                '        self.mode = options.get("mode")\n'
            ),
        }
    )

    result = snapshot("fakelib")["symbols"]["fakelib.a.Thing"]

    assert result["kind"] == "class"
    assert result["signature"] == "(size=1, **options)"
    assert result["kwargs_keys"] == ["mode"]
    assert result["doc_first_line"] == "A thing."
    assert result["source_available"] is True


def test_object_without_source_does_not_crash(make_lib: MakeLib):
    make_lib({"fakelib/__init__.py": "from math import sqrt\n"})

    result = snapshot("fakelib")

    assert result["exports"] == {"sqrt": "math.sqrt"}
    entry = result["symbols"]["math.sqrt"]
    assert entry["source_available"] is False
    assert entry["kwargs_keys"] == []
    assert entry["kind"] == "function"
    assert entry["signature"] == str(inspect.signature(math.sqrt))


def test_function_defined_without_python_source(make_lib: MakeLib):
    # exec-defined code belongs to the package (its __module__ says so) but has no source text.
    make_lib(
        {
            "fakelib/__init__.py": "from .dyn import h\n",
            "fakelib/dyn.py": (
                "namespace = {'__name__': __name__}\n"
                "exec('def h(x, **options):\\n    return options.get(\"beta\")', namespace)\n"
                "h = namespace['h']\n"
            ),
        }
    )

    entry = snapshot("fakelib")["symbols"]["fakelib.dyn.h"]

    assert entry["source_available"] is False
    assert entry["kwargs_keys"] == []
    assert entry["signature"] == "(x, **options)"


def test_unresolvable_lazy_exports_are_skipped_loudly(
    make_lib: MakeLib, capsys: pytest.CaptureFixture[str]
):
    # PEP 562 lazy exports that cannot be resolved (missing optional dependency, or listed by
    # __dir__ but unknown) are left out, each with exactly one stderr line; the rest is intact.
    make_lib(LAZY_LIB)

    result = snapshot("fakelib")

    assert capsys.readouterr().err.splitlines() == [
        "skipped export missing: AttributeError: missing",
        "skipped export multiline: ImportError: first line second line",
        "skipped export needs_dep: ModuleNotFoundError: No module named 'no_such_dependency_xyz'",
        "skipped export needs_extra: ImportError: optional dependency not installed",
    ]
    assert list(result["symbols"]) == ["fakelib.a.f"]
    assert result["exports"] == {"f": "fakelib.a.f"}


def test_other_exception_from_an_export_propagates(make_lib: MakeLib):
    make_lib(EXPLODING_LIB)

    with pytest.raises(RuntimeError, match="boom"):
        snapshot("fakelib")


def test_clean_scan_prints_nothing(make_lib: MakeLib, capsys: pytest.CaptureFixture[str]):
    make_lib(PLAIN_LIB)

    snapshot("fakelib")

    assert capsys.readouterr().err == ""


def test_non_callables_ignored(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": (
                "import os\nfrom . import a\nfrom .a import f, Instance, VALUE, TABLE\n"
            ),
            "fakelib/a.py": (
                "class Callable:\n"
                "    def __call__(self):\n"
                "        return 1\n\n"
                "def f():\n    return 0\n\n"
                "Instance = Callable()\n"
                "VALUE = 3\n"
                "TABLE = {'a': 1}\n"
            ),
        }
    )

    result = snapshot("fakelib")

    assert list(result["symbols"]) == ["fakelib.a.f"]
    assert list(result["exports"]) == ["f"]


def test_underscore_names_ignored(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": "from .a import f, _private, __dunder\n",
            "fakelib/a.py": (
                "def f():\n    return 0\n\n"
                "def _private():\n    return 1\n\n"
                "def __dunder():\n    return 2\n"
            ),
        }
    )

    result = snapshot("fakelib")

    assert list(result["symbols"]) == ["fakelib.a.f"]
    assert list(result["exports"]) == ["f"]


# --- snapshot: **kwargs mining ------------------------------------------------------------------


def test_kwargs_only_function(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": "from .a import f\n",
            "fakelib/a.py": 'def f(**opts):\n    return opts.get("alpha")\n',
        }
    )

    entry = snapshot("fakelib")["symbols"]["fakelib.a.f"]

    assert entry["kwargs_keys"] == ["alpha"]
    assert entry["signature"] == "(**opts)"


def test_kwargs_mining_patterns(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": "from .a import f\n",
            "fakelib/a.py": (
                "def f(x, **kw):\n"
                '    a = kw.get("get_key", 1)\n'
                '    b = kw.pop("pop_key", None)\n'
                '    c = kw["item_key"]\n'
                '    if "in_key" in kw:\n'
                "        pass\n"
                '    if "not_in_key" not in kw:\n'
                "        pass\n"
                '    kw.get("get_key")\n'
                "    name = 'dynamic'\n"
                "    kw.get(name)\n"
                "    other = {}\n"
                '    other.get("other_dict")\n'
                "    kwargs = {}\n"
                '    kwargs.get("local_named_kwargs")\n'
                "    return a, b, c\n"
            ),
        }
    )

    entry = snapshot("fakelib")["symbols"]["fakelib.a.f"]

    # sorted, de-duplicated; the name of the ** parameter comes from the signature (here: kw)
    assert entry["kwargs_keys"] == ["get_key", "in_key", "item_key", "not_in_key", "pop_key"]


def test_no_kwargs_parameter_means_no_kwargs_keys(make_lib: MakeLib):
    make_lib(
        {
            "fakelib/__init__.py": "from .a import f\n",
            "fakelib/a.py": 'def f(x):\n    kwargs = {}\n    return kwargs.get("nope")\n',
        }
    )

    assert snapshot("fakelib")["symbols"]["fakelib.a.f"]["kwargs_keys"] == []


# --- snapshot: library facts, gallery, cli, determinism -----------------------------------------


def test_library_facts_are_unavailable_for_an_unknown_library(make_lib: MakeLib):
    make_lib(PLAIN_LIB)

    assert snapshot("fakelib")["library"] == {
        "version": None,
        "git_sha": None,
        "status": "unavailable",
    }


def test_library_facts_come_from_the_adapter_for_the_real_library(
    make_lib: MakeLib, monkeypatch: pytest.MonkeyPatch
):
    make_lib(PLAIN_LIB)
    info = LibraryInfo(
        status="ok",
        version="1.2.3",
        path="/somewhere/absolute",
        git_sha="a" * 40,
        public_names=1,
        error=None,
    )
    monkeypatch.setattr(parity_scan, "LIBRARY_MODULE", "fakelib")
    monkeypatch.setattr(parity_scan, "library_info", lambda: info)

    result = snapshot("fakelib")

    assert result["library"] == {"version": "1.2.3", "git_sha": "a" * 40, "status": "ok"}
    assert "/somewhere/absolute" not in json.dumps(result)


def test_gallery_listed(make_lib: MakeLib):
    root = make_lib(PLAIN_LIB)
    gallery = root / "examples" / "gallery"
    (gallery / "20_b").mkdir(parents=True)
    (gallery / "10_a").mkdir()
    (gallery / "20_b" / "second.py").write_text("print(2)\n", encoding="utf-8")
    (gallery / "10_a" / "first.py").write_text("print(1)\n", encoding="utf-8")
    (gallery / "10_a" / "notes.md").write_text("not a script\n", encoding="utf-8")
    (gallery / "top.py").write_text("print(0)\n", encoding="utf-8")

    result = snapshot("fakelib")

    assert result["gallery"] == ["10_a/first.py", "20_b/second.py", "top.py"]


def test_cli_scripts_listed_from_pyproject(make_lib: MakeLib):
    root = make_lib(PLAIN_LIB)
    (root / "pyproject.toml").write_text(
        '[project]\nname = "fakelib"\n\n[project.scripts]\n'
        'mid = "fakelib.cli:a"\nzeta = "fakelib.cli:main"\nalpha = "fakelib.cli:other"\n',
        encoding="utf-8",
    )

    assert snapshot("fakelib")["cli"] == ["alpha", "mid", "zeta"]


def test_missing_gallery_and_pyproject_give_empty_lists(make_lib: MakeLib):
    make_lib(PLAIN_LIB)

    result = snapshot("fakelib")

    assert result["gallery"] == []
    assert result["cli"] == []


def test_pyproject_without_scripts_gives_empty_cli(make_lib: MakeLib):
    root = make_lib(PLAIN_LIB)
    (root / "pyproject.toml").write_text('[project]\nname = "fakelib"\n', encoding="utf-8")

    assert snapshot("fakelib")["cli"] == []


def test_snapshot_is_deterministic_and_portable(make_lib: MakeLib, tmp_path: Path):
    root = make_lib(
        {
            "fakelib/__init__.py": "from .a import f, g\n",
            "fakelib/a.py": (
                "def f(x, marker=object()):\n    return x\n\n"
                "def g(**options):\n"
                '    return options.get("b"), options.get("a")\n'
            ),
        }
    )
    (root / "examples" / "gallery").mkdir(parents=True)
    (root / "examples" / "gallery" / "ex.py").write_text("print(1)\n", encoding="utf-8")
    first, second = tmp_path / "one.json", tmp_path / "two.json"

    assert main(["snapshot", "--module", "fakelib", "--out", str(first)]) == 0
    assert main(["snapshot", "--module", "fakelib", "--out", str(second)]) == 0

    text = first.read_text(encoding="utf-8")
    assert first.read_bytes() == second.read_bytes()
    assert text.endswith("}\n")
    assert text == json.dumps(json.loads(text), indent=2, sort_keys=True) + "\n"
    assert str(tmp_path) not in text  # no absolute filesystem paths
    assert not re.search(r"0x[0-9a-fA-F]{4,}", text)  # no memory addresses from default reprs


def test_main_snapshot_reports_what_it_wrote(
    make_lib: MakeLib, tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    make_lib(PLAIN_LIB)
    out = tmp_path / "nested" / "api.json"

    assert main(["snapshot", "--module", "fakelib", "--out", str(out)]) == 0

    assert "1 symbols" in capsys.readouterr().out
    assert json.loads(out.read_text(encoding="utf-8"))["symbols"].keys() == {"fakelib.a.f"}


def test_default_paths_and_module():
    assert parity_scan.DEFAULT_MODULE == "integrate"
    assert parity_scan.DEFAULT_SNAPSHOT == PARITY / "api_snapshot.json"
    assert parity_scan.DEFAULT_LEDGER == PARITY / "PARITY.md"


# --- diff -----------------------------------------------------------------------------------------


def test_diff_added_removed_changed():
    old = snap(
        kept=sym(),
        gone=sym(),
        new_sig=sym("(x)"),
        new_keys=sym(kwargs_keys=["a"]),
        doc_only=sym(doc_first_line="before"),
    )
    new = snap(
        kept=sym(),
        fresh=sym(),
        new_sig=sym("(x, y=1)"),
        new_keys=sym(kwargs_keys=["a", "b"]),
        doc_only=sym(doc_first_line="after"),
    )

    assert diff(old, new) == {
        "added": ["fresh"],
        "removed": ["gone"],
        "changed": ["new_keys", "new_sig"],
    }


def test_diff_of_identical_snapshots_is_empty():
    assert diff(snap(a=sym()), snap(a=sym())) == {"added": [], "removed": [], "changed": []}


def test_main_diff_against_a_snapshot_file(
    make_lib: MakeLib, tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    make_lib(PLAIN_LIB)
    baseline = tmp_path / "baseline.json"
    assert main(["snapshot", "--module", "fakelib", "--out", str(baseline)]) == 0
    capsys.readouterr()

    assert main(["diff", "--module", "fakelib", "--against", str(baseline)]) == 0
    assert "no API changes" in capsys.readouterr().out

    old = json.loads(baseline.read_text(encoding="utf-8"))
    old["symbols"]["fakelib.a.vanished"] = sym()
    old["symbols"]["fakelib.a.f"]["signature"] = "(x, y)"
    baseline.write_text(json.dumps(old), encoding="utf-8")

    assert main(["diff", "--module", "fakelib", "--against", str(baseline)]) == 1
    out = capsys.readouterr().out
    assert "- fakelib.a.vanished" in out
    assert "~ fakelib.a.f" in out


# --- exit-code contract: 0 ok / no changes, 1 only "diff found changes", 2 any failure ------------


def test_main_diff_with_a_missing_snapshot_file_is_exit_2(
    make_lib: MakeLib, tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    make_lib(PLAIN_LIB)

    assert main(["diff", "--module", "fakelib", "--against", str(tmp_path / "none.json")]) == 2

    assert "none.json" in error_line(capsys)


@pytest.mark.parametrize("content", ["not json", "[]", '{"no": "symbols"}'])
@pytest.mark.parametrize("command", ["diff", "ledger"])
def test_invalid_snapshot_file_is_exit_2(
    make_lib: MakeLib,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    command: str,
    content: str,
):
    make_lib(PLAIN_LIB)
    bad = tmp_path / "bad.json"
    bad.write_text(content, encoding="utf-8")
    ledger = tmp_path / "PARITY.md"
    argv = {
        "diff": ["diff", "--module", "fakelib", "--against", str(bad)],
        "ledger": ["ledger", "--snapshot", str(bad), "--out", str(ledger)],
    }[command]

    assert main(argv) == 2

    assert "bad.json" in error_line(capsys)
    assert not ledger.exists()


def test_diff_of_a_missing_library_is_exit_2_not_1(
    make_lib: MakeLib, tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    make_lib(PLAIN_LIB)
    baseline = tmp_path / "baseline.json"
    assert main(["snapshot", "--module", "fakelib", "--out", str(baseline)]) == 0
    capsys.readouterr()

    assert main(["diff", "--module", "no_such_mod_xyz", "--against", str(baseline)]) == 2

    captured = capsys.readouterr()
    assert captured.out == ""
    assert "no_such_mod_xyz" in captured.err
    assert captured.err.startswith("error: ModuleNotFoundError: ")
    assert len(captured.err.splitlines()) == 1


@pytest.mark.parametrize("existing", [None, b'{"keep": "me"}\n'])
def test_snapshot_of_a_missing_library_writes_nothing(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], existing: bytes | None
):
    out = tmp_path / "nested" / "api.json"
    if existing is not None:
        out.parent.mkdir()
        out.write_bytes(existing)

    assert main(["snapshot", "--module", "no_such_mod_xyz", "--out", str(out)]) == 2

    assert "no_such_mod_xyz" in error_line(capsys)
    if existing is None:
        assert not out.parent.exists()  # not even the directory is created
    else:
        assert out.read_bytes() == existing


def test_snapshot_that_fails_midway_leaves_an_existing_file_unchanged(
    make_lib: MakeLib, tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    make_lib(EXPLODING_LIB)
    out = tmp_path / "api.json"
    out.write_bytes(b'{"keep": "me"}\n')

    assert main(["snapshot", "--module", "fakelib", "--out", str(out)]) == 2

    assert error_line(capsys) == "error: RuntimeError: boom"
    assert out.read_bytes() == b'{"keep": "me"}\n'


def test_unexpected_exception_in_snapshot_is_exit_2(
    make_lib: MakeLib,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
):
    make_lib(PLAIN_LIB)
    out = tmp_path / "api.json"

    def explode(*args, **kwargs):
        raise RuntimeError("internal\nfailure")

    monkeypatch.setattr(parity_scan, "_describe", explode)

    assert main(["snapshot", "--module", "fakelib", "--out", str(out)]) == 2

    assert error_line(capsys) == "error: RuntimeError: internal failure"
    assert not out.exists()


def test_unexpected_exception_in_diff_is_exit_2(
    make_lib: MakeLib,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
):
    make_lib(PLAIN_LIB)
    baseline = tmp_path / "baseline.json"
    assert main(["snapshot", "--module", "fakelib", "--out", str(baseline)]) == 0
    capsys.readouterr()

    def explode(*args, **kwargs):
        raise RuntimeError("internal failure")

    monkeypatch.setattr(parity_scan, "diff", explode)

    assert main(["diff", "--module", "fakelib", "--against", str(baseline)]) == 2

    assert error_line(capsys) == "error: RuntimeError: internal failure"


def test_unexpected_exception_in_ledger_is_exit_2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
):
    snapshot_file = tmp_path / "api.json"
    snapshot_file.write_text(json.dumps(snap(**{"pkg.a.f": sym()})), encoding="utf-8")
    ledger = tmp_path / "PARITY.md"

    def explode(*args, **kwargs):
        raise RuntimeError("internal failure")

    monkeypatch.setattr(parity_scan, "_read_ledger", explode)

    assert main(["ledger", "--snapshot", str(snapshot_file), "--out", str(ledger)]) == 2

    assert error_line(capsys) == "error: RuntimeError: internal failure"
    assert not ledger.exists()


def test_script_exits_2_without_traceback_for_a_missing_library():
    result = subprocess.run(
        [
            sys.executable,
            str(REPO / "tools" / "parity_scan.py"),
            "diff",
            "--module",
            "no_such_mod_xyz",
            "--against",
            str(PARITY / "api_snapshot.json"),
        ],
        check=False,
        capture_output=True,
        text=True,
        cwd=REPO,
    )

    assert result.returncode == 2
    assert result.stdout == ""
    assert result.stderr.startswith("error: ModuleNotFoundError: ")
    assert "no_such_mod_xyz" in result.stderr
    assert "Traceback" not in result.stderr


# --- ledger ---------------------------------------------------------------------------------------


def rows(path: Path) -> dict[str, list[str]]:
    """The table of a ledger file as {symbol: [aliases, status, module/spec, notes]}."""
    table: dict[str, list[str]] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in re.split(r"(?<!\\)\|", line)[1:-1]]
        if cells[0] == "symbol" or set(cells[0]) <= set("-:"):
            continue
        table[cells[0].strip("`")] = cells[1:]
    return table


def test_ledger_new_symbols_start_unreviewed(tmp_path: Path):
    ledger = tmp_path / "PARITY.md"
    first = snap(**{"pkg.a.f": sym(aliases=["g", "h"]), "pkg.a.k": sym()})

    write_ledger(first, ledger)

    assert rows(ledger) == {
        "pkg.a.f": ["`g`, `h`", "unreviewed", "", ""],
        "pkg.a.k": ["", "unreviewed", "", ""],
    }
    lines = ledger.read_text(encoding="utf-8").splitlines()
    header = next(line for line in lines if line.startswith("|"))
    assert [c.strip() for c in header.strip("|").split("|")] == [
        "symbol",
        "aliases",
        "status",
        "module/spec",
        "notes",
    ]


def test_ledger_preserves_manual_status(tmp_path: Path):
    ledger = tmp_path / "PARITY.md"
    write_ledger(snap(**{"pkg.a.kept": sym(), "pkg.a.gone": sym()}), ledger)
    text = ledger.read_text(encoding="utf-8")
    text = text.replace(
        "| `pkg.a.kept` |  | unreviewed |  |  |",
        "| `pkg.a.kept` |  | covered | inversion | wired via the job runner, a \\| b |",
    ).replace(
        "| `pkg.a.gone` |  | unreviewed |  |  |",
        "| `pkg.a.gone` |  | partial | files | only the header |",
    )
    ledger.write_text(text, encoding="utf-8")

    write_ledger(snap(**{"pkg.a.kept": sym(aliases=["alias"]), "pkg.a.new": sym()}), ledger)

    assert rows(ledger) == {
        "pkg.a.gone": ["", "removed-upstream", "files", "only the header"],
        "pkg.a.kept": ["`alias`", "covered", "inversion", "wired via the job runner, a \\| b"],
        "pkg.a.new": ["", "unreviewed", "", ""],
    }


def test_ledger_rewrite_is_idempotent(tmp_path: Path):
    ledger = tmp_path / "PARITY.md"
    current = snap(**{"pkg.a.f": sym(aliases=["g"]), "pkg.a.k": sym()})
    write_ledger(current, ledger)
    ledger.write_text(
        ledger.read_text(encoding="utf-8").replace(
            "unreviewed |  |  |", "planned | forward | n |", 1
        ),
        encoding="utf-8",
    )
    write_ledger(current, ledger)
    once = ledger.read_bytes()

    write_ledger(current, ledger)

    assert ledger.read_bytes() == once
    assert once.endswith(b"|\n")


def test_ledger_symbol_that_returns_is_no_longer_removed(tmp_path: Path):
    ledger = tmp_path / "PARITY.md"
    write_ledger(snap(**{"pkg.a.f": sym()}), ledger)
    write_ledger(snap(), ledger)
    assert rows(ledger)["pkg.a.f"][1] == "removed-upstream"

    write_ledger(snap(**{"pkg.a.f": sym()}), ledger)

    assert rows(ledger)["pkg.a.f"][1] == "unreviewed"


def test_ledger_rejects_an_unknown_status(tmp_path: Path):
    ledger = tmp_path / "PARITY.md"
    write_ledger(snap(**{"pkg.a.f": sym()}), ledger)
    ledger.write_text(
        ledger.read_text(encoding="utf-8").replace("unreviewed", "done"), encoding="utf-8"
    )
    before = ledger.read_bytes()

    with pytest.raises(ValueError, match=r"pkg\.a\.f.*done|done.*pkg\.a\.f"):
        write_ledger(snap(**{"pkg.a.f": sym()}), ledger)

    assert ledger.read_bytes() == before  # nothing is rewritten when a manual edit is invalid


def test_ledger_rejects_a_malformed_row(tmp_path: Path):
    ledger = tmp_path / "PARITY.md"
    write_ledger(snap(**{"pkg.a.f": sym()}), ledger)
    with ledger.open("a", encoding="utf-8") as handle:
        handle.write("| `pkg.a.x` | covered |\n")

    with pytest.raises(ValueError, match="pkg.a.x"):
        write_ledger(snap(**{"pkg.a.f": sym()}), ledger)


def test_ledger_statuses_are_the_documented_vocabulary():
    assert parity_scan.STATUSES == (
        "unreviewed",
        "covered",
        "partial",
        "planned",
        "excluded",
        "removed-upstream",
    )


def test_main_ledger_is_built_from_the_snapshot_file(tmp_path: Path):
    snapshot_file = tmp_path / "api.json"
    snapshot_file.write_text(json.dumps(snap(**{"pkg.a.f": sym()})), encoding="utf-8")
    ledger = tmp_path / "PARITY.md"

    assert main(["ledger", "--snapshot", str(snapshot_file), "--out", str(ledger)]) == 0
    once = ledger.read_bytes()
    assert main(["ledger", "--snapshot", str(snapshot_file), "--out", str(ledger)]) == 0

    assert rows(ledger) == {"pkg.a.f": ["", "unreviewed", "", ""]}
    assert ledger.read_bytes() == once


def test_main_ledger_with_a_missing_snapshot_is_an_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    ledger = tmp_path / "PARITY.md"

    assert main(["ledger", "--snapshot", str(tmp_path / "none.json"), "--out", str(ledger)]) == 2

    assert "none.json" in error_line(capsys)
    assert not ledger.exists()


def test_main_ledger_with_an_invalid_status_is_exit_2_and_leaves_the_ledger_alone(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    snapshot_file = tmp_path / "api.json"
    snapshot_file.write_text(json.dumps(snap(**{"pkg.a.f": sym()})), encoding="utf-8")
    ledger = tmp_path / "PARITY.md"
    assert main(["ledger", "--snapshot", str(snapshot_file), "--out", str(ledger)]) == 0
    capsys.readouterr()
    ledger.write_text(
        ledger.read_text(encoding="utf-8").replace("| unreviewed |", "| done |"), encoding="utf-8"
    )
    before = ledger.read_bytes()

    assert main(["ledger", "--snapshot", str(snapshot_file), "--out", str(ledger)]) == 2

    line = error_line(capsys)
    assert line.startswith("error: ValueError: ")
    assert "invalid status 'done'" in line
    assert "pkg.a.f" in line
    assert ledger.read_bytes() == before


# --- committed baseline ---------------------------------------------------------------------------


def test_upstream_pin_matches_the_committed_snapshot():
    text = (PARITY / "UPSTREAM.md").read_text(encoding="utf-8")
    pins = dict(re.findall(r"^(UPSTREAM_[A-Z]+)=(\S+)$", text, flags=re.MULTILINE))
    committed = json.loads((PARITY / "api_snapshot.json").read_text(encoding="utf-8"))

    assert re.fullmatch(r"[0-9a-f]{40}", pins["UPSTREAM_SHA"])
    assert pins["UPSTREAM_SHA"] == committed["library"]["git_sha"]
    assert pins["UPSTREAM_REMOTE"] == "https://github.com/AUProbGeo/integrate_module.git"
    assert pins["UPSTREAM_BRANCH"] == "ui"
    assert text[: text.index("UPSTREAM_SHA=")].count("```") % 2 == 0  # not inside a code fence


def test_committed_snapshot_is_a_real_baseline():
    path = PARITY / "api_snapshot.json"
    text = path.read_text(encoding="utf-8")
    committed = json.loads(text)

    assert text == json.dumps(committed, indent=2, sort_keys=True) + "\n"
    assert len(committed["symbols"]) > 100
    assert path.stat().st_size < 1_000_000
    assert committed["library"]["status"] == "ok"
    assert set(committed["exports"].values()) <= set(committed["symbols"])
    assert str(Path.home()) not in text


def test_committed_ledger_covers_the_committed_snapshot():
    committed = json.loads((PARITY / "api_snapshot.json").read_text(encoding="utf-8"))

    table = rows(PARITY / "PARITY.md")

    assert set(table) == set(committed["symbols"])
    assert {cells[1] for cells in table.values()} <= set(parity_scan.STATUSES)
