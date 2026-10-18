"""Tests for tools/check_boundaries.py: the library import boundary and the design-token rule."""

from pathlib import Path

import pytest

from tools.check_boundaries import ALLOWED_INTEGRATE, Violation, find_violations, main

API_FILE = "src/backend/integrate_ui/api/x.py"
ADAPTER_FILE = "src/backend/integrate_ui/adapter/library.py"
WORKER_FILE = "src/backend/integrate_ui/jobs/worker.py"


def write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def rules(violations: list[Violation]) -> list[tuple[str, int, str]]:
    return [(v.path, v.line, v.rule) for v in violations]


# --- integrate-import ---------------------------------------------------------------------------


def test_flags_plain_import(tmp_path):
    write(tmp_path, API_FILE, "import integrate\n")
    assert rules(find_violations(tmp_path)) == [(API_FILE, 1, "integrate-import")]


def test_flags_from_import(tmp_path):
    write(tmp_path, API_FILE, "x = 1\nfrom integrate.integrate_io import load_data\n")
    assert rules(find_violations(tmp_path)) == [(API_FILE, 2, "integrate-import")]


def test_flags_alias_import(tmp_path):
    write(tmp_path, API_FILE, "import integrate as ig\n")
    assert rules(find_violations(tmp_path)) == [(API_FILE, 1, "integrate-import")]


def test_flags_importlib_string(tmp_path):
    write(tmp_path, API_FILE, 'import importlib\nmod = importlib.import_module("integrate.plot")\n')
    assert rules(find_violations(tmp_path)) == [(API_FILE, 2, "integrate-import")]


@pytest.mark.parametrize(
    "source",
    [
        "import integrate.plot",
        "import os, integrate",
        "from integrate import integrate_rejection",
        "mod = __import__('integrate')",
        "from importlib import import_module\nmod = import_module('integrate')",
        "def f():\n    import integrate\n",
        "def f():\n    from integrate import x\n",
    ],
)
def test_flags_other_import_forms(tmp_path, source):
    write(tmp_path, API_FILE, source + "\n")
    found = find_violations(tmp_path)
    assert found, source
    assert {v.rule for v in found} == {"integrate-import"}


def test_allows_integrate_ui_prefix(tmp_path):
    write(
        tmp_path,
        API_FILE,
        "import integrate_ui.api\nfrom integrate_ui import x\nfrom integrate_ui.adapter import y\n"
        "import importlib\nmod = importlib.import_module('integrate_ui.api')\nimport integrates\n",
    )
    assert find_violations(tmp_path) == []


def test_allows_relative_import_of_a_local_module_named_integrate(tmp_path):
    write(tmp_path, API_FILE, "from .integrate import x\nfrom . import integrate\n")
    assert find_violations(tmp_path) == []


def test_ignores_dynamic_import_names(tmp_path):
    write(
        tmp_path, API_FILE, "import importlib\nname = 'integrate'\nimportlib.import_module(name)\n"
    )
    assert find_violations(tmp_path) == []


def test_allows_adapter_and_worker(tmp_path):
    assert ALLOWED_INTEGRATE == (
        "src/backend/integrate_ui/adapter/",
        "src/backend/integrate_ui/jobs/worker.py",
    )
    write(tmp_path, ADAPTER_FILE, "import integrate\n")
    write(tmp_path, "src/backend/integrate_ui/adapter/deep/more.py", "from integrate import x\n")
    write(tmp_path, WORKER_FILE, "import integrate\n")
    assert find_violations(tmp_path) == []


def test_sibling_of_worker_is_not_allowed(tmp_path):
    write(tmp_path, "src/backend/integrate_ui/jobs/runner.py", "import integrate\n")
    assert [v.path for v in find_violations(tmp_path)] == [
        "src/backend/integrate_ui/jobs/runner.py"
    ]


def test_ignores_spikes_and_tools_parity(tmp_path):
    write(tmp_path, "spikes/probe.py", "import integrate\n")
    write(tmp_path, "tools/parity_scan.py", "import integrate\n")
    write(tmp_path, "tests/backend/test_package.py", "import integrate\n")
    assert find_violations(tmp_path) == []


def test_skips_vendored_directories(tmp_path):
    write(tmp_path, "src/web/node_modules/pkg/setup.py", "import integrate\n")
    assert find_violations(tmp_path) == []


# --- hardcoded-color / hardcoded-font -----------------------------------------------------------


def test_flags_hex_color_in_tsx(tmp_path):
    write(tmp_path, "src/web/src/App.tsx", "const a = 1;\nconst c = '#ff0000';\n")
    assert rules(find_violations(tmp_path)) == [("src/web/src/App.tsx", 2, "hardcoded-color")]


@pytest.mark.parametrize("literal", ["#fff", "#FFAA00", "#ff000080"])
def test_flags_hex_color_lengths(tmp_path, literal):
    write(tmp_path, "src/web/src/a.css", f".a {{ color: {literal}; }}\n")
    assert [v.rule for v in find_violations(tmp_path)] == ["hardcoded-color"]


def test_flags_rgb_function_in_css(tmp_path):
    write(
        tmp_path,
        "src/web/src/app.css",
        ".a { color: rgb(1, 2, 3); }\n.b { color: hsla(0 0% 0% / 0.5); }\n",
    )
    assert rules(find_violations(tmp_path)) == [
        ("src/web/src/app.css", 1, "hardcoded-color"),
        ("src/web/src/app.css", 2, "hardcoded-color"),
    ]


def test_allows_tokens_css(tmp_path):
    write(tmp_path, "src/web/src/styles/tokens.css", ":root { --c: #ff0000; --d: rgb(0 0 0); }\n")
    assert find_violations(tmp_path) == []


def test_other_css_in_styles_dir_is_not_exempt(tmp_path):
    write(tmp_path, "src/web/src/styles/app.css", ".a { color: #ff0000; }\n")
    assert [v.path for v in find_violations(tmp_path)] == ["src/web/src/styles/app.css"]


def test_excludes_generated_api_dir(tmp_path):
    write(tmp_path, "src/web/src/api/generated/types.ts", "export const c = '#ff0000';\n")
    write(tmp_path, "src/web/src/api/client.ts", "export const c = '#ff0000';\n")
    assert [v.path for v in find_violations(tmp_path)] == ["src/web/src/api/client.ts"]


def test_color_rules_only_apply_under_src_web_src(tmp_path):
    write(tmp_path, "src/web/vite.config.ts", "const c = '#ff0000';\n")
    write(tmp_path, "docs/design/note.css", "a { color: #ff0000; }\n")
    write(tmp_path, "src/web/src/readme.md", "#ff0000\n")
    assert find_violations(tmp_path) == []


def test_font_family_literal_is_flagged_but_token_reference_is_not(tmp_path):
    write(
        tmp_path,
        "src/web/src/a.css",
        "body { font-family: Inter, sans-serif; }\n"
        "h1 { font-family: var(--font-sans); }\n"
        "h2 { font-family:var(--font-mono); }\n"
        "h3 { font-family:\n    var(--font-sans);\n}\n"
        "h4 {\n  font-family:\n    system-ui,\n    sans-serif;\n}\n",
    )
    assert rules(find_violations(tmp_path)) == [
        ("src/web/src/a.css", 1, "hardcoded-font"),
        ("src/web/src/a.css", 8, "hardcoded-font"),
    ]


# --- comments and hex-color precision -----------------------------------------------------------


@pytest.mark.parametrize("name", ["a.tsx", "a.ts"])
@pytest.mark.parametrize(
    "source",
    [
        "// fixes #123\n",
        "const a = 1; // see #abc and rgb(1, 2, 3)\n",
        "/* see issue #1234 */\n",
        "/*\n * multi-line\n * issue #1234, color #ff0000, font-family: Inter\n */\n",
        "const a = /* #fff */ 1;\n",
    ],
)
def test_comments_are_not_scanned_in_ts(tmp_path, name, source):
    write(tmp_path, f"src/web/src/{name}", source)
    assert find_violations(tmp_path) == []


@pytest.mark.parametrize(
    "source",
    [
        "/* see issue #1234 */\n.a { margin: 0 }\n",
        "/*\n  multi-line #ff0000\n  rgb(0, 0, 0) font-family: Inter\n*/\n.a { margin: 0 }\n",
        ".a { margin: 0 } /* #fff */\n",
    ],
)
def test_comments_are_not_scanned_in_css(tmp_path, source):
    write(tmp_path, "src/web/src/a.css", source)
    assert find_violations(tmp_path) == []


def test_color_after_a_comment_is_flagged_with_the_right_line(tmp_path):
    write(
        tmp_path,
        "src/web/src/a.tsx",
        "// header #123\n"
        "/* block\n"
        "   still comment #abc\n"
        "*/\n"
        "const c = '#ff0000'; // trailing #fff\n"
        "const d = 1;\n"
        "const e = 'rgb(1, 2, 3)';\n",
    )
    assert rules(find_violations(tmp_path)) == [
        ("src/web/src/a.tsx", 5, "hardcoded-color"),
        ("src/web/src/a.tsx", 7, "hardcoded-color"),
    ]


def test_color_and_font_after_a_css_comment_keep_their_line_numbers(tmp_path):
    write(
        tmp_path,
        "src/web/src/a.css",
        "/* one\n   two #fff */\n.a { color: #ff0000; }\n/* font-family: Inter */\n"
        ".b { font-family: Inter; }\n",
    )
    assert rules(find_violations(tmp_path)) == [
        ("src/web/src/a.css", 3, "hardcoded-color"),
        ("src/web/src/a.css", 5, "hardcoded-font"),
    ]


def test_comment_markers_inside_strings_do_not_hide_code(tmp_path):
    # `'**/*.ts'` contains `/*`; it must not open a comment that swallows the next line.
    write(
        tmp_path,
        "src/web/src/a.ts",
        "const g = import.meta.glob('**/*.ts');\n"
        "const c = '#ff0000';\n"
        "/* a real comment */\n"
        "const u = 'https://example.com'; const d = '#00ff00';\n",
    )
    assert rules(find_violations(tmp_path)) == [
        ("src/web/src/a.ts", 2, "hardcoded-color"),
        ("src/web/src/a.ts", 4, "hardcoded-color"),
    ]


def test_double_slash_after_a_colon_is_not_a_line_comment(tmp_path):
    write(tmp_path, "src/web/src/a.tsx", "const A = () => <p>see https://example.com #fff</p>;\n")
    assert [v.rule for v in find_violations(tmp_path)] == ["hardcoded-color"]


def test_double_slash_is_not_a_comment_in_css(tmp_path):
    write(
        tmp_path, "src/web/src/a.css", ".a { background: url(//cdn.example/x.png); color: #fff; }\n"
    )
    assert [v.rule for v in find_violations(tmp_path)] == ["hardcoded-color"]


@pytest.mark.parametrize("name", ["a.tsx", "a.css"])
@pytest.mark.parametrize("literal", ["#ff0000", "#fff", "#ff000080", "#FFF8", "#aBcDeF"])
def test_valid_hex_lengths_are_flagged(tmp_path, name, literal):
    write(tmp_path, f"src/web/src/{name}", f"x {literal}\nx {literal};\nx ({literal})\n")
    assert [v.line for v in find_violations(tmp_path)] == [1, 2, 3]


@pytest.mark.parametrize(
    "source",
    [
        "#add-btn { margin: 0 }",
        "#add-btn-2:hover { margin: 0 }",
        ".a { margin: 0 } #fade_in { top: 0 }",
        "x #12345",  # 5 digits is not a CSS color
        "x #1234567",  # neither is 7
        "x #123456789",
        "x #fffg",
        "x #ff-ff",
    ],
)
def test_non_color_hash_tokens_are_not_flagged(tmp_path, source):
    write(tmp_path, "src/web/src/a.css", source + "\n")
    assert find_violations(tmp_path) == []


def test_documented_remaining_false_positives_are_flagged(tmp_path):
    # Documented behavior, not an endorsement: these look exactly like hex colors, and the guard
    # has no inline allow marker (design tokens are the only visual truth). Rename the identifier,
    # use `url("#fade")` with a longer id, or move the code behind a token instead.
    write(tmp_path, "src/web/src/private.ts", "class A {\n  #add = 1;\n}\n")
    write(tmp_path, "src/web/src/sprite.css", ".a { filter: url(#fade); }\n")
    write(tmp_path, "src/web/src/link.ts", "export const u = 'https://x.y/#abc';\n")
    assert rules(find_violations(tmp_path)) == [
        ("src/web/src/link.ts", 1, "hardcoded-color"),
        ("src/web/src/private.ts", 2, "hardcoded-color"),
        ("src/web/src/sprite.css", 1, "hardcoded-color"),
    ]


# --- CLI ----------------------------------------------------------------------------------------


def test_cli_exit_codes(tmp_path, capsys):
    write(tmp_path, ADAPTER_FILE, "import integrate\n")
    assert main([str(tmp_path)]) == 0
    assert capsys.readouterr().out == ""

    write(tmp_path, API_FILE, "import integrate\n")
    assert main([str(tmp_path)]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert len(lines) == 1
    assert lines[0].startswith(f"{API_FILE}:1: integrate-import: ")
    assert "adapter" in lines[0]  # the message names the one place that may import the library


def test_cli_reports_every_violation_sorted(tmp_path, capsys):
    write(tmp_path, "src/web/src/b.tsx", "const c = '#fff';\n")
    write(tmp_path, API_FILE, "import integrate\n")
    assert main([str(tmp_path)]) == 1
    lines = capsys.readouterr().out.splitlines()
    assert [line.split(":")[0] for line in lines] == [API_FILE, "src/web/src/b.tsx"]
