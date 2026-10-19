# ADR-0001: One TypeScript UI, two shells

## Context

integrate-ui is a workbench for the `integrate_module` library (probabilistic EM inversion). The
owner first asked for two user interfaces: a native desktop app and a web app. The deciding forces
are state-of-the-art interaction quality, consistency between the two UIs, and long-term
maintainability. Linked views (map, section, sounding, QC) must stay responsive at 10^5 to 10^6
points. See `docs/PLAN.md` section 3 for the full comparison.

Options considered:

- **A. One TypeScript UI, two shells.** One web UI (React, TypeScript, WebGL/Canvas) served by a
  local Python backend. The same UI runs in a browser and inside a native desktop shell.
- **B. Native Qt desktop plus a separate web UI.** Two truly different UIs.
- **C. Pure-Python single UI** (Trame, NiceGUI, Panel or similar).

## Decision

We choose **option A**: one TypeScript UI with two shells.

- Web: `integrate-ui serve` runs a local server and the browser talks to it.
- Desktop: a native window wrapping the same UI (shell chosen by a Phase 0 spike: pywebview,
  Tauri 2 with a Python sidecar, or Qt WebEngine).
- The backend is Python (FastAPI plus pydantic) and is the only code that imports `integrate`.
- The UI talks to the backend through a typed client generated from the OpenAPI and JSON Schema
  contract; UI code never hand-writes an API type.

Alternatives rejected:

- **B (Qt plus web)** means writing every widget and view twice and policing parity between the
  two UIs forever. Interactive rendering at 10^5 to 10^6 points is also harder in
  pyqtgraph/vispy than with WebGL.
- **C (pure Python)** is the cheapest to maintain for Python-only contributors, but it has the
  lowest ceiling for interaction quality and large linked views, and the frameworks limit what we
  can build.

## Consequences

- UI code is written once, and parity between the web and desktop deliverables holds by
  construction.
- The WebGL and Canvas ceiling gives the best linked-view performance of the three options.
- We take on a TypeScript toolchain (Node, npm, Vite, vitest) and a UI that Python-only
  maintainers cannot edit directly. AI agents carry most TypeScript work and humans review it.
- The backend, API contract, design system and parity machinery would be identical under B or C,
  so reversing this decision later would not discard the backend.
- The desktop shell stays open until its spike; the default path is pywebview first, Tauri only if
  installers and auto-update justify the extra weight.

Update 2026-10-19 (Phase 0 exit): the technologies named above (React, TypeScript, Vite, vitest, FastAPI,
pydantic) are working defaults; `docs/PLAN.md` section 4 still marks them as candidates, and the Phase 0
spikes did not test the choice of React or Vite. What the spikes did propose is in ADR-0004 (desktop shell),
ADR-0005 (rendering stack), ADR-0006 (forms) and ADR-0007 (array transfer), all four with Status Proposed,
not decided. This ADR's decision (option A) does not depend on them.

## Status

Accepted, 2026-10-18.
