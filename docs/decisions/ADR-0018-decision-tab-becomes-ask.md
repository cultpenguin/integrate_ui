# ADR-0018: The Decision tab becomes Ask

Status: Accepted 2026-11-27 (owner request: "the query UI should be much simpler … replace Decision with Ask").
Amends the `decision` row of AGENT.md §2 and the Decision cockpit in docs/PLAN.md §6. Plan:
`docs/superpowers/plans/2026-11-27-ask-tab.md`.

## Context

You could ask a question in plain words only from a folded section inside the two steps of the Decision tab. To
get an answer you had to go through the area/volume workflow first. Each section had its own model and key
fields, and the query JSON was never shown. The owner wants something closer to the old Streamlit Query Tool
(`integrate_module/UI_QUERY.md`): type a question and get a probabilistic answer, with the LLM settings out of
the way.

## Decision

- The POST tab **Decision** is renamed **Ask**. Its first and main element is one question box with an **Ask**
  button. That one click translates the question (`query_from_text`) and evaluates it (`query`).
- The answer shows a headline and a map:
  - a probability answer (`constraints`) gives one probability map;
  - a percentile answer (`metric` + `percentiles`) gives one map per percentile.
- Folded and optional under the answer:
  - the LLM's interpretation;
  - the query JSON, which can be **edited** and run again with no LLM call, plus Save and Load;
  - the folded Python (ADR-0016).
- The model is chosen in one app-wide setting, folded by default:
  - a provider key in the server environment is used first, then a local Ollama model;
  - only when neither exists does the setting open and ask;
  - a typed key stays in browser memory for the session only (rule 12) and is never displayed again.
- The earlier Decision features are kept, folded under the answer as **Next steps**: coherent area or lasso,
  volume, comparison and export. They start from the answer's query. The hand-built question form is kept
  there as a way to ask without an LLM.
- The module id stays `decision` (paths, API and records do not change). Only the user-facing name and the
  layout change.

## Consequences

- New backend job kinds `llm_test` (`query_test_llm`) and `percentile` (per-sounding `query_percentile` maps),
  and a shared `GET /api/llm` route. `/api/decision/llm` stays as an alias.
- The Tier-2 probability and percentile maps need golden tests against `query_plot` and
  `query_percentile_plot` (rule 2).
- Browser tests and user docs that refer to the "Decision" tab must be updated.
