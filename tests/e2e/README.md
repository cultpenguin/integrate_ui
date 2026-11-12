# Browser suites: e2e, accessibility, visual

Owner: qa. One Playwright setup for three suites, decided here because none existed (ROADMAP Phase 1: "the
e2e/visual runner configuration location is not decided"):

| Folder | Playwright project | What |
|---|---|---|
| `tests/e2e/` | `e2e` | flows end to end, keyboard-only paths, the setup itself (`playwright.config.ts`, `fixtures.ts`, `package.json`) |
| `tests/a11y/` | `a11y` | axe-core scans of key screens, light and dark |
| `tests/visual/` | `visual` | screenshot comparisons; baselines in `tests/visual/__screenshots__/` |

The specs in `tests/a11y` and `tests/visual` import everything (also `Page`, `AxeBuilder`) from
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
trio, about 70 kB, h5py only).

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
version). The New prior page has none (its error summary links are 24 px high since 2026-11-11).

## Visual

What would make pixels depend on the machine is pinned in the spec: the fonts (the design tokens name system fonts;
the visual tests load a same-origin stylesheet that sets both to DejaVu Sans / DejaVu Sans Mono, the app's CSP
allows no inline style), the cost estimate (the server's measured timings are replaced on the wire by fixed numbers;
the texts stay the app's), the random seed (masked) and the caret. The baselines were made on Ubuntu 26.04 with the
Chromium of Playwright 1.65.0. CI (ubuntu-24.04) does **not** run the visual project yet: whether its pixels match
those baselines is untested, and the CI workflow may only use checkout/setup-node/setup-uv, so it cannot upload new
baselines as artifacts. Update after a deliberate visual change, and look at every changed image before committing:

```bash
npm --prefix tests/e2e run e2e -- --project=visual --update-snapshots
```

## CI

`.github/workflows/ci.yml`, job `wheel` (it has the built UI and the pinned library installed): installs this
package and Chromium with its system dependencies, then runs `--project=e2e --project=a11y` with one worker.

## Coverage (2026-11-12)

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

The seed and Copy-as-Python golden of the four generators is a pytest golden: `tests/golden/prior_generic/`.
