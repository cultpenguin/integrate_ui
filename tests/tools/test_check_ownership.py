"""Tests for tools/check_ownership.py: per-role path ownership enforced on agent branches."""

import os
import re
import subprocess
from pathlib import Path

import pytest

from tools import check_ownership
from tools.check_ownership import (
    changed_files,
    check,
    is_allowed,
    load_rules,
    main,
    role_from_branch,
)

REPO = Path(__file__).resolve().parents[2]
RULES_FILE = REPO / ".github" / "agent-ownership.yml"


# --- glob semantics -----------------------------------------------------------------------------


def test_last_match_wins_negation():
    rules = {"r": ["src/web/**", "!src/web/src/viz/**", "src/web/src/viz/keep.ts"]}
    assert is_allowed("r", "src/web/src/App.tsx", rules)
    assert not is_allowed("r", "src/web/src/viz/map.ts", rules)
    assert is_allowed("r", "src/web/src/viz/keep.ts", rules)  # a later positive pattern re-allows

    reversed_rules = {"r": ["!src/web/src/viz/**", "src/web/**"]}
    assert is_allowed("r", "src/web/src/viz/map.ts", reversed_rules)  # the broad pattern is last


def test_no_match_denied():
    rules = {"r": ["docs/**"], "empty": []}
    assert not is_allowed("r", "src/backend/x.py", rules)
    assert not is_allowed("empty", "docs/x.md", rules)
    assert check("empty", ["docs/x.md"], rules) == ["docs/x.md"]


def test_negation_only_never_allows():
    assert not is_allowed("r", "a/b.py", {"r": ["!a/**"]})


def test_double_star_depth():
    rules = {"r": ["docs/design/**", "**/notes.md", "a/**/z.txt"]}
    assert is_allowed("r", "docs/design/a.md", rules)
    assert is_allowed("r", "docs/design/a/b/c/d.md", rules)
    assert not is_allowed("r", "docs/designs/a.md", rules)
    assert not is_allowed("r", "docs/design", rules)
    assert is_allowed("r", "notes.md", rules)  # ** also matches zero directories
    assert is_allowed("r", "x/y/notes.md", rules)
    assert not is_allowed("r", "x/y/mynotes.md", rules)
    assert is_allowed("r", "a/z.txt", rules)
    assert is_allowed("r", "a/b/c/z.txt", rules)
    assert not is_allowed("r", "b/z.txt", rules)


def test_single_star_not_cross_segment():
    rules = {"r": ["tests/*.py", "src/*/mod.py"]}
    assert is_allowed("r", "tests/conftest.py", rules)
    assert not is_allowed("r", "tests/backend/test_x.py", rules)
    assert not is_allowed("r", "tests/conftest.pyc", rules)
    assert is_allowed("r", "src/pkg/mod.py", rules)
    assert not is_allowed("r", "src/pkg/sub/mod.py", rules)
    assert not is_allowed("r", "src/mod.py", rules)


def test_glob_metacharacters_other_than_stars_are_literal():
    rules = {"r": ["a+b/(x).py", "c.d/[e]?.py"]}
    assert is_allowed("r", "a+b/(x).py", rules)
    assert not is_allowed("r", "aab/(x).py", rules)
    assert is_allowed("r", "c.d/[e]?.py", rules)
    assert not is_allowed("r", "cxd/[e]?.py", rules)


def test_exact_path_pattern():
    rules = {"r": ["tools/gen_design.py"]}
    assert is_allowed("r", "tools/gen_design.py", rules)
    assert not is_allowed("r", "tools/gen_design.py.bak", rules)
    assert not is_allowed("r", "x/tools/gen_design.py", rules)


def test_check_returns_disallowed_files_in_order():
    rules = {"r": ["a/**"]}
    assert check("r", ["a/1", "b/2", "a/3", "c/4"], rules) == ["b/2", "c/4"]
    assert check("r", [], rules) == []


def test_unknown_role_in_is_allowed_raises():
    with pytest.raises(KeyError):
        is_allowed("nobody", "a.py", {"r": ["**"]})


# --- branch names -------------------------------------------------------------------------------


def test_role_from_branch():
    assert role_from_branch("agent/core-dev/x") == "core-dev"
    assert role_from_branch("agent/web-dev/some/nested-topic") == "web-dev"
    assert role_from_branch("agent/qa/e2e") == "qa"
    assert role_from_branch("main") is None
    assert role_from_branch("feature/agent/core-dev/x") is None
    assert role_from_branch("agents/core-dev/x") is None
    assert role_from_branch("agent/") is None
    assert role_from_branch("HEAD") is None


# --- changed_files against a real git repository ------------------------------------------------


@pytest.fixture
def repo(tmp_path, monkeypatch) -> Path:
    """A temp git repo with a `main` branch, chdir'd into, isolated from the user's git config."""
    root = tmp_path / "repo"
    root.mkdir()
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_SYSTEM", os.devnull)
    monkeypatch.chdir(root)
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.name", "Test")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "commit.gpgsign", "false")
    return root


def git(root: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=root, check=True, capture_output=True)


def put(root: Path, rel: str, text: str) -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def commit_all(root: Path, message: str) -> None:
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", message)


BODY = "".join(f"line {i}: some stable content for rename detection\n" for i in range(20))
CORE_RULES = {"core-dev": ["src/backend/**"]}


@pytest.mark.parametrize(
    ("old", "new", "outside"),
    [
        ("src/backend/a.py", "src/web/a.py", "src/web/a.py"),  # moved out of the owned tree
        ("src/web/a.py", "src/backend/a.py", "src/web/a.py"),  # moved into the owned tree
    ],
)
def test_rename_counts_both_paths(repo, old, new, outside):
    put(repo, old, BODY)
    put(repo, "README.md", "x\n")
    commit_all(repo, "base")
    git(repo, "switch", "-q", "-c", "topic")
    (repo / new).parent.mkdir(parents=True, exist_ok=True)
    git(repo, "mv", old, new)
    commit_all(repo, "rename")

    files = changed_files("main")

    assert files == [old, new]  # git reports it as one rename entry; both paths must come back
    assert check("core-dev", files, CORE_RULES) == [outside]


def test_deleted_file_counts(repo):
    put(repo, "docs/design/a.md", "a\n")
    put(repo, "src/backend/b.py", "b\n")
    commit_all(repo, "base")
    git(repo, "switch", "-q", "-c", "topic")
    git(repo, "rm", "-q", "docs/design/a.md")
    commit_all(repo, "delete")

    files = changed_files("main")

    assert files == ["docs/design/a.md"]
    assert check("core-dev", files, CORE_RULES) == ["docs/design/a.md"]


def test_added_and_modified_files(repo):
    put(repo, "src/backend/b.py", "b\n")
    commit_all(repo, "base")
    git(repo, "switch", "-q", "-c", "topic")
    put(repo, "src/backend/b.py", "changed\n")
    put(repo, "src/web/new.ts", "new\n")
    commit_all(repo, "edit")

    assert sorted(changed_files("main")) == ["src/backend/b.py", "src/web/new.ts"]


def test_path_with_spaces(repo):
    spaced = 'docs/my dir/weird "name" é.md'
    put(repo, spaced, BODY)
    commit_all(repo, "base")
    git(repo, "switch", "-q", "-c", "topic")
    renamed = "src/web/other dir/new name.md"
    (repo / renamed).parent.mkdir(parents=True)
    git(repo, "mv", spaced, renamed)
    put(repo, "src/backend/with space.py", "x\n")
    commit_all(repo, "spaces")

    files = changed_files("main")

    assert sorted(files) == sorted([spaced, renamed, "src/backend/with space.py"])
    assert sorted(check("core-dev", files, CORE_RULES)) == sorted([spaced, renamed])


def test_changes_on_the_base_branch_are_not_attributed_to_the_topic(repo):
    put(repo, "a.txt", "a\n")
    commit_all(repo, "base")
    git(repo, "switch", "-q", "-c", "topic")
    put(repo, "src/backend/mine.py", "mine\n")
    commit_all(repo, "mine")
    git(repo, "switch", "-q", "main")
    put(repo, "docs/theirs.md", "theirs\n")
    commit_all(repo, "theirs")
    git(repo, "switch", "-q", "topic")

    assert changed_files("main") == ["src/backend/mine.py"]


# --- the real rules file ------------------------------------------------------------------------


def agent_md_roles() -> list[str]:
    """Roles from the AGENT.md section 4 table: first backticked token of each row's first cell."""
    text = (REPO / "AGENT.md").read_text(encoding="utf-8")
    section = text.split("## 4.", 1)[1].split("\n## ", 1)[0]
    roles = []
    for line in section.splitlines():
        if not line.startswith("|"):
            continue
        first_cell = line.split("|")[1]
        match = re.search(r"`([^`]+)`", first_cell)
        if match:
            roles.append(match.group(1))
    return roles


def test_real_rules_file_loads_and_covers_agent_md_roles():
    rules = load_rules(RULES_FILE)
    roles = agent_md_roles()
    assert "orchestrator" in roles and "core-dev" in roles and "reviewer" in roles
    assert len(roles) == 10
    assert set(rules) == set(roles)
    assert rules["reviewer"] == []
    assert all(isinstance(p, str) for patterns in rules.values() for p in patterns)


def test_real_rules_file_covers_every_tracked_file():
    rules = load_rules(RULES_FILE)
    tracked = subprocess.run(
        ["git", "ls-files", "-z"], cwd=REPO, check=True, capture_output=True
    ).stdout.decode()
    files = [f for f in tracked.split("\0") if f]
    assert files
    orphans = [f for f in files if not any(is_allowed(role, f, rules) for role in rules)]
    assert orphans == []


@pytest.mark.parametrize(
    ("role", "path", "expected"),
    [
        ("core-dev", "src/backend/integrate_ui/api/app.py", True),
        ("core-dev", "src/web/src/App.tsx", False),
        ("core-dev", "src/desktop/main.ts", False),
        ("core-dev", "tools/check_boundaries.py", True),
        ("core-dev", "tools/parity_scan.py", False),
        ("core-dev", "tools/gen_design.py", False),
        ("core-dev", "src/web/src/api/generated/types.ts", True),
        ("core-dev", "src/web/openapi.json", True),
        ("parity-scout", "tools/parity_scan.py", True),
        ("parity-scout", "docs/parity/PARITY.md", True),
        ("ux-architect", "tools/gen_design.py", True),
        ("ux-architect", "src/web/src/styles/tokens.css", True),
        ("ux-architect", "docs/design/tokens.json", True),
        ("web-dev", "src/web/src/App.tsx", True),
        ("web-dev", "src/web/src/viz/map.ts", False),
        ("web-dev", "src/web/src/api/generated/types.ts", False),
        ("web-dev", "src/web/src/styles/tokens.css", False),
        ("web-dev", "src/web/openapi.json", False),  # contract file: core-dev only
        ("viz-dev", "src/web/src/viz/map.ts", True),
        ("viz-dev", "src/web/src/App.tsx", False),
        ("desktop-dev", "src/desktop/main.ts", True),
        ("qa", "tests/e2e/flow.spec.ts", True),
        ("qa", ".github/workflows/ci.yml", True),
        ("qa", "src/backend/integrate_ui/api/app.py", False),
        ("docs-writer", "README.md", True),
        ("docs-writer", "docs/user/guide.md", True),
        ("reviewer", "README.md", False),
        ("orchestrator", ".github/agent-ownership.yml", True),
        ("orchestrator", "LICENSE", True),
        ("orchestrator", ".python-version", True),
        ("core-dev", "tests/conftest.py", True),
        # ADR-0008: shared and split ownership
        ("core-dev", "pyproject.toml", True),
        ("core-dev", "tests/tools/test_check_ownership.py", True),
        ("core-dev", "tests/tools/test_parity_scan.py", False),  # parity-scout's test
        ("core-dev", "tests/tools/test_gen_design.py", False),  # ux-architect's test
        ("core-dev", "src/web/src/styles/tokens.css", False),
        ("core-dev", "src/web/package.json", False),
        ("parity-scout", "tests/tools/test_parity_scan.py", True),
        ("parity-scout", "tests/tools/test_gen_design.py", False),
        ("ux-architect", "tests/tools/test_gen_design.py", True),
        ("ux-architect", "tests/tools/test_parity_scan.py", False),
        ("web-dev", "tests/web/probe.test.ts", False),  # web tests live in src/web/src
        ("web-dev", "src/web/src/App.test.tsx", True),
        ("viz-dev", "src/web/src/viz/map.test.ts", True),
        ("qa", ".github/dependabot.yml", True),
        ("qa", ".github/agent-ownership.yml", False),  # the `!` must win over `.github/**`
        ("qa", "tests/perf/bench.py", True),
        ("qa", "tests/a11y/axe.spec.ts", True),
        ("qa", "tests/visual/gallery.spec.ts", True),
        ("qa", "tests/backend/test_health.py", False),
        ("orchestrator", ".gitattributes", True),
        ("orchestrator", "uv.lock", False),  # not committed (ADR-0002)
        ("orchestrator", "pyproject.toml", True),
    ],
)
def test_real_rules_encode_the_role_table(role, path, expected):
    assert is_allowed(role, path, load_rules(RULES_FILE)) is expected


# --- load_rules validation ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    ["", "- a\n- b\n", "roles: [a]\n", "roles:\n  r: not-a-list\n", "roles:\n  r: [1, 2]\n"],
)
def test_load_rules_rejects_malformed_files(tmp_path, text):
    path = tmp_path / "rules.yml"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(ValueError, match="roles"):
        load_rules(path)


# --- main ---------------------------------------------------------------------------------------


def test_unknown_role_exit_2(capsys, monkeypatch):
    def unexpected(base: str) -> list[str]:
        raise AssertionError("must not diff for an unknown role")

    monkeypatch.setattr(check_ownership, "changed_files", unexpected)
    assert main(["--branch", "agent/not-a-role/topic", "--base", "main"]) == 2
    err = capsys.readouterr().err
    assert "not-a-role" in err
    assert "core-dev" in err  # lists the known roles


def test_non_agent_branch_exit_0(monkeypatch):
    def unexpected(base: str) -> list[str]:
        raise AssertionError("must not diff for a non-agent branch")

    monkeypatch.setattr(check_ownership, "changed_files", unexpected)
    assert main(["--branch", "main"]) == 0
    assert main(["--branch", "feature/x", "--base", "origin/main"]) == 0


def test_agent_branch_violations_exit_1(capsys, monkeypatch):
    monkeypatch.setattr(
        check_ownership,
        "changed_files",
        lambda base: ["src/backend/integrate_ui/api/app.py", "src/web/src/App.tsx"],
    )
    assert main(["--branch", "agent/core-dev/health", "--base", "main"]) == 1
    captured = capsys.readouterr()
    assert "src/web/src/App.tsx" in captured.err
    assert "core-dev" in captured.err
    assert "src/backend/integrate_ui/api/app.py" not in captured.err


def test_agent_branch_within_ownership_exit_0(monkeypatch):
    monkeypatch.setattr(
        check_ownership, "changed_files", lambda base: ["src/backend/integrate_ui/api/app.py"]
    )
    assert main(["--branch", "agent/core-dev/health", "--base", "main"]) == 0


def test_reviewer_may_not_change_anything(monkeypatch):
    monkeypatch.setattr(check_ownership, "changed_files", lambda base: ["README.md"])
    assert main(["--branch", "agent/reviewer/notes", "--base", "main"]) == 1


def test_main_passes_base_to_changed_files(monkeypatch):
    seen: list[str] = []

    def record(base: str) -> list[str]:
        seen.append(base)
        return []

    monkeypatch.setattr(check_ownership, "changed_files", record)
    assert main(["--branch", "agent/qa/e2e", "--base", "origin/dev"]) == 0
    assert seen == ["origin/dev"]


def test_main_defaults_branch_to_current_git_branch(repo, monkeypatch):
    put(repo, "a.txt", "a\n")
    commit_all(repo, "base")
    git(repo, "switch", "-q", "-c", "agent/qa/e2e")
    put(repo, "tests/e2e/ok.spec.ts", "x\n")
    put(repo, "src/backend/bad.py", "x\n")
    commit_all(repo, "work")

    assert main(["--base", "main"]) == 1  # qa owns tests/e2e but not src/backend


# --- branch resolution: detached HEAD and malformed agent branches ------------------------------


@pytest.fixture
def no_diff(monkeypatch):
    """Fail the test if main() asks for a diff (it must exit before that)."""

    def unexpected(base: str) -> list[str]:
        raise AssertionError("must not diff")

    monkeypatch.setattr(check_ownership, "changed_files", unexpected)


@pytest.fixture
def detached(repo, monkeypatch):
    """A repo whose HEAD is detached, with GitHub's branch env vars unset."""
    put(repo, "a.txt", "a\n")
    commit_all(repo, "base")
    git(repo, "switch", "-q", "--detach")
    monkeypatch.delenv("GITHUB_HEAD_REF", raising=False)
    monkeypatch.delenv("GITHUB_REF_NAME", raising=False)
    return repo


def test_detached_head_without_env_exit_2(detached, capsys, no_diff):
    assert main(["--base", "main"]) == 2
    assert "--branch" in capsys.readouterr().err


def test_detached_head_uses_github_head_ref(detached, capsys, monkeypatch):
    monkeypatch.setenv("GITHUB_HEAD_REF", "agent/qa/e2e")
    monkeypatch.setattr(
        check_ownership,
        "changed_files",
        lambda base: ["tests/e2e/ok.spec.ts", "src/backend/bad.py"],
    )
    assert main(["--base", "main"]) == 1
    err = capsys.readouterr().err
    assert "src/backend/bad.py: not owned by role 'qa'" in err
    assert "tests/e2e/ok.spec.ts" not in err


def test_detached_head_falls_back_to_github_ref_name(detached, capsys, monkeypatch):
    monkeypatch.setenv("GITHUB_REF_NAME", "agent/qa/e2e")
    monkeypatch.setattr(check_ownership, "changed_files", lambda base: ["src/backend/bad.py"])
    assert main(["--base", "main"]) == 1
    assert "role 'qa'" in capsys.readouterr().err


def test_github_head_ref_wins_over_ref_name(detached, capsys, monkeypatch):
    monkeypatch.setenv("GITHUB_HEAD_REF", "agent/core-dev/x")
    monkeypatch.setenv("GITHUB_REF_NAME", "12/merge")
    monkeypatch.setattr(check_ownership, "changed_files", lambda base: ["src/web/bad.ts"])
    assert main(["--base", "main"]) == 1
    assert "role 'core-dev'" in capsys.readouterr().err


def test_detached_head_with_non_agent_env_branch_exit_0(detached, monkeypatch, no_diff):
    monkeypatch.setenv("GITHUB_HEAD_REF", "feature/x")
    assert main(["--base", "main"]) == 0


def test_empty_github_head_ref_is_ignored(detached, monkeypatch):
    # GitHub sets GITHUB_HEAD_REF to "" on non-pull-request events.
    monkeypatch.setenv("GITHUB_HEAD_REF", "")
    monkeypatch.setenv("GITHUB_REF_NAME", "main")
    assert main(["--base", "main"]) == 0


def test_explicit_branch_beats_env(detached, monkeypatch, no_diff):
    monkeypatch.setenv("GITHUB_HEAD_REF", "agent/qa/e2e")
    assert main(["--branch", "main", "--base", "main"]) == 0


@pytest.mark.parametrize("branch", ["agent/core-dev", "agent/qa-e2e", "agent/", "agent//x"])
def test_malformed_agent_branch_exit_2(branch, capsys, no_diff):
    assert main(["--branch", branch, "--base", "main"]) == 2
    err = capsys.readouterr().err
    assert branch in err
    assert "agent/<role>/<topic>" in err


@pytest.mark.parametrize("branch", ["main", "feature/x", "agents/core-dev/x", "agent-x/y/z"])
def test_non_agent_branch_names_exit_0(branch, no_diff):
    assert main(["--branch", branch, "--base", "main"]) == 0
