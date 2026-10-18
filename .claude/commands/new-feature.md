---
description: Start a user-visible feature for one product module with the definition of done and the handoff chain from AGENT.md
argument-hint: "<module>"
---

Plan a user-visible feature for the module `$ARGUMENTS`.

Valid modules (AGENT.md section 2): `files`, `data`, `prior`, `forward`, `inversion`, `explore`, `plot`, `pipeline`, `decision`.

If `$ARGUMENTS` is empty or is not one of these, stop and ask which module is meant.

## Handoff chain (AGENT.md section 5)

parity-scout → orchestrator → ux-architect / core-dev → web-dev / viz-dev / desktop-dev → qa → reviewer → merge

- `ux-architect` writes the design contract. `core-dev` writes the spec, API and backend tests and is merged first.
- `web-dev`, `viz-dev` and `desktop-dev` then work in parallel worktrees.
- `qa` adds the e2e, visual, golden, perf and a11y tests, then `reviewer` reviews and the orchestrator merges.

## Definition of done (user-visible feature)

- [ ] design doc updated
- [ ] spec + API + backend tests
- [ ] web (and desktop-affecting changes) implemented
- [ ] parity ledger row updated
- [ ] e2e + visual + (if Tier-2) golden tests pass
- [ ] budgets met
- [ ] user doc note

## How to work

- Use a branch `agent/<role>/<topic>` and one git worktree per task.
- Each agent edits only its own paths (AGENT.md section 4) and ends with a 5-line report: done / files touched / risks / open questions / next.

Print the handoff chain and the checklist above for `$ARGUMENTS`, then name the first step and the role that owns it.
