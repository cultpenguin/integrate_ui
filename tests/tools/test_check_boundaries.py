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
