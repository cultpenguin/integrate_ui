"""Tests for the Claude Code agent definitions (.claude/agents), commands (.claude/commands) and ADR-0003.

Every check reads the real files: the agent files, the ownership yml, AGENT.md and the real parity
scanner. Nothing is mocked. AGENT.md section 4 stays the single source of truth for the roles.
"""

import re
from pathlib import Path

import pytest
import yaml
from test_check_ownership import agent_md_roles  # the one parser for the section 4 role names

from tools import parity_scan
from tools.check_ownership import is_allowed, load_rules

REPO = Path(__file__).resolve().parents[2]
AGENTS_DIR = REPO / ".claude" / "agents"
COMMANDS_DIR = REPO / ".claude" / "commands"
ADR = REPO / "docs" / "decisions" / "ADR-0003-agent-definitions.md"
ADR_TEMPLATE = REPO / "docs" / "decisions" / "TEMPLATE.md"
RULES_FILE = REPO / ".github" / "agent-ownership.yml"
AGENT_MD = REPO / "AGENT.md"

# Claude Code subagent frontmatter, verified in ADR-0003. `name` and `description` are required.
# Unknown keys are ignored by Claude Code without an error, so a typo would fail silently: the
# tests pin the key set instead. No `model` key: agents inherit the main session's model.
REQUIRED_KEYS = {"name", "description", "tools"}
SECTIONS = ["Role", "Owns", "Must not", "Before you start", "Report format"]
REPORT_ITEMS = ["done", "files touched", "risks", "open questions", "next"]

WRITER_TOOLS = ["Read", "Grep", "Glob", "Write", "Edit", "Bash"]
EXPECTED_TOOLS = {
    "reviewer": ["Read", "Grep", "Glob", "Bash"],
    "ux-architect": WRITER_TOOLS,
    "docs-writer": WRITER_TOOLS,
    "parity-scout": WRITER_TOOLS,
    "core-dev": [*WRITER_TOOLS, "WebFetch"],
    "web-dev": [*WRITER_TOOLS, "WebFetch"],
    "viz-dev": [*WRITER_TOOLS, "WebFetch"],
    "desktop-dev": [*WRITER_TOOLS, "WebFetch"],
    "qa": [*WRITER_TOOLS, "WebFetch"],
}

PARITY_COMMAND = (
    "PYTHONDONTWRITEBYTECODE=1 uv run python tools/parity_scan.py diff "
    "--against docs/parity/api_snapshot.json"
)


# --- helpers ------------------------------------------------------------------------------------


def agent_files() -> list[Path]:
    return sorted(AGENTS_DIR.glob("*.md"))


def split_frontmatter(path: Path) -> tuple[dict, str]:
    text = path.read_text(encoding="utf-8")
    match = re.fullmatch(r"---\n(.*?)\n---\n(.*)", text, re.DOTALL)
    assert match, f"{path.name}: missing '---' YAML frontmatter"
    meta = yaml.safe_load(match.group(1))
    assert isinstance(meta, dict), f"{path.name}: frontmatter is not a mapping"
    return meta, match.group(2)


def sections(body: str) -> dict[str, str]:
    """Body split on `## ` headings: heading text -> stripped section text (in file order)."""
    parts = re.split(r"^## (.+)$", body, flags=re.MULTILINE)
    return {heading.strip(): text.strip() for heading, text in zip(parts[1::2], parts[2::2])}


def agent_md_section(number: int) -> str:
    text = AGENT_MD.read_text(encoding="utf-8")
    return text.split(f"## {number}.", 1)[1].split("\n## ", 1)[0]


def table_rows(section: str) -> list[list[str]]:
    """Cells of every Markdown table row that has a backticked token in its first cell."""
    rows = []
    for line in section.splitlines():
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.split("|")[1:-1]]
        if re.search(r"`([^`]+)`", cells[0]):
            rows.append(cells)
    return rows


def first_token(cell: str) -> str:
    match = re.search(r"`([^`]+)`", cell)
    assert match
    return match.group(1)


def role_table() -> dict[str, tuple[str, str]]:
    """AGENT.md section 4: role -> (Owns cell, Must NOT cell), same first-token rule as the guard."""
    return {
        first_token(cells[0]): (cells[1], cells[2]) for cells in table_rows(agent_md_section(4))
    }


def module_ids() -> list[str]:
    """AGENT.md section 2: module ids, the first backticked token of each table row."""
    return [first_token(cells[0]) for cells in table_rows(agent_md_section(2))]


def definition_of_done() -> list[str]:
    paragraph = re.search(
        r"^Definition of done \(user-visible feature\): (.+?)\n(?:Each agent|\n|$)",
        agent_md_section(5),
        re.DOTALL | re.MULTILINE,
    )
    assert paragraph, "AGENT.md section 5: definition-of-done paragraph not found"
    items = " ".join(paragraph.group(1).split()).rstrip(".").split(" · ")
    assert len(items) == 7
    return items


ROLES = sorted(set(agent_md_roles()) - {"orchestrator"})


# --- the real inputs are what we think they are -------------------------------------------------


def test_role_table_parser_agrees_with_the_ownership_guard_parser():
    assert list(role_table()) == agent_md_roles()
    assert len(role_table()) == 10


# --- which agent files exist --------------------------------------------------------------------


def test_every_ownership_role_has_agent_file():
    roles = set(load_rules(RULES_FILE)) - {"orchestrator"}
    stems = {path.stem for path in agent_files()}
    assert not roles - stems, f"roles without an agent file: {sorted(roles - stems)}"
    assert "orchestrator" not in stems  # the orchestrator is the main session, not a subagent


def test_no_agent_file_without_ownership_role():
    roles = set(load_rules(RULES_FILE))
    stems = {path.stem for path in agent_files()}
    assert not stems - roles, f"agent files without an ownership role: {sorted(stems - roles)}"


def test_roles_named_in_agent_md():
    assert {path.stem for path in agent_files()} == set(ROLES)
    assert len(ROLES) == 9


# --- frontmatter --------------------------------------------------------------------------------


@pytest.mark.parametrize("role", ROLES)
def test_frontmatter_keys_and_name_matches_stem(role):
    meta, _ = split_frontmatter(AGENTS_DIR / f"{role}.md")
    assert set(meta) == REQUIRED_KEYS, "unknown or missing frontmatter keys (no `model` field)"
    assert meta["name"] == role
    assert isinstance(meta["tools"], str)
    assert all(meta["tools"].split(", ")), "tools is a comma+space separated list"


@pytest.mark.parametrize("role", ROLES)
def test_description_starts_with_use_when(role):
    meta, _ = split_frontmatter(AGENTS_DIR / f"{role}.md")
    description = meta["description"]
    assert isinstance(description, str)
    assert description.startswith("Use when "), description
    assert description.endswith("."), description
    assert len(re.split(r"(?<=[.!?])\s", description.strip())) == 1, "exactly one sentence"


@pytest.mark.parametrize("role", ROLES)
def test_tools_are_minimal_per_role(role):
    meta, _ = split_frontmatter(AGENTS_DIR / f"{role}.md")
    assert meta["tools"].split(", ") == EXPECTED_TOOLS[role]


def test_reviewer_has_no_write_tools():
    meta, _ = split_frontmatter(AGENTS_DIR / "reviewer.md")
    tools = meta["tools"].split(", ")
    assert tools == ["Read", "Grep", "Glob", "Bash"]
    assert not {"Write", "Edit", "NotebookEdit", "MultiEdit"} & set(tools)


# --- body ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("role", ROLES)
def test_body_has_required_sections(role):
    _, body = split_frontmatter(AGENTS_DIR / f"{role}.md")
    parsed = sections(body)
    assert list(parsed) == SECTIONS
    assert all(text for text in parsed.values()), "no empty section"
    assert len(body.strip().splitlines()) <= 45, "keep agent files short"


@pytest.mark.parametrize("role", ROLES)
def test_owns_and_must_not_match_agent_md_verbatim(role):
    _, body = split_frontmatter(AGENTS_DIR / f"{role}.md")
    parsed = sections(body)
    owns, must_not = role_table()[role]
    assert parsed["Owns"] == owns
    assert parsed["Must not"] == must_not


def owns_paths(role: str) -> list[str]:
    """Backticked tokens of the AGENT.md Owns cell that are paths: every one except role names
    (for example `core-dev` in "co-owned with `core-dev`")."""
    owns = role_table()[role][0]
    return [token for token in re.findall(r"`([^`]+)`", owns) if token not in role_table()]


@pytest.mark.parametrize("role", sorted(role_table()))
def test_owns_cell_and_ownership_yml_cannot_drift(role):
    # AGENT.md section 4 (Owns) and .github/agent-ownership.yml are two copies of one fact (ADR-0008).
    patterns = load_rules(RULES_FILE)[role]
    positive = [pattern for pattern in patterns if not pattern.startswith("!")]
    named = owns_paths(role)
    assert len(named) == len(set(named)), f"{role}: a path is named twice in the Owns cell"
    # Every path named in the cell is covered by a pattern of the role. Exceptions named in the
    # cell ("except `tools/parity_scan.py`") match the broad pattern they are carved out of.
    uncovered = [path for path in named if not is_allowed(role, path, {role: positive})]
    assert not uncovered, f"{role}: in the Owns cell but matched by no yml pattern: {uncovered}"
    # Every positive pattern of the role is named in the cell.
    unnamed = [pattern for pattern in positive if pattern not in named]
    assert not unnamed, f"{role}: in the yml but not named in the Owns cell: {unnamed}"


@pytest.mark.parametrize("role", ROLES)
def test_body_points_to_agent_md(role):
    _, body = split_frontmatter(AGENTS_DIR / f"{role}.md")
    start = sections(body)["Before you start"]
    for required in ("`AGENT.md`", "`docs/STATUS.md`", "`docs/PLAN.md`", f"`agent/{role}/<topic>`"):
        assert required in start, f"{role}: 'Before you start' does not mention {required}"


@pytest.mark.parametrize("role", ROLES)
def test_before_you_start_only_names_files_that_exist(role):
    _, body = split_frontmatter(AGENTS_DIR / f"{role}.md")
    start = sections(body)["Before you start"]
    paths = [
        token
        for token in re.findall(r"`([^`]+)`", start)
        if ("/" in token or token.endswith(".md")) and "<" not in token
    ]
    assert paths
    for token in paths:
        assert (REPO / token.removesuffix("**").rstrip("/")).exists(), f"{role}: {token} not found"


@pytest.mark.parametrize("role", ROLES)
def test_report_format_is_the_five_line_report(role):
    _, body = split_frontmatter(AGENTS_DIR / f"{role}.md")
    items = re.findall(r"^\d+\. (.+)$", sections(body)["Report format"], flags=re.MULTILINE)
    assert items == REPORT_ITEMS


def test_agent_md_still_defines_the_five_line_report():
    assert (
        "5-line report: done / files touched / risks / open questions / next" in agent_md_section(5)
    )


# --- slash commands -----------------------------------------------------------------------------


def test_command_files_are_exactly_the_two_commands():
    assert sorted(path.name for path in COMMANDS_DIR.glob("*")) == [
        "new-feature.md",
        "parity-scan.md",
    ]


@pytest.mark.parametrize(
    ("command", "keys"),
    [("parity-scan", {"description"}), ("new-feature", {"description", "argument-hint"})],
)
def test_command_frontmatter(command, keys):
    meta, _ = split_frontmatter(COMMANDS_DIR / f"{command}.md")
    assert set(meta) == keys
    assert isinstance(meta["description"], str) and meta["description"].strip()


def test_parity_scan_runs_the_scanner_and_states_the_exit_code_contract():
    _, body = split_frontmatter(COMMANDS_DIR / "parity-scan.md")
    assert f"`{PARITY_COMMAND}`" in body
    assert "- 0: no API changes" in body
    assert "- 1: API changes found" in body
    assert "- 2: failure (library import error, bad input)" in body
    assert "one `error:` line on stderr" in body
    assert "not as an API change" in body


def test_parity_scan_command_points_at_real_files():
    assert (REPO / "tools" / "parity_scan.py").is_file()
    assert (REPO / "docs" / "parity" / "api_snapshot.json").is_file()


def test_real_scanner_failure_matches_the_documented_exit_2(tmp_path, capsys):
    # The command tells the reader that exit 2 is a failure with one `error:` line on stderr.
    code = parity_scan.main(["diff", "--against", str(tmp_path / "missing.json")])
    captured = capsys.readouterr()
    assert code == 2
    assert captured.err.startswith("error: ")
    assert len(captured.err.strip().splitlines()) == 1
    assert captured.out == ""


def test_new_feature_lists_the_valid_modules_from_agent_md():
    meta, body = split_frontmatter(COMMANDS_DIR / "new-feature.md")
    lines = body.strip().splitlines()
    assert "`$ARGUMENTS`" in lines[0], "the command plans a feature for the module in $ARGUMENTS"
    guard = next(line for line in lines if line.startswith("If `$ARGUMENTS`"))
    assert "stop and ask" in guard
    assert meta["argument-hint"] == "<module>"
    line = next(line for line in body.splitlines() if line.startswith("Valid modules"))
    assert re.findall(r"`([^`]+)`", line) == module_ids()
    assert len(module_ids()) == 9


def test_new_feature_prints_the_definition_of_done_and_the_handoff_chain():
    _, body = split_frontmatter(COMMANDS_DIR / "new-feature.md")
    for item in definition_of_done():
        assert f"- [ ] {item}" in body, f"definition-of-done item missing: {item}"
    chain = (
        "parity-scout → orchestrator → ux-architect / core-dev → web-dev / viz-dev / desktop-dev "
        "→ qa → reviewer → merge"
    )
    assert chain in body
    assert "agent/<role>/<topic>" in body
    assert "one git worktree per task" in body
    assert "`core-dev`" in body and "merged first" in body


# --- ADR-0003 -----------------------------------------------------------------------------------


def test_adr_follows_the_template():
    template = [
        line
        for line in ADR_TEMPLATE.read_text(encoding="utf-8").splitlines()
        if line.startswith("## ")
    ]
    text = ADR.read_text(encoding="utf-8")
    assert text.startswith("# ADR-0003: ")
    assert [line for line in text.splitlines() if line.startswith("## ")] == template
    assert re.search(r"^Accepted, 2026-10-18\.$", text, re.MULTILINE)


def test_adr_records_verified_facts_with_honest_provenance():
    text = ADR.read_text(encoding="utf-8")
    flat = " ".join(text.split())
    assert (
        "obtained via the claude-code-guide agent during Phase 0 (2026-10-18); "
        "not re-verified by the implementer"
    ) in flat
    for fact in (
        "`name`",
        "`description`",
        "`tools`",
        "`PreToolUse`",
        "`agent_type`",
        "`agent_id`",
        "`tool_input.file_path`",
        "`.claude/skills/<name>/SKILL.md`",
        "tools/check_ownership.py",
    ):
        assert fact in text, f"ADR-0003 does not record {fact}"
    assert "CI-only" in text
    assert "read-only by convention" in flat
    assert "NotebookEdit" in text
