"""The adapter is the only place that imports the `integrate` library, and it does so lazily."""

import importlib
import logging
import re
import subprocess
import sys
from collections.abc import Callable

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.library import library_error_detail, library_info, sanitize_error_text


@pytest.mark.parametrize(
    "module",
    [
        "integrate_ui.adapter",
        "integrate_ui.adapter.library",
        "integrate_ui.adapter.h5",
        "integrate_ui.api.app",
        "integrate_ui.cli",
    ],
)
def test_import_is_lazy(module: str):
    code = (
        f"import {module}, sys; "
        "assert 'integrate' not in sys.modules, 'integrate was imported eagerly'"
    )
    result = subprocess.run(
        [sys.executable, "-I", "-c", code],
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr


def test_library_info_ok():
    info = library_info()

    assert info.status == "ok"
    assert info.version == "1.0.3"
    assert info.public_names is not None and info.public_names > 100
    assert info.error is None
    assert info.path is not None
    assert info.git_sha is None or re.fullmatch(r"[0-9a-f]{40}", info.git_sha)


def test_library_info_cached(count_library_imports: Callable[[], int]):
    first = library_info()
    second = library_info()

    assert first is second
    assert count_library_imports() == 1


@pytest.mark.usefixtures("library_import_fails")
def test_library_info_unavailable():
    info = library_info()

    assert info.status == "unavailable"
    assert info.error is not None and "jax missing" in info.error
    assert info.version is None
    assert info.path is None
    assert info.git_sha is None
    assert info.public_names is None


# --- the unavailable-library error text never carries an absolute path (ADR-0009) -----------------------

LEAKY_MESSAGES = [
    ("cannot open /home/u/x/y.py", "/home/u"),
    ("cannot open C:\\Users\\u\\x.py", "Users"),
    ("cannot open C:/Users/u/x.py", "Users"),
    ("cannot open \\\\host\\share\\f", "share"),
    ("cannot open //host/share/f", "share"),
    ("cannot open file:///home/u/x", "/home/u"),
    ("cannot open 'C:\\Program Files\\u\\x.py'", "Program"),
    ('cannot open "/home/my user/x y.py"', "my user"),
    ("cannot open ~/lib/integrate", "lib/integrate"),
    (
        "cannot import name 'x' from 'integrate' (/home/u/lib/integrate/__init__.py)",
        "/home/u",
    ),
    ("cannot import name 'x' from '/home/u/lib/integrate/__init__.py'", "/home/u"),
    ("No such file or directory: '/home/u/x'", "/home/u"),
    ("(/home/u/a.py:12)", "/home/u"),
]


@pytest.mark.parametrize(("message", "secret"), LEAKY_MESSAGES)
def test_sanitize_removes_absolute_paths(message: str, secret: str):
    cleaned = sanitize_error_text(message)

    assert secret not in cleaned
    assert "<path>" in cleaned
    assert cleaned.startswith(("cannot", "No such", "("))


def test_sanitize_keeps_context_around_the_path():
    cleaned = sanitize_error_text(
        "cannot import name 'x' from 'integrate' (/home/u/lib/integrate/__init__.py)"
    )

    assert cleaned == "cannot import name 'x' from 'integrate' (<path>)"


# Over-redaction is the safe failure: a path starts at its leading marker and ends at the delimiter that opened
# it (kept), else at the end of the line. A closing delimiter only counts when followed by end/space/punctuation,
# so a quote inside a name does not end the path early.
REDACTIONS = [
    ("open /home/my user/data file.h5 failed", "open <path>"),
    ("C:\\Program Files\\x\\y.py", "<path>"),
    ("c:\\a b\\c d.py", "<path>"),
    ("'/a b/c'", "'<path>'"),
    ('"/a b/c" failed', '"<path>" failed'),
    ("(/home/u/x.py)", "(<path>)"),
    ("[/a/b]", "[<path>]"),
    ("{/a/b}", "{<path>}"),
    ("`/a b/c`", "`<path>`"),
    (
        "'/home/a'b/c'",
        "'<path>'",
    ),  # the inner quote is followed by "b", so it does not close the path
    ("'/home/a' b", "'<path>' b"),
    ("'/home/u/x", "'<path>"),  # never closed: to the end of the line
    ("HOME=/home/alice", "HOME=<path>"),
    ("at /a/b:12", "at <path>"),
    ("failed at /a/b/c.py:12:3", "failed at <path>"),
    ("see file:///home/u/my dir/x for more", "see <path>"),
    ("\\\\host\\share\\f g", "<path>"),
    ("//host/share/f g", "<path>"),
    ("~/my dir/x", "<path>"),
    ("~root/x y", "<path>"),
    ("path=/home/u/x, other=/tmp/y", "path=<path>"),
    ("from '/home/u/lib/integrate/__init__.py' failed", "from '<path>' failed"),
    # paths glued to punctuation (fix round 2): the character before the path never hides it
    ("Error:/home/u/x", "Error:<path>"),
    ("Error: /home/u/x", "Error: <path>"),
    (":C:\\Users\\u\\x", ":<path>"),
    ("Error:~/secret", "Error:<path>"),
    ("</home/u/x>", "<<path>"),  # `<` is not an opener, so the path runs to the end of the line
    ("<module>/home/u/x", "<module><path>"),
    ("a>/home/u/x", "a><path>"),
    ("x.../home/u/x", "x...<path>"),
    ("a\\/home/u/x", "a\\<path>"),  # a backslash before a slash: the slash starts the path
    ("scheme:/home/u/x", "scheme:<path>"),  # one slash after a colon is a path, two are a URL
    ("x=/home/u", "x=<path>"),
    ("x=/home/u and tail", "x=<path>"),
    ("<path>/home/u/x", "<path><path>"),  # a literal `>` before a slash is just punctuation
]


@pytest.mark.parametrize(("message", "expected"), REDACTIONS)
def test_sanitize_redacts_whole_paths(message: str, expected: str):
    assert sanitize_error_text(message) == expected


@pytest.mark.parametrize(
    "message",
    [
        "./x",
        "../x/y",
        "a/b",
        "1/2",
        "and / or",
        "either/or",
        "see https://example.org/a/b?c=1 now",
        "ftp://host/path and s3://bucket/key",
        "ratio 3/4 of x/y",
        "jax missing",
        "https://example.org/a/b",
        "ftp://a/b",
        "mailto:a@b",
        "git+ssh://host/a/b and svn.ext://h/p",
        "foo/home/u/x",
        "see ../../etc/passwd and ./x/y",
        "(./x) '../y/z' [./w]",
        "/",
        "a / b",
        "end /",
    ],
)
def test_sanitize_leaves_relative_forms_and_urls_alone(message: str):
    assert sanitize_error_text(message) == message


@pytest.mark.parametrize(("message", "expected"), REDACTIONS)
def test_sanitize_is_idempotent_on_the_table(message: str, expected: str):
    once = sanitize_error_text(message)

    assert sanitize_error_text(once).rstrip() == once.rstrip()


SWEEP_PREFIXES = [
    "", " ", ":", "Error:", "Error: ", "<", ">", "<module>", "a>", "<a>", "x...", "x.", "a\\", "\\", "=",
    "x=", "(", "[", "{", "'", '"', "`", ",", ";", "|", "@", "!", "*", "-",
]  # fmt: skip
SWEEP_SHAPES = [
    "/home/alice/secret/data.h5",
    "C:\\Users\\alice\\secret\\data.h5",
    "~/alice/secret/data.h5",
    "\\\\srv\\alice\\secret\\data.h5",
    "//srv/alice/secret/data.h5",
    "c:/alice/secret/data.h5",
]
SWEEP_SUFFIXES = ["", " tail", ")", "'", '"', ":12", ":12:3", ".", ", more", " (nested) tail/dir"]


def test_sanitize_sweep_no_directory_component_survives():
    """Prefix x path shape x suffix: whatever glues to the path start, no directory name of it survives."""
    survivors = []
    checked = 0
    for prefix in SWEEP_PREFIXES:
        for shape in SWEEP_SHAPES:
            if prefix == "Error:" and shape.startswith("//"):
                continue  # `word://...` is indistinguishable from a URL and is deliberately left alone
            for suffix in SWEEP_SUFFIXES:
                cleaned = sanitize_error_text(prefix + shape + suffix)
                checked += 1
                if "alice" in cleaned or "secret" in cleaned or "data.h5" in cleaned:
                    survivors.append((prefix + shape + suffix, cleaned))
    assert checked == (len(SWEEP_PREFIXES) * len(SWEEP_SHAPES) - 1) * len(SWEEP_SUFFIXES) > 1500
    assert survivors == []


def test_sanitize_never_cuts_a_placeholder_in_half():
    cleaned = sanitize_error_text("x" * 296 + " /home/u/y")

    assert cleaned == "x" * 296 + " \u2026"
    assert len(cleaned) <= 300
    assert "<" not in cleaned


def test_sanitize_truncates_after_replacement_not_before():
    cleaned = sanitize_error_text("x" * 280 + " '/home/u/" + "y" * 500 + "'")

    assert "/home" not in cleaned and "yyy" not in cleaned
    assert cleaned == "x" * 280 + " '<path>'"


def test_sanitize_is_fast_on_hostile_input():
    import time

    for text in (
        "/" * 400_000,
        "'" * 400_000,
        "/a " * 130_000,
        "(/" * 200_000,
        "C:\\" * 130_000,
        ":/" * 200_000,
        "</" * 200_000,
        ".../" * 100_000,
        "a:///" * 80_000,
        "." * 400_000 + "/x",
        "~/" * 200_000,
        "a.b-c+d" * 50_000 + ":/x",
    ):
        start = time.perf_counter()
        cleaned = sanitize_error_text(text)
        assert time.perf_counter() - start < 1.0
        assert len(cleaned) <= 300


def test_sanitize_keeps_only_the_first_line():
    cleaned = sanitize_error_text("first line\nsecond line /home/u/x\r\nthird")

    assert cleaned == "first line"


def test_sanitize_truncates_to_300_characters():
    cleaned = sanitize_error_text("x" * 1000)

    assert len(cleaned) == 300


def test_sanitize_leaves_a_message_without_paths_readable():
    for message in (
        "jax missing",
        "No module named 'jax'",
        "either/or and 1/2 are fine",
        "see https://example.org/docs for details",
        "",
    ):
        assert sanitize_error_text(message) == message


def test_sanitize_is_idempotent():
    once = sanitize_error_text("from '/home/u/x' and C:\\a\\b")

    assert sanitize_error_text(once) == once


@pytest.fixture
def library_import_fails_with_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    real_import_module = importlib.import_module

    def failing(name: str, package: str | None = None):
        if name == "integrate":
            raise ImportError(
                "cannot import name 'x' from 'integrate' (/home/u/lib/integrate/__init__.py)\n"
                "second line C:\\Users\\u\\x.py"
            )
        return real_import_module(name, package)

    monkeypatch.setattr(importlib, "import_module", failing)


@pytest.mark.usefixtures("library_import_fails_with_paths")
def test_library_error_is_sanitised_and_the_detail_is_logged(caplog: pytest.LogCaptureFixture):
    with caplog.at_level(logging.WARNING, logger="integrate_ui.adapter"):
        info = library_info()

    assert info.status == "unavailable"
    assert info.error == "ImportError: cannot import name 'x' from 'integrate' (<path>)"
    records = [r for r in caplog.records if r.name == "integrate_ui.adapter"]
    assert len(records) == 1 and records[0].levelno == logging.WARNING
    assert records[0].exc_info is not None
    assert "/home/u/lib/integrate/__init__.py" in caplog.text
    assert "C:\\Users\\u\\x.py" in caplog.text


@pytest.mark.usefixtures("library_import_fails_with_paths")
def test_health_error_has_no_absolute_path(
    make_app: Callable[..., FastAPI], make_client: Callable[..., TestClient]
):
    response = make_client(make_app()).get("/api/health")

    error = response.json()["library"]["error"]
    assert error == "ImportError: cannot import name 'x' from 'integrate' (<path>)"
    for fragment in ("/home", "C:\\", "\\\\", "Users"):
        assert fragment not in error
    assert "/home" not in response.text


# -- the detail of a library exception in a failed job -------------------------------------------------------


def test_library_error_detail_keeps_the_message_and_redacts_paths():
    message = "ValueError: post_to_voronoi_columns: /M1/Median is NaN for all selected soundings"
    assert library_error_detail(message) == message  # HDF5 object names are not filesystem paths
    for name in ("/M12", "/D1", "/M1/LogMean", "/UTMX", "/i_use"):
        assert library_error_detail(f"KeyError: {name} missing") == f"KeyError: {name} missing"
    for path in ("/M1/a/b", "/home/u/M1", "/M1.h5", "/tmp/D1", "C:/M1"):
        assert "<path>" in library_error_detail(f"E: {path} x"), path
    opened = "OSError: Unable to open file (name = '/home/u/secret/POST.h5', errno = 2)"
    assert (
        library_error_detail(opened) == "OSError: Unable to open file (name = '<path>', errno = 2)"
    )


def test_library_error_detail_is_one_line_without_traceback_and_bounded():
    text = (
        "KeyError: 'Median'\n  more context\n\nTraceback (most recent call last):\n"
        '  File "/home/u/x.py", line 3\n'
    )
    assert library_error_detail(text) == "KeyError: 'Median' more context"
    long = library_error_detail("ValueError: " + "x" * 2000)
    assert len(long) == 500 and long.endswith("\u2026")
    cut = library_error_detail("E: " + "x" * 490 + " '/home/u/" + "y" * 50 + "'")
    assert "/home" not in cut and "<pa" not in cut.replace("<path>", "") and len(cut) <= 500
    assert library_error_detail(long) == long and library_error_detail(cut) == cut


def test_library_error_detail_is_fast_on_hostile_input():
    import time

    for text in ("/" * 400_000, "a\n" * 200_000, "'/x" * 100_000):
        start = time.perf_counter()
        assert len(library_error_detail(text)) <= 500
        assert time.perf_counter() - start < 1.0
