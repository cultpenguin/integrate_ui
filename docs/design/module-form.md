# Module form (the pattern of every Phase-4 module)

Status: design contract, 2026-11-10 (ux-architect); owner decisions of 2026-11-10 folded in
([ADR-0014](../decisions/ADR-0014-module-outputs-into-the-project.md), "Amendment 2026-11-10" of ADR-0006). First user: the
generic prior (`prior-generic.md`). Amended 2026-11-12: Python code is folded by default (§5 "Folded Python",
[ADR-0016](../decisions/ADR-0016-python-code-folded.md)). Renderer: the custom React renderer of [ADR-0006](../decisions/ADR-0006-forms.md)
(Accepted 2026-11-10) reading a `ModuleSpec` JSON Schema, its `x-*` vocabulary and `ModuleSpec.rules`. Sources: PLAN §4.2–4.4 and §5.3 "Module forms"; AGENT.md rules 2, 4, 5, 8, 9, 10, 11. Tokens only: every
colour, size and font below is a CSS variable generated from `docs/design/tokens.json`; no new token is needed.

## 1. Layout: form | preview | run bar

```
┌ {Module title}  integrate.{fn}                                                    [Close] ┐
│ {module choice, when the module has several library functions}  Preset [▾] [Apply] [Reset]│
├──────────────────────────────────────────┬─────────────────────────────────────────────────┤
│ Error summary (only after a refused Run) │ Preview                       [✓ Auto] [Update] │
│ ┌ group legend ───────────────────────┐  │  (the library figure or arrays of a small run)  │
│ │ label [unit]  [ control ]           │  │                                                 │
│ │ hint: docstring line · default      │  │  Library calls: integrate.… ▸ Show Python        │
│ └─────────────────────────────────────┘  │                                                 │
│ ▸ Advanced (n)                           │                                                 │
│ Output  name [ PRIOR_….h5 ]              │                                                 │
├──────────────────────────────────────────┤                                                 │
│ Run bar (sticky): estimate · [Run] · Library call: integrate.{fn} ▸ Show Python           │
└──────────────────────────────────────────┴─────────────────────────────────────────────────┘
```

- **Module choice.** One `ModuleSpec` per library function (ADR-0006 amendment). A module with several functions (the
  generic prior's generators) shows a select; changing it switches the spec and carries over the values of fields with
  the same name and type that are valid in the new spec; the others take the new spec's defaults.
- **Width.** Form column `minmax(320px, 480px)`, preview takes the rest. Narrow (one column, media query
  `(max-width: 900px)`): form, run bar (sticky at the bottom of the viewport), preview as a collapsible `<details>`
  with summary "Preview", open by default (the summary is its one Tab stop). Wider (two columns): the preview is a
  `<section>` labelled by its `<h3>` "Preview", not collapsible and with no Tab stop of its own (its controls keep
  theirs). Gaps `--space-4`; groups `--space-3` inside.
- **Surfaces.** Page on `--color-bg`; form, preview and run bar on `--color-surface` with a `--color-border` 1 px edge and
  `--radius-md`. Primary action `.button--primary` (`--color-accent` / `--color-accent-text`). The module's output kind
  colours a 4 px left edge of the heading (`--color-kind-prior`, `-data`, `-forward`, `-post`), never text.
- **Type.** Library names (argument names, call lines, file names) in `--font-mono`; hints in `--size-text-sm`,
  `--color-text-muted`; errors `.field-error` (`--color-danger`). Contrast of all pairs is AA in light and dark (qa checks).
- **DOM order = reading order:** heading, module choice, preset, form groups, Advanced, Output, run bar, preview. The run bar
  belongs to the form column so the action follows the fields it uses.

## 2. How each attribute renders

One field = `<label>` (or `<legend>` for groups of controls), control, hint line, error line. The control carries
`aria-describedby` = hint id + error id (only ids that exist; the spike's dangling-id problem must not come back) and
`aria-invalid="true"` while invalid.

| Schema / `x-*` | Rendering |
|----------------|-----------|
| `title` | label text = the library argument name in `--font-mono` (`RHO_min`), as ADR-0006 says: library terminology |
| `x-unit` | appended to the label in brackets, not mono: `RHO_min [Ω·m]`, `dz [m]`. No unit, no brackets |
| `description` | hint line = the docstring's first sentence. Longer docstrings: a `More` link-button (`aria-expanded`) opens the rest below the hint |
| `default` | hint suffix `Library default: 0.1` shown only while the value differs from it |
| `minimum` … `exclusiveMaximum`, `type: integer` | `<input type=number>` with `min`/`max`/`step` (1 for integers, `any` otherwise); never clamps silently |
| `enum` | `<select>`; option text = the library value (`log-uniform`), no invented labels |
| `type: array` + `items.enum` + `uniqueItems` | checkbox group in a `<fieldset>`, legend = title |
| `type: boolean` | one checkbox, label = title |
| `x-nullable` | the control plus a checkbox `Library default` before it. Checked: the control is disabled, shows the text `library default` and the parameter is **not sent** (the library's own default applies). Unchecking enables the control with the last value or `default`. For an `enum`, instead of a checkbox, the first option `Library default` |
| `x-advanced` | moved into ONE closed `<details>` at the end of the form: summary `Advanced (n)`, n = visible advanced fields; `· k changed` when k differ from the default; `· 1 needs attention` when one is invalid, and then it opens by itself |
| `x-visible-if: {field, in}` | ONE condition per field (one spec per function keeps it so). The field is removed from the DOM while hidden and **not sent**; its value is kept for when it returns. Rules that use it are not evaluated while it is hidden (§3). Focus never moves when fields appear or vanish. The controlling field's hint ends with `chi2 shows NLAY_deg.` (generated from the visibility) |
| `x-widget: file` + `x-file {role, direction: in}` | `<select>` of the project's files of that role (from the project scan), project-relative paths, the newest first; option `none` only when the field is nullable. Empty list: disabled select and the hint `No {ROLE} file in this project.` |
| `x-widget: file` + `x-file {role, direction: out}` | text input for a file NAME (no folder; the file is written in the project root, ADR-0014). `.h5` added when missing. Checked against the scan as the user types (300 ms): see §3 "Name taken". The field is `x-app` (the request carries it as `output`); the backend puts it into the call as the library's output argument (`f_prior_h5=`) |
| `x-widget: h5key` + `x-h5 {file_field, pattern}` | `<select>` of the keys of the file in `file_field` matching `pattern` (`/M{i}` → `/M1 Resistivity`, with the dataset's `name` attribute). Disabled with the hint `Choose the file first.` while that file is empty |
| `x-via-kwargs` | hint suffix `(via **kwargs)` in `--color-text-muted`; no other effect |
| `x-source` | not per field. The run bar's call text (§5, inside `Show Python`) shows every argument that is sent as `integrate.{fn}({arg}=…)` |

**Vocabulary additions** (accepted: ADR-0006 "Amendment 2026-11-10"):
`x-group: "<title>"` (consecutive fields with the same group render in one `<fieldset>` with that legend; the Advanced
details keeps the same group legends inside), `x-presets` on the root (§4), `x-preview` on the root (the parameter overrides
and the figure of the preview, §6) and `x-app: true` for a field that is the app's own and not a library argument (`seed`,
the output name). An `x-app` field renders like the others; its hint starts `Set by integrate-ui, not a library argument.`
The seed appears in the call text as the line `np.random.seed(<seed>)` before the call, the output name as the explicit
output argument. `x-source` uses the module-path form whenever the function is not a top-level `integrate` export.

## 3. Validation and messages

- **When.** A field is checked on change once it has been left (blur) or once Run was pressed; never while the user types
  the first value. Cross-field rules live only in `ModuleSpec.rules` (kinds `le`, `lt`; `params_schema` carries no
  `x-rules`) and are checked whenever either field changes. **A rule is not evaluated while either of its fields is hidden
  by `x-visible-if` or left on "Library default"** (those values are not sent, ADR-0006 amendment). The same checks run
  in the browser (instant) and on the server (authoritative, on preview, estimate and run); the two evaluators share one
  file of test vectors (ADR-0006). Ranges that depend on another field are not expressed; such a choice is left out of
  the spec (ADR-0006 amendment).
- **Texts** (constant, by kind; `{n}` formatted with thousands separators):
  `Enter a number.` · `Enter a whole number.` · `Must be at least {min}.` · `Must be greater than {min}.` · `Must be at most
  {max}.` · `Must be less than {max}.` · `Required.` · `Choose at least one.` · rule `rules[].message` attached to field b
  (`NLAY_max must be at least NLAY_min (3).`). A server error the browser did not predict is shown on its field when the
  server names one, else in the error summary as `The server refused these values.`
- **Name taken** (output file): `A file named {name} already exists in this project.` plus a link-button `Use {name_2}` (the
  next free `_2`, `_3` … name, from the backend). Never an overwrite option. If the name is taken by the time the file is
  placed, the server appends `_2`, `_3`, … itself (ADR-0014) and the done text names the file it wrote. Name rules: letters, digits, `-`, `_`, `.`; no
  folder; `Use a plain file name (letters, digits, - _ .).`
- **Run with errors.** Run stays enabled (a disabled button cannot say why). Pressing it shows the **error summary** at the
  top of the form (`role=alert`, heading `{k} fields need attention`, one link per field that focuses it, opening Advanced
  if needed) and moves focus to the summary heading. The summary disappears when the last error is fixed.

## 4. Presets

- Data, not code: root `x-presets: [{id, title, from, values}]`; `from` names the library example it was taken from
  (`examples/gallery/90_other/integrate_esbjerg.py:51`). Only values the library's examples or docstrings use; the exact
  list per module comes from parity-scout's inventory (`docs/parity/modules/<module>.md`).
- UI: `Preset` select (first option `—`) + `Apply` + `Reset to library defaults`. A select alone would apply on arrow keys in
  some browsers. Applying sets the preset's values, leaves the output name alone, and says (`role=status`)
  `Applied "{title}": {k} values changed.` Reset says `Library defaults restored.` The form remembers the last preset
  only for this session.

## 5. Run bar: estimate, run, progress, cancel, result

The run is a job (rule 9), with the request kind `module` (`{kind: "module", module: "<id>", params, output}`) on the
existing `POST /api/jobs/estimate` and `POST /api/jobs`, and the job state machine of `useJobSlot` (idle → estimating →
confirm → starting → active → done | failed). Texts follow `view-3d.md` §5 and `JobStatusView`.

| State | Run bar shows |
|-------|---------------|
| idle | `Run` (primary), the folded Python (label `Library call: integrate.{fn}` + closed `Show Python`; `Copy as Python` inside it) |
| estimating | `role=status`: `Estimating the cost...` (300 ms after the last valid change; Run waits for it) |
| ready | `About {s_min}–{s_max}, file about {MB} MB, memory about {GB} GB.` and the basis (`extrapolated from the {n}-realization preview`) |
| confirm | when `seconds_max > AUTO_SECONDS` (10 s) or the file > 1 GB: group `aria-label="Cost estimate"`, the same sentence, `Run anyway` (primary) and `Do not run` (focus returns to Run) |
| refused (Run replaced by the text) | `Not enough free disk space ({need} needed, {free} free).` · `Needs about {GB} GB of memory; this computer has {avail} GB available.` · `This project is open read-only; nothing can be written.` (when `can_save` is false or jobs are off; Run is hidden, ADR-0014) · `This project folder is not writable; nothing can be written.` (403). Limits of a module's parameters (prior: `N` at most 2,000,000) are field errors (§3), not refusals |
| running | `Running: {module}: {done} of {total} {unit}` (the library's `progress_callback`), `<progress>` (indeterminate until the first report), elapsed time, `Cancel`. One run per module page at a time |
| done | `role=status`: `Wrote {name} ({MB} MB, {s}).` + `Open {name}` (button); the file list rescans and marks the new file. The folded Python stays; its `Copy as Python` copies this run's text |
| failed | the constant headline by `error_code` and, for `library_error`, the library message with `Copy message` (ADR-0013) |
| cancelled | `hint`: `Cancelled. Nothing was written.` |

- **Values of a run** are those at the click (a snapshot). The form stays editable; while it differs from the running
  snapshot the run bar adds `The form has changed since this run started.`
- **A running module job is not tied to the page**: it survives navigating to files and tabs inside the project (its state
  lives at project level, not in the page); `Close project` with a running job asks `A run is in progress. Cancel it and
  close?`. Nothing of a cancelled or failed run lands in the project.
- **Result registered in the project with provenance** (rule 8; decided 2026-11-10, ADR-0014): the file is written only
  through the module write path (project root, never overwriting, staged under `.integrate-ui-staging/<job id>/`;
  `prior-generic.md` §5) and carries the root attribute `integrate_ui_provenance` inside the h5: a JSON string with
  `schema` (`integrate-ui-provenance/1`), the module id, the exact library call as text (= the Copy as Python text), all
  parameters sent, the seed, the `integrate` version and git SHA, the app version, and the UTC start and end time.
  Nothing else in the library-written file changes; no sidecar file. The inspector shows it under the file's attributes.
- **Call text** (folded, ADR-0016): the run bar shows only the label `Library call: integrate.prior_model_layered`; the
  `Show Python` disclosure holds the full Python text (imports, `np.random.seed(<seed>)`, the call with only the arguments
  that are sent, in schema order, and the explicit output name). There is no separate shortened call line any more: what
  is shown when opened is exactly what is copied and stored in the provenance. Built by the backend (one source for the
  label's function name, the text, the clipboard and the provenance), never by the browser.

### Copy as Python: decided 2026-11-10 (ADR-0014), folded 2026-11-12 (ADR-0016)

Module run bars carry a `Copy as Python` button (`.button`, not primary) inside the run bar's `Show Python` disclosure. It copies the backend's text, the
same text that is stored in the provenance: the imports (`import numpy as np`, `import integrate`), `np.random.seed(<seed>)`,
and the library call with every argument sent and the explicit output name (example: `prior-generic.md` §5). The text is
for the values at the click (or, once a run started, the run's snapshot). Status and fallback as in "Folded Python"
below. Views (Explore, Data, 3D, region panels) keep no such button (owner
decisions 2026-10-22 and 2026-11-10). The Ask tab (formerly Decision) has it, inside the folded Python of its answer
(ADR-0018, `ask.md` §5.3). This is how AGENT.md rule 10 is met for actions.

### Folded Python (ADR-0016): the one pattern for every display of Python code

Owner 2026-11-12: code is shown only when asked for. One shared web component (web-dev; working name `PythonFold`)
renders every library call and Python text in the app: module run bars, module previews, the Explore section
(`explore-profile.md` §5), the 3D build caption (`view-3d.md` §2), the Tier-1 library figure captions (Plot workbench,
`data-browser.md` caption), the region panel's one-sounding pointer (`explore-region.md` §5) and the Ask tab's answer
(`ask.md` §5.3).

```
Library call: integrate.prior_model_layered   ▸ Show Python          (closed, default)

Library call: integrate.prior_model_layered   ▾ Show Python          (opened)
┌──────────────────────────────────────────────────────────┐
│ import numpy as np                                       │
│ import integrate                                         │
│ np.random.seed(2718281828)                               │
│ integrate.prior_model_layered(lay_dist="chi2", ...)      │
└──────────────────────────────────────────────────────────┘
[Copy as Python]  Copied.
```

- **Visible label** (always shown, one line, `hint`: `--size-text-sm`, `--color-text-muted`; the function name in
  `--font-mono`): `Library call: integrate.{function}`, the dotted path as the library exposes it (e.g.
  `integrate.integrate_plot.plot_prior_stats`). Two library calls that both make the shown result (a preview: the
  generator, then the figure): `Library calls: integrate.{f1}, integrate.{f2}`. Helper lines (imports,
  `np.random.seed`, `get_geometry`, `find_points_along_line_segments`, `np.where`) are not named. The label is plain
  text, not a link or a control.
- **Disclosure:** a native `<details class="python-fold">` directly after the label (same line when it fits, else
  wrapping under it), **closed by default and on every page load**; the open state is not remembered (not in the
  project, not in local storage). While the page stays open it keeps the state the user gave it, also when the text
  changes (the `<pre>` updates in place, nothing is announced). `<summary>` text: `Show Python` (constant, also when
  open; the native disclosure triangle and `aria-expanded` semantics of `<details>` say the state). When a page has more
  than one disclosure, the summary carries an `aria-label` that starts with the visible text (WCAG 2.5.3): `Show Python
  for the run`, `Show Python for the preview`, `Show Python for the section`, `Show Python for the 3D build`, `Show Python
  for the figure`, `Show Python for one sounding`.
- **Inside, in order:** (1) the full text in a `<pre>` (`--font-mono`, `--size-text-sm`, `--color-text`,
  `white-space: pre-wrap`, selectable, `--color-surface-raised` background, 1 px `--color-border`, `--radius-sm`,
  padding `--space-2`; no max height, so it never needs its own scroll stop), `aria-label="Python"`; the text is in the
  DOM also while closed (traceability, ADR-0016). (2) `Copy as Python` (`.button`), **only where the surface has it**
  (module run bars, the Explore section, the Ask tab's answer); views without it (3D, region panels, data browser) show
  only the text. (3) The status, `role=status` (polite), beside the button: `Copied.` for 2 s. (4) **Clipboard fallback:** when the
  clipboard is missing or refused, the `<pre>` content is selected (a `Range` over it), focus stays on the button and the
  status reads `The clipboard is not available: the Python is selected, press Ctrl+C to copy.` (`Cmd+C` on macOS). No
  extra textarea.
- **Keyboard:** the `Show Python` summary **replaces the `Copy as Python` button in the Tab order**. Enter or Space on the
  summary opens or closes it (native); focus stays on the summary. When open, the next Tab stop is `Copy as Python`
  (where present), then whatever followed the disclosure; when closed, the button is not reachable (closed `<details>`
  content is not focusable). The `<pre>` is not a Tab stop. Visible focus: the shared `:focus-visible` outline on the
  summary and the button.
- **Tests (qa):** browser tests that read the call text or press `Copy as Python` open the disclosure first; visual
  states closed and open, light and dark; axe zero serious with the disclosure open and closed.

## 6. Preview

- Only where cheap (PLAN §5.3), declared by the module in `x-preview` (`{params: {N: 1000}, figure: "<library plot fn>"}`).
  The preview is a job of kind `module_preview`: the same library call with the override params into a private temp file,
  then the named Tier-1 figure of that file (render worker), or arrays for a Tier-2 view. Never written into the project.
- `Auto` (checkbox, default on): a valid change starts a preview 600 ms after the last change; the running preview is
  cancelled (last wins). Off: `Update` starts it. Invalid form: no preview; the last figure stays, dimmed (opacity 0.5),
  with the hint `Preview shows the last valid values.`
- While updating: the last figure stays with a `LoadingBadge` `Updating preview...` (after 300 ms, as elsewhere);
  `aria-busy` on the preview region. Failed: the job failure text + library message (ADR-0013) in the preview pane; the
  form is unaffected.
- Caption under every figure (folded, §5 "Folded Python"): visible `Library calls: integrate.prior_model_layered,
  integrate.integrate_plot.plot_prior_stats` + `Show Python` (aria-label `Show Python for the preview`; no Copy button:
  the run bar has it), and, visible, `Preview: 1,000 realizations, not the run.`. Inside: the exact preview calls, e.g.
  `integrate.prior_model_layered(..., N=1000)` then `integrate.integrate_plot.plot_prior_stats(f_prior_h5, im=1, nr=100)`.
- The preview's measured time, file size and memory feed the run estimate (§5 "ready") when the module says so.

## 7. Keyboard path and focus order (ADR-0006 open point 1)

1. Opening a module page moves focus to its heading (`tabindex=-1`), which is announced (`{Module title}, form`).
2. Tab order: module choice → Preset → Apply → Reset → fields in schema order (inside groups) → `More` buttons only where
   a docstring is long → Advanced summary → advanced fields (when open) → Output name (+ `Use {name_2}`) → Run / Run anyway /
   Do not run / Cancel → run bar `Show Python` summary → (only when it is open) `Copy as Python` → `Copy message` (when
   failed) → `Open {name}` (when done) → Preview `Auto` → `Update` → preview selectors (e.g. model) → preview `Show
   Python` summary → Close. (ADR-0016: the summary takes the button's former place; the button follows it once open.) Hidden fields are absent, disabled `Library default` controls are skipped.
3. Keys: `Ctrl+Enter` / `Cmd+Enter` anywhere in the form = Run (same estimate and confirm path). `Enter` in a field does
   nothing (no implicit submit). `Escape` in the confirm group = `Do not run`. Space toggles checkboxes, the Advanced
   summary and the `Show Python` summaries (Enter too); selects keep their native keys.
4. Focus moves only on: open (heading), refused Run (error summary heading), an error-summary link (its field),
   `Open {name}` (the file view's heading), and these run bar moves (WCAG 2.4.3), each **only when the focused button
   disappears** with the state change (focus that is elsewhere stays: `Ctrl+Enter` in a field keeps focus in the field):
   - `Run` opens the confirm state → the `Cost estimate` group (`tabindex=-1`);
   - `Run anyway` starts the run → `Cancel`;
   - `Do not run`, `Escape` in the confirm group, or `Cancel` (when the run has stopped) → `Run`;
   - when none of these targets exists, the run bar group itself (`tabindex=-1`).

   Never on preview updates, estimates or field (dis)appearance.
5. Visible focus: the existing `:focus-visible` outline (`--space-1` solid `--color-text`) on every control, summary and
   link-button, in light and dark. Status texts use `role=status` (polite); the error summary `role=alert`.
6. qa: a Playwright keyboard-only run of the generic prior form (open, fill, open Advanced, fix a rule error, Run, Cancel,
   Run, Open) with zero serious axe violations; render time of the largest spec < 50 ms (ADR-0006 open point 2).

## 8. Every action scriptable (rule 10)

Run = `POST /api/jobs` (API) · `integrate-ui run <module> --params params.json` (CLI, core-dev, later) · palette command
`New {module}...` (when the palette exists, Phase 2 item) · Copy as Python (§5, decided 2026-11-10, ADR-0014; inside `Show Python` since 2026-11-12, ADR-0016).
