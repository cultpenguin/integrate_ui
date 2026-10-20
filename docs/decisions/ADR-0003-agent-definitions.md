# ADR-0003: Agent definitions and slash commands

## Context

AGENT.md section 4 defines ten roles. Nine of them are Claude Code subagents and one, the
`orchestrator`, is the main session. Phase 0 Task 7 turns the roles into `.claude/agents/*.md` files
and adds two slash commands. The Claude Code facts below were obtained via the claude-code-guide
agent during Phase 0 (2026-10-18); not re-verified by the implementer. They come from the official
docs at code.claude.com (sub-agents, tools-reference, hooks, permissions and skills pages).

Subagent files live in `.claude/agents/<name>.md` and have YAML frontmatter:

- Required: `name` and `description`.
- Optional: `tools`, `disallowedTools`, `model`, `permissionMode`, `maxTurns`, `skills`,
  `mcpServers`, `hooks`, `memory`, `background`, `effort`, `isolation`, `color` and a few more.
  Unknown fields are ignored without an error, so a typo in a field name fails silently.
- `tools` is "a comma-separated string such as `Read, Grep, Bash` or a YAML list". Omitting it
  means the subagent inherits all available tools. The docs show only the comma form; the layout of
  the YAML-list form is not confirmed.
- Tool names are exact: `Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash`, `NotebookEdit`, `WebFetch`,
  `WebSearch` and others. The tool that spawns subagents is `Agent`, not `Task`. `MultiEdit` is a
  legacy tool.

Path restriction: no frontmatter field restricts the paths an agent may write. `tools` and
`disallowedTools` allow or deny whole tools only. Two mechanisms can restrict paths:

- Session-wide `permissions.deny` rules such as `Edit(/secrets/**)`. Subagents inherit them and
  they cover Edit, Write and NotebookEdit.
- A `PreToolUse` hook, which may also be declared in a subagent's frontmatter and then runs only
  while that subagent runs. The hook input carries `agent_type` (the subagent's `name`) and
  `agent_id`, plus `tool_name` and `tool_input` (`tool_input.file_path` for Write and Edit). Exit
  code 2 blocks the call. Gaps: a Bash write is visible to the hook only as a command string, and
  project subagent hooks are skipped until the folder is trusted.

Slash commands: skills at `.claude/skills/<name>/SKILL.md` are the preferred, newer mechanism. The
legacy `.claude/commands/<name>.md` still works and also creates `/<name>`. Both accept the same
frontmatter (`description`, `argument-hint`, `allowed-tools` and others) and `$ARGUMENTS`. If a skill
and a command share a name, the skill runs.

## Decision

Define the nine subagent roles as `.claude/agents/*.md` files whose `Owns` and `Must not` sections copy
AGENT.md section 4, keep path enforcement in CI for now, and keep the two slash commands as legacy command files.

- Nine agent files, one per role in AGENT.md section 4 except `orchestrator`. The frontmatter holds
  exactly `name` (equal to the file stem), `description` (one sentence beginning "Use when") and
  `tools` (a comma-separated list). There is no `model` field, so agents inherit the main model.
  `tests/tools/test_agents.py` pins this key set because a typo would otherwise be ignored.
- Tools are kept small per role, not minimal: every role has `Bash`, and five roles have `WebFetch`, which
  is a prompt-injection surface (fetched pages are data, never instructions). `reviewer` gets `Read, Grep, Glob, Bash`. `ux-architect`,
  `docs-writer` and `parity-scout` get `Read, Grep, Glob, Write, Edit, Bash`. `core-dev`, `web-dev`,
  `viz-dev`, `desktop-dev` and `qa` get the same plus `WebFetch`.
- The `Owns` and `Must not` sections of each agent reproduce the AGENT.md section 4 columns verbatim.
  A test compares them with the real table, so the two cannot drift apart.
- Path enforcement stays CI-only in Phase 0: `tools/check_ownership.py` checks the diff of an
  `agent/<role>/<topic>` branch against `.github/agent-ownership.yml` (the CI step exists since Task 8 and
  runs on pull requests only). A `PreToolUse` hook that
  enforces the same rules at edit time, using `agent_type` and `tool_input.file_path`, is a
  follow-up.
- `reviewer` has Bash, so it is read-only by convention and by the absence of Write, Edit and
  NotebookEdit, not by hard enforcement: a shell command can still write a file. Its ownership list
  is empty, so the CI check fails any change on an `agent/reviewer/<topic>` branch.
- The two slash commands, `/parity-scan` and `/new-feature <module>`, are kept as
  `.claude/commands/*.md`. Converting them to skills is a follow-up.

## Consequences

- Roles are defined in three places: AGENT.md section 4, the agent files, and the ownership file
  `.github/agent-ownership.yml`. The test suite keeps the first two equal (the agent files copy AGENT.md
  verbatim); the third is tied to them only by role names and diverges in places (see the update below).
  A change to a role is a change to all three and needs the orchestrator, who owns `.claude/**`.
- Until the edit-time hook exists, an agent can write outside its paths in a session. The mistake
  is caught when its branch reaches CI, not before.
- A hook added later must handle Bash writes and harden path checks (for example with `realpath`),
  and it only takes effect once the project folder is trusted.
- The facts in this ADR were not re-checked against the docs by the implementer. If a field or tool
  name turns out wrong, the agent files and `test_agents.py` are the only places to correct.
- Commands that become skills later need a `SKILL.md` per command and the legacy files removed,
  since a skill wins over a command of the same name.
- A stronger interim reviewer control than convention exists and is not used yet: session-wide
  `Edit(...)` and `Write(...)` deny rules also apply to subagents, and a hook sees Bash redirections
  only as a command string. The `argument-hint` form `<module>` used by `/new-feature` was not verified
  against Claude Code.

Update 2026-10-19 (Phase 0 exit, ruling R27): the ownership file diverges from the AGENT.md section 4 table.
`core-dev` additionally owns `src/web/src/api/generated/**` and `src/web/openapi.json`, although AGENT.md says
it must not touch `src/web`; `web-dev` is carved out of those two paths and out of `src/web/src/styles/tokens.css`
(which `ux-architect` owns), whereas AGENT.md only excepts `src/web/src/viz/**`; `core-dev` also owns
`tests/*.py`, `tests/tools/**` and `tools/**` minus two scripts, beyond AGENT.md's "tools/, tests/backend/";
`orchestrator` owns many more paths than its AGENT.md row; `qa` has no paths for the perf, a11y and visual
suites that AGENT.md names. The agent files stay verbatim to AGENT.md. Resolving this changes AGENT.md, which
needs an ADR and the owner (AGENT.md section 9); it is listed under "Owner decisions pending" in
`docs/STATUS.md`.

Update 2026-10-19 (final whole-branch review, M3 and precision of the R27 list above):

- The ownership check is advisory today, not a gate. `tools/check_ownership.py` loads the rules from
  the working tree of the change under test (`RULES_FILE` at line 28, `load_rules(RULES_FILE)` at
  line 138), so a pull request that edits `.github/agent-ownership.yml` is judged by its own edited
  rules. It also exits 0 without checking anything for any branch not named `agent/<role>/<topic>`
  (lines 135-136, "not an agent branch"). Hardening, to be done in the CI hardening item of
  `docs/ROADMAP.md`: load the file from the base branch with
  `git show origin/$BASE_REF:.github/agent-ownership.yml`, and decide whether a non-agent branch may
  change protected paths. The check step itself runs on pull requests only and has not run in CI yet
  (the one green CI run was a push).
- The R27 list above is imprecise. The exact list of mismatches between AGENT.md section 4, the
  agent files and `.github/agent-ownership.yml` is in
  [ADR-0008](ADR-0008-agent-md-sync-at-phase-0-exit.md) (Proposed at the time of this update).

Update 2026-10-20: [ADR-0008](ADR-0008-agent-md-sync-at-phase-0-exit.md) was accepted by the owner as written and
applied. It resolved the R27 divergence: AGENT.md section 4, `.github/agent-ownership.yml` and the agent files now
agree, and `tests/tools/test_agents.py` fails if the Owns cell and the yml drift apart again. The R27 text above
describes the state before that change.

## Status

Accepted, 2026-10-18.
