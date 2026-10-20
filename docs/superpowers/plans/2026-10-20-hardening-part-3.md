# Local-server hardening, part 3: network bind rule, hostname bind, ADR housekeeping — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Carry out the owner's four decisions of 2026-10-20 (ruling R53): ADR-0009 is Accepted; a non-loopback `--host` is refused unless `--allow-network` is given; a hostname typed to `--host` is allowed; CSP and self-hosted API-docs assets become a gate before the first route that returns user data.

**Architecture:** `cli.py` gains `--allow-network` and decides, from the host type (loopback, wildcard, specific IP, hostname), whether to refuse, warn and which host names to allow. Everything else is documentation: ADR-0009 Status, ADR-0004 (still Proposed) gets the desktop-shell token consequences, ROADMAP gains the CSP gate, STATUS closes the answered owner decisions.

**Tech Stack:** Python argparse, existing `security.normalize_allowed_host`, pytest.

**Spec:** the owner decisions recorded in `.superpowers/sdd/2026-10-20-token-and-project-root/progress.md` (`OWNER DECISIONS (2026-10-20...` and R53); ADR-0009; ADR-0004.

## Decisions (binding)

- **Host kinds** (as the current `cli.py` already classifies them): loopback (`127.0.0.0/8`, `::1`, `localhost`), wildcard (`0.0.0.0`, `::`, empty), specific non-loopback IP, hostname (anything else that passes `normalize_allowed_host`).
- **Refusal:** any host that is not loopback needs `--allow-network`. Without it `serve` exits with code 2 (usage error), prints exactly one stderr line `error: refusing to bind <host>: this exposes the UI and the API (token in clear text) to the network; pass --allow-network to allow it` (use the host as typed, validated: never echo a value containing control characters; an invalid host is a usage error from the existing validation), binds nothing, prints nothing on stdout.
- **With `--allow-network`:** the existing one-line stderr warning stays (clear-text token, local URL hint for wildcard binds, `--allowed-host` hint); a specific IP literal is auto-allowed (as today); a HOSTNAME typed to `--host` is auto-allowed in its normalized lower-case form (new; this fixes the printed URL answering 400); wildcard binds allow only loopback plus explicit `--allowed-host` (as today).
- **Loopback hosts** behave exactly as today (no flag, no warning, `127.0.0.2` auto-allowed, hostnames like `localhost` already in the list).
- `--allow-network` is a plain boolean flag with help text; it never changes the token rules (token still required) and never affects `--allowed-host`.
- Stdout line 1/2 contract unchanged (ADR-0004/-0009). `--port 0`, port validation, bind errors, `create_app()` before the serving print: unchanged.

## Global Constraints

- Only `src/backend/integrate_ui/adapter/` imports `integrate`; `import integrate_ui.cli` stays lazy about the library.
- Existing hardening (host allow-list, token, JSON-only, no CORS, docs under `/api`) stays; the full CI-equivalent gate passes: `uv run ruff check . && uv run ruff format --check . && uv run pytest -W error -q && uv run python tools/check_boundaries.py . && uv run python tools/gen_api.py --check && uv run python tools/gen_design.py --check && npm --prefix src/web run typecheck && npm --prefix src/web test`.
- Do not edit AGENT.md, `docs/design/tokens.json`, ADR-0001..0008 except ADR-0004's allowed addition below. Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit locally; do not push.

## Review Focus

1. Refusal is complete and fail-closed: `0.0.0.0`, `::`, `""`, `192.168.1.5`, `[::1]`-like inputs (loopback: allowed), `myhost.lan`, `LOCALHOST` (loopback), `127.0.0.2` (loopback), `localhost.` (trailing dot: what is it? decide and test), a hostname with uppercase, a punycode name, a name containing `%`, `/`, `:`, whitespace, NUL (usage error), `*` — each with and without `--allow-network`.
2. With `--allow-network`, a typed hostname's printed URL answers 200 for `Host: <name>:<port>` and 400 for any other non-loopback Host; the allow-list never gains a wildcard; `--allowed-host` stays additive; two bad hosts cannot be smuggled through `--host` (comma lists, spaces).
3. The refusal happens BEFORE binding, creating the app, reading the token env var is irrelevant to the order; the env var `INTEGRATE_UI_TOKEN` is still removed from `os.environ` (check where the removal happens relative to the refusal: it must not stay in the environment if `serve` exits early; keep the current behaviour that it is popped first).
4. stderr/stdout hygiene: exactly one stderr line on refusal; the token is never printed on refusal.

---

### Task 1: `--allow-network` and hostname auto-allow

**Files:**
- Modify: `src/backend/integrate_ui/cli.py`
- Test: `tests/backend/test_cli.py` (extend; adjust existing tests that use a non-loopback `--host` to pass `--allow-network`)
- Docs: `README.md` (the "Running the UI" host/network paragraph), `docs/ROADMAP.md` (tick the non-loopback bullet as "refused unless --allow-network"), `docs/STATUS.md`

**Interfaces:**
- Produces: `integrate-ui serve [--host H] [--port P] [--allowed-host NAME ...] [--allow-network]` per the Decisions list.

- [ ] **Step 1: failing tests** for Review Focus 1-4 plus the existing non-loopback tests updated to pass the flag (table: host x flag -> exit code / stderr line / allow-list content). **Step 2:** run, expect FAIL. **Step 3:** implement (reuse `normalize_allowed_host`, `is_loopback`, the existing helpers; keep the code small). **Step 4:** full gate; real check: `serve --host 0.0.0.0 --port 0` exits 2 with one line; with `--allow-network` it starts, prints line 1, warns once, and `curl` with `Host: 127.0.0.1:<port>` + token answers 200 (use a timeout, kill only your own PID). **Step 5:** commit `feat(cli): refuse a non-loopback --host unless --allow-network; allow a typed hostname`.

### Task 2: ADR housekeeping and roadmap gate (docs)

**Files:**
- Modify: `docs/decisions/ADR-0009-local-server-token-and-project-root.md` (Status Accepted, 2026-10-20, owner accepted as written; add the decisions R53 as a short "Owner decisions of 2026-10-20" section and update the non-loopback consequence text), `docs/decisions/ADR-0004-desktop-shell.md` (ADD a short "Update 2026-10-20" section only: the shell generates its own token and passes it as `INTEGRATE_UI_TOKEN` in the child environment, opens the window at `http://127.0.0.1:PORT/#token=...`, sends the token on the readiness probe of `/api/health`, ignores stdout line 2 and the access log, and uses loopback only (no `--allow-network`); Status stays Proposed; do not edit any other line of ADR-0004), `docs/ROADMAP.md` (a gate line before the h5 inspector and any route that returns user data: "CSP and self-hosted API-docs assets (Swagger loads scripts from a CDN today) must be done first (owner decision 2026-10-20)"; tick/adjust the threat-model sub-bullets for the network rule; close the hostname gap), `docs/STATUS.md` (close owner items 8, 9, 10, 11, 12 as decided with the date, renumber the remaining list consistently; keep ADR-0004..0007 owner decisions)
- Test: `uv run pytest tests/tools -q -W error`

- [ ] **Step 1:** make the edits (docs only; every claim must match the code: the `--allow-network` behaviour is built by Task 1, so write it as built only after Task 1 is committed: execute this task after Task 1). **Step 2:** verify links and tests. **Step 3:** commit `docs: accept ADR-0009; record the owner's network, hostname and CSP decisions`.
