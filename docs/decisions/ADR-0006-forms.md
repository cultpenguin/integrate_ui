# ADR-0006: Schema-driven forms and the ModuleSpec field vocabulary

## Context

AGENT.md section 3 rule 4 makes the contract `ModuleSpec` -> JSON Schema -> OpenAPI -> generated TypeScript, and rule 5
asks for schema-driven forms for module parameters, with custom components only for genuinely interactive pieces.
PLAN section 4.2 says parameters carry `source="integrate.<fn>(<arg>)"`, units, ranges, defaults, help, an `advanced`
flag and cross-field rules. Phase 0 spike S3 (`spikes/s3-forms/`, throwaway, not product code, kept as evidence)
decides the field vocabulary and the form renderer. It hand-writes pydantic `ModuleSpec` fragments for three functions
of the pinned library (`integrate_module` at SHA 0b5e6bf, `docs/parity/UPSTREAM.md`): `integrate.prior_model_layered`,
`integrate.integrate_rejection` and `integrate.integrate_plot.plot_profile`. Argument names, defaults and help text
were read from the library source text; nothing from the library is imported. Then it renders the three forms with one
off-the-shelf library and with a custom renderer.

Software: Node 22, `@rjsf/core` + `@rjsf/utils` + `@rjsf/validator-ajv8` 6.11.0 (peer `react >= 18`; the web app has
React `^19.3.1` and the spike pinned 19.3.1, and rjsf rendered under it), `esbuild` 0.28.2, `jsdom` 30.1.3,
`axe-core` 4.14.0, all exact-pinned in `spikes/s3-forms/package.json` and its lockfile. Python from the project env
(pydantic). Nothing was added to the repo's `pyproject.toml` or `src/web/package.json`. Date: 2026-10-19, one Linux
machine.

Library pick, one line: rjsf is the off-the-shelf candidate because it is the one with a plain-React core, no UI-kit
dependency, an exposed template/widget registry and a React peer range that includes 19. Other form libraries were
not evaluated.

### Field vocabulary tested

Plain JSON Schema (`type`, `enum`, `minimum`/`maximum`/`exclusiveMinimum`/`exclusiveMaximum`, `default`, `description`,
`required`, `uniqueItems`) emitted by pydantic, plus `x-*` keywords added in `json_schema_extra` by one helper. Fragments
cover: numbers with range and unit, choice, bool, multi-choice, file path, h5 key, `advanced`, conditional visibility,
cross-field rules and `source`. Counts per fragment are in the results below.

## Decision

Proposed: render forms with a small custom React renderer (about 100 lines, `spikes/s3-forms/src/custom.jsx`, plus a
15-line shared rule evaluator) that reads the vocabulary below directly from the JSON Schema, with a widget registry
as the extension point. rjsf stays the fallback if the schemas ever need JSON Schema features the renderer does not
interpret (see Status). The evidence in the table favours it (it does not decide it; see Status): both renderers passed all 62 assertions of the harness
(`run.mjs` exits nonzero otherwise; the expected rjsf limitations are asserted as such), and the custom one costs
15.8 kB minified (4.4 kB gzip) over React against 390.5 kB (128.5 kB gzip) for rjsf. Those entry bundles include the
three schemas (about 11 kB minified, 2.6 kB gzip) and, for rjsf, ajv through `@rjsf/validator-ajv8` (200.4 kB min,
64 kB gzip on its own); without the schemas it is 4.7 kB (1.9 kB gzip) against 377 kB (125.6 kB gzip), which is the
renderer-only comparison. The custom renderer needs no glue for `advanced`, `x-visible-if`, units or `x-rules`.

### The `ModuleSpec` field vocabulary

A `ModuleSpec` served by the backend carries `id`, `title`, `source` (the library function), `params_schema` (a JSON
Schema object, `title` = the library argument name, because the UI uses library terminology) and `rules`. Each
property of the schema may carry:

| Attribute | JSON Schema form | Meaning |
|-----------|------------------|---------|
| type, default, help | `type`, `default`, `description` | standard; help text is the library docstring line |
| range | `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` | pydantic `ge/le/gt/lt`; the single-field rule `N_use > 0` is `exclusiveMinimum: 0`, not a custom rule |
| choice | `enum` (strings or numbers) | a `Literal[...]` field; rendered as a select |
| multi-choice | `type: array`, `items.enum`, `uniqueItems: true` | checkbox group |
| bool | `type: boolean` | checkbox |
| nullable | `x-nullable: true` on the non-null type | "library default applies"; the `anyOf` with `null` that pydantic emits is flattened by the spec builder so every renderer sees one type |
| `source` | `x-source: "integrate.<fn>(<arg>)"` (and on the root) | parity traceability and the label of every figure |
| `unit` | `x-unit: "m"` | shown in the label |
| `advanced` | `x-advanced: true` | collapsed in a closed "Advanced (n)" group |
| visibility | `x-visible-if: {field, in: [...]}` | field shown only while another field holds one of the values |
| widget hint | `x-widget: "file" \| "h5key"` | picks a registered custom widget |
| file widget | `x-file: {role: DATA\|PRIOR\|POST\|FIGURE, direction: in\|out}` | which files the picker lists and whether it names a new file |
| h5 key widget | `x-h5: {file_field, pattern}` | which field holds the h5 path and the key pattern, e.g. `/M{i}` |
| via kwargs | `x-via-kwargs: true` | the option exists in the library only through `**kwargs` (documentation and the upstream ask, no UI effect) |

The `ModuleSpec` envelope above (`id`, `title`, `source`, `params_schema`, `rules`) is declared as a pydantic
class in `spikes/s3-forms/specs.py` but is NOT exercised: the spike's `build()` returns the bare schema
dict, ignores its `module_id`, and attaches the rules a second time as `x-rules` inside `params_schema`, so the
same rules live in two places (`ModuleSpec.rules` and `params_schema["x-rules"]`) and are not reconciled. The
product spec must pick one. `x-source` has two forms in the spike: `integrate.<fn>(<arg>)` for functions
exported at the package top (`integrate.prior_model_layered(dz)`) and the module-path form
`integrate.<module>.<fn>(<arg>)` for functions in a sub-module (`integrate.integrate_plot.plot_profile(im)`);
the format needs one stated rule (the module-path form whenever the function is not an `integrate` top-level
export).

Cross-field rules cannot be written in JSON Schema. The root carries `x-rules`, a list of
`{id, kind: "le" | "lt", fields: [a, b], message}` objects, data and not code, evaluated by the backend
(`check_rules` in `specs.py`) and by the UI (`rules.js`) with the same semantics; the message is attached to field b.
Only `le` and `lt` were built and tested; other kinds (sums, "one of", required-if) are not evaluated.

### Extension points for custom widgets

1. `x-widget` names a widget; the renderer looks it up in a registry `{name: component}` passed to the form
   (`widgets` prop of `SpecForm`). A widget gets `{id, value, onChange, prop, describedBy, invalid, values}` and must
   put `describedBy` on its control and `aria-invalid` on invalid input.
2. The file and h5 key widgets are the first two entries. In the spike the file widget is a text input with a stub
   Browse button, and the h5 key widget a select fed by an `h5Keys(x-h5)` callback; the real pickers need backend
   endpoints (a project file listing, h5 key listing) that do not exist yet. Not evaluated.
3. A module may ship a whole custom form for an interactive piece (rule 5) and still reuse `SpecForm` for the rest.
4. New vocabulary keys are added here first (ADR amendment), then in the spec builder, then in the renderer.

## Results

Discoverability (step 2), from `docs/parity/api_snapshot.json` (`uv run python spikes/s3-forms/discoverability.py`).
"In signature" excludes `**kwargs` and the callables `progress_callback`, `console_progress`; "kwargs-only" is the
snapshot's `kwargs_keys` minus those, minus keys that are also in the signature.

| Function | In signature | kwargs-only (snapshot) | kwargs share | Notes |
|----------|--------------|------------------------|--------------|-------|
| `prior_model_layered` | 14 | 3 (`compression`, `compression_opts`, `f_prior_h5`) | 18 % | |
| `integrate_rejection` | 17 | 7 (`N_chunks`, `N_cpu`, `Nbatch`, `Nproc`, `normalize_likelihood`, `post_dir`, `updatePostStat`) | 29 % | `N_chunks`, `N_cpu`, `Nproc` look like aliases of `Nchunks`/`Ncpu`; not checked |
| `plot_profile` | 8 | snapshot: 0 | snapshot: 0 % | the scanner reads only the function's own body, and `plot_profile` delegates |
| `plot_profile`, incl. delegates (grep, not the snapshot) | 8 | 26 | 76 % | keys read via `kwargs.get/pop/[]/in` in `plot_profile_discrete` and `_continuous` of the checkout at the pin; the grep is a quick regular expression, not a scanner, so treat it as approximate |

The specs model 16, 19 and 15 fields respectively (all signature options, plus 2, 2 and 7 kwargs-only ones read from
the source). For `plot_profile` the library's own plot options are mostly invisible from its signature, which is the
evidence for the upstream "option registry" ask (PLAN section 9, upstream asks): name, type, default, range and help per option,
including the `**kwargs` ones. For `integrate_rejection` and `prior_model_layered` the snapshot-mined keys include
names, but no default or help; the specs needed the source text.

Scope of the cross-field-error row below (per the task review of the harness; not re-checked in this docs
pass): clearing of the message after the value is fixed is asserted for the prior form only, and display of the
message is asserted for two forms. The earlier wording "3 cases" was broader than that.

Renderer comparison (step 3), `node spikes/s3-forms/run.mjs`, run in this session, second run after fixes to the
rjsf glue (the first run drove rjsf selects by value, but rjsf encodes option values; fixed by choosing by label;
and `panels` needed `ui:widget: checkboxes`). Fields in the DOM (13 / 17 / 14 of 16 / 19 / 15 schema fields on the prior / rejection / plot
forms, the same for both renderers) are fewer than schema fields only because of `x-visible-if`; the field count
excludes the root object, which rjsf also passes through its field template. The harness asserts each row below
that says "works", "shown", "none" or a count; results are in `spikes/s3-forms/results.json` (62 assertions, 0 failed).

| Axis | Custom renderer | rjsf 6.11.0 | How determined |
|------|-----------------|-------------|----------------|
| Advanced collapse | one closed `<details>` with all advanced fields: 4 / 11 / 9 controls for prior / rejection / plot | same counts, needs a custom `ObjectFieldTemplate` | jsdom: `details` count, open state, controls inside; clicking the summary opens it (asserted for all 3 forms, both renderers) |
| Conditional visibility (`x-visible-if`) | works (NLAY_deg, T_base, f_png appear and disappear) | works, in the same custom `ObjectFieldTemplate` | jsdom: change a select / checkbox, check the DOM |
| Units | shown in the label, `[m]`, `[Ω·m]` | same, needs a custom `FieldTemplate` | jsdom text |
| Cross-field errors | `x-rules` message on field b, cleared when fixed | same, via `customValidate` | jsdom: set values, read the error text |
| Single-field range (`N_use > 0`) | "must be > 0" | "must be > 0" (ajv) | jsdom |
| Custom widgets (file, h5 key) | registry; Browse stub fills the field; h5 key is a 3-option select | `widgets` prop; same | jsdom: click Browse, count options |
| Multi-choice | 6 checkboxes | 6 checkboxes, only with `ui:widget: checkboxes` (default is a multiple select) | jsdom |
| Validation breadth | own checks: type, integer, min/max, exclusive bounds, required; nothing else of JSON Schema | full ajv8 JSON Schema | read from code; not stress-tested |
| Bundle size, React external | 15.8 kB min, 4.4 kB gzip (includes the 3 schemas, about 11 kB) | 390.5 kB min, 128.5 kB gzip (includes the 3 schemas and ajv, 200.4 kB min / 64 kB gzip alone) | esbuild minify, `gzip` level default, React excluded |
| Bundle size, React external, renderer only (JSON imports stubbed) | 4.7 kB min, 1.9 kB gzip | 377 kB min, 125.6 kB gzip | same, `.json` imports replaced by an empty schema; the three schemas alone are 11.2 kB min, 2.6 kB gzip |
| Bundle size, standalone with React 19.3.1 (with schemas) | 234.1 kB min, 71.8 kB gzip | 609.4 kB min, 195.9 kB gzip | same; a React-only baseline is 218.3 kB min, 67.7 kB gzip |
| Code to write | `custom.jsx` 103 non-blank lines + `rules.js` 15 (shared) | `rjsf.jsx` 72 non-blank lines of glue + `rules.js` 15 + the library | line count |
| Accessibility, automated | axe-core 4.14.0, color-contrast rule off: no violations on all 3 forms, advanced group opened (the rejection form is checked with its two required-field errors showing) | no violations on all 3 forms; checked in the pristine state, with no error displayed | jsdom + axe |
| `aria-invalid` on an invalid input | set | not set by rjsf core, must be added per widget | jsdom |
| `aria-describedby` targets | all ids resolve | many ids from rjsf (`__error`, `__description`, `__help`) point to nothing when a field has no such element (13 controls, 23 dangling on the prior form); a missing target is ignored by browsers and axe did not flag it, but it is noise | jsdom: resolve each id |
| Keyboard path | not evaluated | not evaluated | no real browser, no real key events |
| Colour contrast, focus visibility, screen-reader output | not evaluated | not evaluated | jsdom has no layout; no styling was done |

## Consequences

- One vocabulary, defined once in the backend spec builder and read by the web form; the renderer has no per-module
  code, and a new module gets a form from its spec alone.
- Maintainability is the real cost of the custom choice. AGENT.md section 1 names "a UI only its author can
  change" as an anti-goal, and the owner is Python-native, so a hand-written React renderer is exactly the kind
  of code few people on the project can change. rjsf is community-maintained (not by this project), which
  moves accessibility fixes and JSON Schema coverage upstream of us but adds a dependency we do not control.
  The "about 100 lines" figure is generous: the 103 non-blank lines of `custom.jsx` include lines of 150 to
  200 characters, and its validation covers numbers only. The owner weighs that trade-off (Status).
- A renderer of about 100 lines is ours to maintain, including its accessibility; rjsf would move validation
  breadth and some ARIA handling to a library but costs 390 kB (128 kB gzip) of JS and still needs templates for
  `advanced`, visibility, units and rules, so most of what makes the forms ours is glue either way.
- Cross-field rules are data. The UI and backend must keep one semantics; `rules.js` and `check_rules` are the two
  evaluators (Python and JavaScript), so a shared file of test vectors that both must pass is needed when this is
  productised (not built). Note also that `spikes/s3-forms/run.mjs` says `npm install` in its header where the
  README says `npm ci`; use `npm ci` (the lockfile is the evidence).
- `x-via-kwargs` fields exist today only because the specs were written by hand from source text. They are the
  evidence for the upstream option registry; when it exists, the spec builder should read it instead.
- The custom renderer validates only a subset of JSON Schema. If specs need `oneOf`, `pattern`, nested objects or
  array item rules, either extend the renderer or switch to rjsf; the vocabulary does not change.

## Status

**Accepted 2026-11-10 by the owner: the custom renderer.** rjsf stays the fallback named in the Decision. The open
points 1 to 3 below become requirements of the product renderer (keyboard path and focus order, render time of a
large form, real file and h5 key widgets); the ModuleSpec envelope must keep rules in one place (ROADMAP Phase 1 item
"ModuleSpec fields"). First user: the generic prior form (ROADMAP Phase 4).

History: Proposed, 2026-10-19. Not Accepted because axes that would justify the choice were not measured:

1. Keyboard path and focus order were not tried (only automated axe in jsdom and DOM-order counts: 15, 21 and 21
   focusable elements for custom, 15, 21 and 21 for rjsf on the prior / rejection / plot forms); colour contrast
   was off and nothing was styled.
2. Only three specs and only `le` / `lt` rules; no nested objects, no `oneOf`, no array-of-object fields, no large
   form (render time was not measured).
3. The file and h5 key widgets are stubs; the picker needs backend endpoints and a decision on the desktop shell's
   native file dialog (ADR-0004).
4. Only rjsf was compared; other libraries were not evaluated.
5. `package-lock.json` was produced by the earlier partial run; `npm ci` from a clean checkout was not re-run in
   this session.

Owner decision (2026-11-10): the custom renderer.

Exact re-run: the three commands in `spikes/s3-forms/README.md`.

## Amendment 2026-11-10 (generic prior, first product form)

Settled by the orchestrator from `docs/design/module-form.md` and the parity inventory
`docs/parity/modules/prior-generic.md` (blockers B1 to B3); the owner decisions of the same day are in ADR-0014.

- **One spec per library function.** Each generator (`prior_model_layered`, `_smooth`, `_blocky`, `_sharp`) gets its
  own `ModuleSpec`; the form switches spec when the generator changes and carries over values of fields with the same
  name. This keeps `x-visible-if` to one condition per field (B2).
- **Rules live in one place:** `ModuleSpec.rules`. `params_schema` carries no `x-rules` (closes the Phase 1 roadmap
  question). A rule with a hidden field, or a field left on "library default", is not evaluated, matching "hidden or
  default fields are not sent" (B3). Rule kinds stay `le` and `lt`; a new kind needs a shared test-vector file used by
  both evaluators.
- **Ranges that depend on another field are not expressed** (B1). Where the library needs one (`prior_model_layered`
  with `RHO_dist='log-normal'` needs `RHO_std >= 1`), the choice is left out of that function's spec and listed in the
  inventory as `excluded(reason)` until upstream fixes it.
- **Vocabulary additions** (from module-form.md): `x-group` (section heading of a field), `x-presets` on the root
  (named value sets with their example file and line), `x-preview` on the root (which preview the module offers and
  the small-N override), `x-app` on a field that is the app's own and not a library argument (`seed`, output name).
  `x-source` uses the module-path form whenever the function is not a top-level `integrate` export.

## Amendment 2026-11-11 (inversion page, ADR-0015)

- **Per-data-type fields.** A spec may declare a field as `x-per-type: {source: "data_types"}`: the value is a list
  with one entry per selected `/D{i}`, rendered as a column of the data-type table widget (`x-widget:
  "data_types"`), which also carries the use checkbox (`id_use`), the read-only noise and the PRIOR match. Rules
  apply row by row.
- **Soundings chooser** (`x-widget: "soundings"`): the value is taken from the shared selection model (all, region,
  line, index range), never typed; the server receives file sounding indices.
- **Cross-file facts** (a PRIOR's forward-modelled data matching a DATA file) are served by the backend and shown by
  the widgets; they are not rules.
