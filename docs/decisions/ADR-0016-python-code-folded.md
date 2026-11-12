# ADR-0016: Python code is folded by default

Status: Accepted 2026-11-12 (owner request: "fold 'Copy as Python' wherever possible; the actual code should only
be shown when the user asks for it"). Amends the presentation in ADR-0014 (Copy as Python on module run bars) and of
AGENT.md §9 ("every figure labels the exact library call"), not what is recorded.

## Decision

- Every place in the UI that shows Python code (a library call line, a script, the Copy as Python button) shows by
  default only a one-line plain label that names the library function, e.g.
  `Library call: integrate.plot_profile` followed by a closed disclosure `Show Python`.
- The full call text, the "Copy as Python" button, its "Copied." status and the clipboard-unavailable fallback live
  inside that disclosure (`<details>`), closed by default and on every page load (the open state is not remembered).
- One shared web component renders this pattern; every current display uses it: Explore section caption, module run
  bars (New prior, Run inversion), module previews, the 3D build caption and the Tier-1 library figure caption.
- Nothing changes in what is recorded: the provenance attribute, decision records and the exact call text stay as they
  are, and the call text stays in the DOM inside the disclosure (traceability and screen readers keep access).
- Views that had no Copy as Python (owner decisions 2026-10-22 and 2026-11-10) still have none; they only get the
  folded label where they already showed a call.

## Consequences

- AGENT.md §9 is met by the visible function name plus the folded exact call. Rule 10 (Copy as Python for actions) is
  met by the button inside the disclosure on run bars.
- Browser tests that read the call line or press "Copy as Python" must open the disclosure first; the keyboard Tab
  order gains the `Show Python` summary in place of the button.
