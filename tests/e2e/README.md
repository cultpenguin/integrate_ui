# Browser suites: e2e, accessibility, visual, frame budgets

Owner: qa. One Playwright setup for four suites, decided here because none existed (ROADMAP Phase 1: "the
e2e/visual runner configuration location is not decided"):

| Folder | Playwright project | What |
|---|---|---|
| `tests/e2e/` | `e2e` | flows end to end, keyboard-only paths, the setup itself (`playwright.config.ts`, `fixtures.ts`, `package.json`) |
| `tests/a11y/` | `a11y` | axe-core scans of key screens, light and dark |
| `tests/visual/` | `visual` | screenshot comparisons; baselines in `tests/visual/__screenshots__/` |
| `tests/perf/browser/` | `perf` | real-browser frame times against the AGENT.md §6 budgets (not run by CI) |

The specs in `tests/a11y`, `tests/visual` and `tests/perf/browser` import everything (also `Page`, `AxeBuilder`) from
`tests/e2e/fixtures.ts`: Playwright and axe are installed only in `tests/e2e/node_modules`. Their tiny
`package.json` files only mark the folders as ES modules.

## How a test runs

Each test starts its own server on a free port with a fresh empty project folder in the system temp folder:
`uv run --no-sync integrate-ui serve <tmp> --port 0 [--read-only]` from the project root (`fixtures.ts`). The server
serves the built UI from `src/web/dist`, so **build the UI first**. Nothing is shared between tests (no job, preview
cache or project); the folder is deleted afterwards. The real library runs in the server's workers; runs are small
(N = 1000, a few kB) and the one large run (N = 2,000,000) is cancelled at its first progress report.

A spec can start from a non-empty project: `test.use({ projectScript: "make_explore_project.py" })` runs that script
of `tests/e2e` on the folder before the server starts (`make_explore_project.py`: a 60-sounding DATA / PRIOR / POST
trio, about 70 kB, h5py only). `projectArgs` adds arguments after the folder. `make_view3d_project.py`: the 3D tab's
trio (80 soundings; `/M1` log-scale with LogStd and Std and 7 cells without an uncertainty, `/M2` discrete with
Entropy, `/M3` without any uncertainty, `/M4` with a Std the library refuses to read, `/M5` with a flat Std; about
120 kB), with `--expect` (prints the p5 / p95 and extents the 3D rail
must show, from numpy) and `--perf NX NY NZ` (viz-dev's `hexModel` as files, for the frame budgets).
`view3d.ts` holds the shared steps of the 3D specs (open the tab, build at the suggested stride, the rail's
locators, hovering a prism).

`read_prior.py` reads a PRIOR the app wrote (h5py only: the provenance attribute and SHA-256 of `/M*`) for the
checks the page does not show.

Versions are pinned exactly in `package.json` (`@playwright/test` 1.65.0, `@axe-core/playwright` 4.14.0) with a
committed `package-lock.json`; the browser is the Chromium build of that Playwright version.

## Run

From the project root, with the Python environment synced (`uv sync`):

```bash
npm --prefix src/web ci && npm --prefix src/web run build      # the UI the server serves
npm --prefix tests/e2e ci
npm --prefix tests/e2e exec -- playwright install chromium     # once per Playwright version (~130 MB)
npm --prefix tests/e2e run e2e                                 # all projects, about 1 min with 2 workers
npm --prefix tests/e2e run e2e -- --project=a11y               # one project
QA_PERF_GL=swiftshader npm --prefix tests/e2e run e2e -- --project=perf   # frame budgets (skipped without QA_PERF_GL)
npm --prefix tests/e2e run typecheck                           # strict TypeScript of all specs
```

Environment overrides: `INTEGRATE_UI_E2E_SERVE` (default `uv run --no-sync integrate-ui`) and
`INTEGRATE_UI_E2E_PYTHON` (default `uv run --no-sync python`), e.g. to test an installed wheel.
Failures keep a trace and a screenshot in `tests/e2e/test-results/` (`npx playwright show-trace <zip>`).

## Known product bugs (`test.fail`)

A test that documents a reported bug is marked `test.fail(...)`: it passes while the bug is there and fails as
soon as the bug is fixed, which is the signal to delete the `test.fail` line. `QA_SHOW_KNOWN_BUGS=1` runs them as
normal tests, to see the failure. Current ones: none (the Escape and focus-loss bugs of the run bar were fixed
2026-11-11; their tests now pass as normal tests).

## Accessibility

Gate: zero serious or critical axe violations of the WCAG 2.0/2.1 A and AA rules on the whole page. The WCAG 2.2 AA
rules run too; their findings are test annotations (`wcag22`), not failures (AGENT.md says "WCAG AA" without a
version). The New prior page has none (its error summary links are 24 px high since 2026-11-11). The 3D tab with
"Transparency from uncertainty" off, on (LogStd and Entropy), disabled with its reason (without and with the
library's note line) and with the flat-range reason has none either (2026-11-13).

## Visual

What would make pixels depend on the machine is pinned in the spec: the fonts (the design tokens name system fonts;
the visual tests load a same-origin stylesheet that sets both to DejaVu Sans / DejaVu Sans Mono, the app's CSP
allows no inline style), the cost estimate (the server's measured timings are replaced on the wire by fixed numbers;
the texts stay the app's), the random seed (masked) and the caret. The baselines were made on Ubuntu 26.04 with the
Chromium of Playwright 1.65.0. CI (ubuntu-24.04) does **not** run the visual project yet: whether its pixels match
those baselines is untested, and the CI workflow may only use checkout/setup-node/setup-uv, so it cannot upload new
baselines as artifacts. The 3D canvas baselines (`view3d-canvas-*`) are WebGL pixels of the software renderer
(SwiftShader, headless Chromium's default); a GPU renderer draws other pixels. Update after a deliberate visual change,
and look at every changed image before committing:

```bash
npm --prefix tests/e2e run e2e -- --project=visual --update-snapshots
```

## CI

`.github/workflows/ci.yml`, job `wheel` (it has the built UI and the pinned library installed): installs this
package and Chromium with its system dependencies, then runs `--project=e2e --project=a11y` with one worker. The
`perf` project is not run there (frame times of a shared runner's software renderer are not a stable gate).

## Coverage (2026-11-13)

New prior page (`docs/design/prior-generic.md`, `module-form.md`, ADR-0014):

- `e2e/prior-generic.spec.ts`: empty project, preview and its caption, a N = 1000 run, the done text, the run bar's
  `Library call:` label and its closed `Show Python` (ADR-0016), Copy as Python inside the open disclosure says
  `Copied.` and copies exactly the text shown, which equals the provenance's call, Open shows the PRIOR view with
  `integrate_ui_provenance`, the `new` mark, a second run is placed at `_2`; cancelling a N = 2,000,000 run after
  Run anyway leaves no file and no `.integrate-ui-staging`; `--read-only` hides Run, says why, still previews and
  copies (from the open disclosure).
- `e2e/prior-generic-keyboard.spec.ts`: module-form §7 keyboard-only path (Tab order with the run's and the
  preview's `Show Python` summaries; the run's opens with Enter and with Space, then Copy as Python is the next Tab
  stop, and has none while closed; Enter does not submit, Advanced with Space, Ctrl/Cmd+Enter keeps the field's
  focus, error summary focus and link, confirm, Do not run, Escape, Run anyway, Cancel, Run, Open; the preview has no
  Tab stop above 900 px), the focus moves of the run bar (Run to the Cost estimate group, Run anyway to Cancel, Do
  not run / Escape / Cancel back to Run), and a visible focus outline on every stop in light and dark.
- `a11y/prior-generic.spec.ts`: axe in light and dark, states pristine, the run's and the preview's
  `Show Python` open, errors with Advanced open, done.
- `visual/prior-generic.spec.ts`: the form column pristine and with errors + Advanced open, light and dark (run bar
  with the folded Python since 2026-11-12).

Explore (`docs/design/explore-profile.md`, panel layout):

- `e2e/explore-layout.spec.ts`: map | section | sounding in one row at 1920 px (1 : 1.4 : 1, sounding panels 240 px),
  map | section with the sounding full width below at 1000 px (panels 300 px), back to one row on resize; DOM order
  map, section, sounding; the section's `Library call: integrate.plot_profile` and its closed `Show Python` with
  Copy as Python inside.

3D tab, "Transparency from uncertainty" (`docs/design/view-3d.md` §3.1, §4, §8):

- `e2e/view3d-uncertainty.spec.ts`: a real build of `/M1` (LogStd auto-chosen): off by default (rows disabled, no
  overlay line, caption note or summary sentence; the view state has the field with `on: false` and p5 / p95);
  ticked: the overlay `Faded by LogStd (app option)`, the caption note, the hint and summary sentences with the
  p5 / p95 of numpy and the 7-cell sentence, the outputs and `aria-valuetext`; the hover readout's LogStd and drawn
  opacity checked against the §3.1 rule (K = 16 levels) at strength 0.8 and 0.65; Strength by keyboard (0.65, 0,
  1); Solid below up, Faded above down to it (no crossing), to its end, Default range back; Copy view state; the
  statistic select to Std with the keyboard (a rebuild: focus stays, on and strength kept, Std's p5 / p95, both
  calls on two lines in Show Python, not stale; Std's log-spaced slider ends exact) and back to LogStd; a readout
  never names a cell at opacity 0; unticked: every addition gone. `/M2`: Entropy, no select or range, the hint at
  0.8, 1, 0 and 0.5, the summary's `strength 0, no fading.`, the view state with `range: null`. `/M3`: the checkbox
  disabled with its reason (`aria-describedby`), no note line. `/M4`: Std chosen in the rail is refused by the
  library: the job is done (no alert), the rail reads `No uncertainty for this build.` and `The library could not
  read the uncertainty: ... /M4/Std is NaN for all selected soundings`, `aria-describedby` is reason then note,
  the focus is on the reason paragraph (`tabindex="-1"`, not a Tab stop), one library call, no
  `uncertainty_opacity` in the view state. `/M5`: the flat-range reason, on the checkbox too, range controls
  disabled.
- `e2e/view3d-uncertainty-keyboard.spec.ts`: the §4 Tab order (off: checkbox -> Vertical exaggeration; on: checkbox,
  Uncertainty statistic, Solid below, Faded above, Default range, Strength, Vertical exaggeration), Space on the
  checkbox, the sliders by keys with their `aria-valuetext`, Default range by Enter keeps the focus, a visible focus
  outline on each new stop; the discrete model's checkbox -> Strength -> Vertical exaggeration.
- `a11y/view3d-uncertainty.spec.ts`: axe in light and dark with the option off, on (LogStd, Show Python and the
  column table open), on (Entropy), the checkbox disabled with its reason and no note, the flat range, and the
  checkbox disabled with the reason and the library's note (the focus on the reason, with its outline).
- `visual/view3d-uncertainty.spec.ts`: the rail with the option on, the canvas off and on, light and dark.
- `perf/browser/view3d-uncertainty.perf.spec.ts`: time to the next frame of toggle, Strength, Solid below / Faded
  above, Default range and an orbit step, and the drag-orbit frame time, on viz-dev's 1600-column fixture at the
  suggested stride, with the triangles drawn and where the time goes (tests/perf/README.md).

The seed and Copy-as-Python golden of the four generators is a pytest golden: `tests/golden/prior_generic/`.

Note: the New-prior specs (`e2e/prior-generic*.spec.ts`, `a11y/prior-generic.spec.ts`) are `describe.skip`: New prior is hidden in the posterior-only UI (owner decision 2026-11-19); re-enable when App.tsx drops postOnly.
