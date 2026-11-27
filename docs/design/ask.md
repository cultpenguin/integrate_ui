# Ask: a question in words, a probabilistic answer (design contract)

Status: **design contract, 2026-11-27 (ux-architect).** Follows [ADR-0018](../decisions/ADR-0018-decision-tab-becomes-ask.md)
(accepted 2026-11-27) and the approved plan `docs/superpowers/plans/2026-11-27-ask-tab.md`. Folded Python:
[ADR-0016](../decisions/ADR-0016-python-code-folded.md) and `module-form.md` "Folded Python". Soundings not inverted:
[ADR-0015](../decisions/ADR-0015-inversion-runs.md) and `inversion-rejection.md` §8. Model to follow: the old Streamlit
Query Tool (`integrate_module/UI_QUERY.md`): type a question, get a probability map. Tokens: `docs/design/tokens.json`
only; **no new token**. Implementers once approved: `core-dev` (the data of §11), `web-dev` (everything but the map),
`viz-dev` (the answer map and its colour bar, §4.3), `qa` (golden, e2e, a11y, §12), `docs-writer` (user page "Ask a
question in words").

The POST tab **Decision** becomes **Ask** (module id, paths, API routes and records stay `decision`). Tab order:
`Explore | Data | 3D | Ask`. Same tablist semantics as today: mounted on first visit, then only hidden; one instance per
POST file (`key={path}`).

## 0. What it is and where the science lives

One question box, one **Ask** button, one answer. Ask runs two library steps, one after the other, as jobs:

| Step | Library call (Tier 1, the science) | Job kind |
|---|---|---|
| Translate the words into a query | `ig.query_from_text(text, f_prior_h5, model, api_key)` | `text_query` (exists) |
| Answer a probability question (`"constraints"`) | `ig.query(f_post_h5, query)` → `query_probability`, P per sounding | `query` (exists) |
| Answer a percentile question (`"metric"` + `"percentiles"`) | `ig.query(f_post_h5, query)` → `query_percentile`, values `(N, n_pct)` | `percentile` (new, ADR-0018) |
| Test a model and key | `ig.query_test_llm(model, api_key)` | `llm_test` (new, ADR-0018) |
| Save / load the query JSON | the format of `ig.save_query` / `ig.load_query` (`json.dump(q, indent=2)`) | none (browser file) |

The answer map is **Tier 2**: it draws the arrays the job computed, with the colours and limits of the library's own
figure (`ig.query_plot` for a probability, `ig.query_percentile_plot` for a percentile, §4.3), and has a golden test
against that figure (AGENT.md rule 2). The browser computes no statistic: every number in a headline comes from the
server.

## 1. Layout, top to bottom

```
┌ Ask ──────────────────────────────────────────────────────────────────────────────┐
│ ▸ AI model: anthropic/claude-opus-5-5 · key from environment · Change              │ 1  folded
│                                                                                    │
│ Your question                                                                      │ 2
│ ┌────────────────────────────────────────────────────────────────────────────────┐ │
│ │ What is the probability of more than 10 m clay in the top 30 m?                │ │
│ └────────────────────────────────────────────────────────────────────────────────┘ │
│ Try: more than 10 m clay in the top 30 m · median sand thickness in the top 30 m   │
│ Enter asks, Shift+Enter starts a new line. Your question and a list of this        │
│ file's models are sent to Anthropic.                                               │
│ [ Ask ]                                                                            │ 3
│ ▸ What can I ask about?                                                            │ 4  folded
│                                                                                    │
│ Answer ─────────────────────────────────────────────────────────────────────────── │ 5
│ Mean probability 0.42 · 11 693 soundings                                           │
│ 1 204 soundings above 0.5, highest 0.97.                                           │
│ ┌──────────────────────────── map ─────────────────────────────┐ ▇ 1              │
│ │  · ·· ····  ·· · ··  (P per sounding, hot_r, 0 to 1)          │ ▇  Probability   │
│ └──────────────────────────────────────────────────────────────┘ ▇ 0              │
│ Colours: hot_r, 0 to 1, as integrate.query_plot.                                   │
│ ▸ How the question was understood                                                  │ 6  folded
│ ▸ Query JSON                                                                       │ 7  folded
│ Library calls: integrate.query, integrate.query_plot   ▸ Show Python               │ 8  folded
│ ▸ Next steps: an area, the volume, a comparison, or edit the question by hand      │ 9  folded
└────────────────────────────────────────────────────────────────────────────────────┘
```

The panel is one column (the current Decision column width). Vertical rhythm: `--space-5` between the numbered blocks,
`--space-3` inside a block, `--space-2` between a label and its field. Heading: `Ask` (h3, `inspection-subheading`), as
the other POST tabs.

| # | Block | Default | Open state remembered? |
|---|---|---|---|
| 1 | AI model line (§2) | folded; opens by itself only when no model can be chosen | no (it follows the state) |
| 2 | Question box, example questions, hint line (§3) | shown | — |
| 3 | `Ask` button and its status line (§3.3) | shown | — |
| 4 | `What can I ask about?` (§3.4) | folded | no |
| 5 | Answer: headline, map, colour bar (§4) | shown once there is an answer | — |
| 6 | `How the question was understood` (§5.1) | folded; present after a translation | yes (localStorage, per browser) |
| 7 | `Query JSON` (§5.2) | folded, always present (open by itself when Ask cannot be used, §7) | yes (localStorage, per browser) |
| 8 | Library-call label + `Show Python` (§5.3) | folded; present once there is an answer | no (ADR-0016) |
| 9 | `Next steps` (§6) | folded, always present | yes (localStorage, per browser) |

Every fold is a native `<details>`/`<summary>`. "Remembered" folds store one boolean each in localStorage
(`integrate-ui.ask.fold.interpretation`, `…fold.json`, `…fold.next`); nothing about them goes into the project.

Why "AI model" and not "Model" (the plan's mock): this page also lists the prior's models (M1, M2, …) in block 4. "AI
model" keeps the two apart in plain words.

## 2. The AI model setting

One setting for the whole app (an app-level context, web-dev's `LlmContext`): every POST file and every tab of this page
uses the same model and the same typed key, so switching files never asks again. A second browser tab is a new page and
has its own memory.

### 2.1 Automatic choice (on page load, from `GET /api/llm`)

1. **A model chosen before** (its name is remembered in localStorage, `integrate-ui.llm.model`) is used again when it can
   be used without asking: the server has a key for its provider, or it is an Ollama model the server still lists. If it
   needs a key that only the user can give (no key in the server's environment), the setting opens with that model filled
   in and the key field empty, and says `Enter the key again: a key you type is forgotten when the page is closed.`
2. Otherwise, **a provider key in the server's environment**, in this order: Claude (`ANTHROPIC_API_KEY`), OpenAI
   (`OPENAI_API_KEY`), Gemini (`GEMINI_API_KEY`), Mistral (`MISTRAL_API_KEY`). The provider's preset model is used (§11).
3. Otherwise, **the first local Ollama model** the server lists that does not end in `:cloud` (a `:cloud` model runs in
   Ollama's cloud and is never chosen automatically).
4. Otherwise the setting **opens** and asks (§2.3).

No connection test runs on load (it would cost time and, with a paid provider, money). A model that turns out not to
work shows up at the first Ask (§7, "the AI model could not be reached").

### 2.2 The folded line (the `<summary>`)

One line: `AI model: {model} · {where the key comes from} · Change`. `{model}` is the model name as LiteLLM writes it, in
`--font-mono`; the rest is `--color-text`, the trailing `Change` is `--color-text-muted` text inside the summary (not a
separate button: a summary must not contain controls). The whole line is the one Tab stop.

| Situation | Folded line |
|---|---|
| Key in the server's environment | `AI model: anthropic/claude-opus-5-5 · key from environment · Change` |
| Ollama on this computer (host `localhost`, `127.0.0.1` or `::1`) | `AI model: ollama/qwen3:latest · local Ollama · Change` |
| Ollama on another computer | `AI model: ollama/qwen3:latest · Ollama at gpu-server:11434 · Change` |
| An Ollama `:cloud` model the user chose | `AI model: ollama/gpt-oss:120b-cloud · Ollama cloud (your text leaves this computer) · Change` |
| A key the user typed | `AI model: openai/gpt-5 · key entered (this session only) · Change` |
| A custom model with no key at all | `AI model: openrouter/some-model · no key · Change` |
| Nothing chosen yet (the setting is open) | `AI model: none chosen yet` |
| LiteLLM missing on the server (§7) | `AI model: not available (LiteLLM is not installed on the server)` |

The key value is **never** shown, not even as dots of its length: the line says only where the key comes from.

### 2.3 The open setting

```
▾ AI model: none chosen yet
  ( ) Local (Ollama)        (•) Other provider
  Provider   [ Claude ▾ ]            Claude · OpenAI · Gemini · Mistral · Custom
  Model      [ anthropic/claude-opus-5-5        ]   (suggestions from the server)
  API key    [ ••••••••••••••••                 ]   only when the server has no key for this provider
             Used for this session only. It is not saved and will not be shown again.
  [ Use this model ]   Testing the connection to anthropic/claude-opus-5-5...  [Cancel]
```

- A radio group, legend `Where the AI model runs`: **`Local (Ollama)`** and **`Other provider`**.
- **Local (Ollama):**
  - `Model`: a `<select>` of the installed Ollama models the server lists (`:cloud` models included but labelled
    `{name} (runs in Ollama's cloud)`).
  - `Ollama address: {host}` as read-only text (`hint`), followed by `(set by OLLAMA_HOST on the server)`. The address is
    never editable here (it is the server's setting, not the browser's).
  - No Ollama address set on the server: `No Ollama server is set up. Start Ollama and set OLLAMA_HOST before starting
    integrate-ui.` and the radio stays selectable but `Use this model` is disabled.
  - Address set but no models: `Ollama at {host} did not answer or has no models. Pull one with: ollama pull qwen3.`
- **Other provider:**
  - `Provider`: a `<select>` with `Claude`, `OpenAI`, `Gemini`, `Mistral`, `Custom (any LiteLLM model name)`. Choosing a
    provider fills `Model` with its preset (§11).
  - `Model`: a text field (`spellcheck=false`, `autocapitalize=off`) with suggestions (`<datalist>`) from the server.
    Its hint: `The model name as LiteLLM writes it, e.g. openai/gpt-5.`
  - `API key`: `type=password`, `autocomplete=off`, label `API key for {provider}`. **Shown only when the server's
    environment has no key for that provider.** When it has one, the field is replaced by the line `The server has a key
    for {provider} ({ENV_NAME}): it will be used.` (the variable's name only; the server never sends the value). For
    `Custom` the field is always shown and optional: `Leave empty if this provider needs no key.`
  - A key typed earlier in this session is not put back into the field: the panel says `A key is entered for this
    session.` with two buttons, `Replace the key` (shows an empty field) and `Forget the key` (clears it from memory; if
    the provider then has no key at all, the setting stays open and asks).
- **Where the text goes** (one `hint` line under the fields, updated as the choice changes):
  - local Ollama: `Your question stays on this computer.`
  - Ollama on another computer: `Your question and a list of this file's models go to the Ollama server at {host}.`
  - a provider: `Your question and a list of this file's models (names, classes, depth ranges) are sent to {Provider}.`
  - a `:cloud` model: `Your question and a list of this file's models are sent to Ollama's cloud.`
- **`Use this model`** (`.button .button--primary`) runs a short connection test (`llm_test` job,
  `ig.query_test_llm(model, api_key)`) with the typed key, if any. While it runs: `Testing the connection to {model}...`
  (`role=status`) and a `Cancel` button.
  - **Passes:** the model becomes the one in use, its name is stored in localStorage, the setting **folds**, focus moves to
    the summary (which now shows the new line), and a polite status beside it says `Connected. Using {model}.`
  - **Fails:** the setting stays open, `role=alert` headline `The AI model did not answer. Check the model name and the
    key.`, and below it the library message in the `Library message` box of `view-3d.md` §5.1 (verbatim, selectable,
    `Copy message`). The server removes the key from that message before it is sent; the UI never adds it. The model in
    use does not change. The typed key stays in the (masked) field so a typo can be fixed; there is no "show key" toggle.
  - **Cancelled:** `Test cancelled. The AI model in use did not change.`
- Closing the setting without `Use this model` changes nothing: the folded line always names the model **in use**.

### 2.4 Key rules (AGENT.md rule 12)

- A typed key lives only in React memory (the app-level context) for the life of the page. It is never written to
  localStorage, sessionStorage, the project, a URL, a log or a job record, and it is never displayed again.
- It is sent only with the two requests that call a provider: `text_query` and `llm_test`. A `query` or `percentile`
  job never carries it.
- A key in the server's environment never leaves the server; the UI only learns the variable's name.
- Only the model **name** is remembered (localStorage). A reload forgets the typed key; §2.1 step 1 then asks for it.

## 3. The question

### 3.1 The question box

- `<label>` `Your question` (visible), `<textarea>` 3 rows, grows to 8, `maxlength` 2000. Placeholder: the first example
  question of §3.2 (placeholder text is never the only label).
- **Keys:** `Enter` asks; `Shift+Enter` starts a new line. While an input method is composing (`isComposing`), `Enter`
  belongs to the input method and does not ask.
- The hint line under it (`hint`): `Enter asks, Shift+Enter starts a new line.` followed by the "where the text goes"
  sentence of §2.3 for the model in use.
- The question text is kept per POST file while the page is open (not stored).

### 3.2 Example questions (built from this file, clickable)

A line `Try:` followed by up to **three** example buttons, separated by ` · `. They are built in the browser from the
POST's explore summary (model names, class names, depth axis), with fixed sentence templates (no AI call, no statistic):

| # | When | Template (shown text is the full question) |
|---|---|---|
| 1 | a discrete model with classes | `What is the probability of more than 10 m {class} in the top {D} m?` |
| 2 | a discrete model with a second class | `What is the median thickness of {class 2} in the top {D} m?` (a percentile question) |
| 3 | a continuous model whose name looks like resistivity (`/resist\|rho/i`) | `What is the probability that {name} is above 200 ohm-m over more than 10 m in the top {D} m?` |

- `{class}`: the first class whose name looks like clay (`/clay\|ler/i`), else the first class; `{class 2}`: the first
  class that looks like sand or gravel (the existing `COARSE` pattern plus `/sand/i`), else the second class. Class names
  in lower case, as in a sentence.
- `{D}`: 30, or the deepest layer top rounded down to a whole metre when the model is shallower than 30 m.
- A file with no discrete model and no resistivity-like model shows one generic example built from the first model:
  `What is the median of {name} in the top {D} m?`. No model with depth: no `Try:` line.
- Each example is a `<button type="button" class="link-button">` whose text is the whole question (it is its accessible
  name). Each is at least 24 × 24 px (WCAG 2.5.8).
- **Click:** the text replaces the question box, focus moves to the box with the caret at the end. It does **not** ask:
  the user reads it, may change it, and presses Ask (no AI call is spent by surprise).

### 3.3 The Ask button and its status line

- `Ask` (`.button .button--primary`), under the hint line. Disabled, with the reason as `hint` text next to it, when:
  the box is empty (`Write a question first.`), no AI model is in use (`Choose an AI model first (above).`), LiteLLM is
  missing (§7), or the PRIOR is not found (§7).
- One click = translate, then answer. The status line under the button (`role=status`, `aria-live=polite`) shows, in turn:
  1. `Understanding your question ({model})...` with an indeterminate progress bar and `Cancel`.
  2. If the run is long (§7): the confirm box.
  3. `Computing the answer: {done} of {N} soundings` with a progress bar and `Cancel` (the job's progress; while queued:
     `Waiting for a free worker...`).
- While a step runs, `Ask` is disabled; the box stays editable.
- A new Ask while an answer is shown: the old answer stays visible with its heading changed to `Answer (to the previous
  question)` until the new one is ready; anything Next steps built on it (area, volume) is cleared when the new answer
  arrives.

### 3.4 "What can I ask about?"

A fold, summary `What can I ask about?`. Inside, one sentence and one table, from the explore summary of this POST
(the same data the other POST tabs already load; nothing new is fetched):

> `You can ask for a probability ("the chance of more than 10 m clay in the top 30 m") or for a range of values ("the
> median thickness of sand in the top 30 m", answered as P5, P50 and P95). The AI model knows these models and classes of
> the prior:`

| Model | Kind | Depth (layer tops) | Classes |
|---|---|---|---|
| `M1 Resistivity` | `values` | `0 to 118 m, 30 layers` | — |
| `M2 Lithology` | `classes` | `0 to 118 m, 30 layers` | `1 Sand · 2 Clay · 3 Gravel` |
| `M3 Depth to water` | `one value per sounding` | — | — |

- A `<table class="data-table">` with `<caption>` `Models in the prior of this file`. Name `M{index} {name}` (`M{index}`
  alone when the prior gives no name). Kind: `classes` (discrete), `values` (continuous with depth), `one value per
  sounding` (one layer).
- Classes whose names are not in the PRIOR (`class_source` not `prior`): ids only, and under the table `Class names are
  not in the PRIOR file, so ask by class number.`

## 4. The answer

A block with the heading `Answer` (h4, `tabIndex=-1` so focus can be moved to it, §8). Below the heading, in order: the
headline (`role=status`, `aria-live=polite`, `--size-text-lg`), the second line (`hint`), the not-inverted line (§4.4),
for a percentile the P5 | P50 | P95 switch, the map with its colour bar, and the colour caption.

When the answer came from edited or loaded JSON (§5.2) the heading is `Answer (from your edited JSON)` or `Answer (from
{file name})`; from the hand-built form (§6.4): `Answer (from the question built by hand)`.

### 4.1 Probability answer (`"constraints"`)

- Headline: `Mean probability 0.42 · 11 693 soundings`.
- Second line: `1 204 soundings above 0.5, highest 0.97.`
- Map: P per sounding, 0 to 1 (§4.3). Colour bar title `Probability` (the library's `colorbar_label`).
- Every sounding with P = 0 everywhere (the highest is 0): the second line becomes `No realization at any sounding
  matches the question.`

### 4.2 Percentile answer (`"metric"` + `"percentiles"`)

- **Switch** above the map: a radio group (native radios styled as a segmented control), legend `Shown on the map`,
  options `P5 (low)`, `P50 (middle)`, `P95 (high)` for the default percentiles; other percentiles are labelled `P{p}`
  (`P10`, `P90`). Default: P50, or the percentile nearest to 50. Arrow keys move between options (native).
- Headline for the shown percentile: `P50 thickness: median 12.3 m · 11 693 soundings`.
  - `thickness` when the metric's model has depth (the value is a thickness in metres); otherwise the model's name
    (`P50 of Depth to water: median 4.1 m · 11 693 soundings`).
  - The unit comes from the server (§11): `m` for a thickness; for a one-value model the unit the PRIOR gives, else none
    (`P50 of M3: median 4.1 · 11 693 soundings`).
  - The median is the median of the map's values over the inverted soundings, as the library's subplot title
    (`P{pct}  (median={np.median(vals):.1f})`), with one decimal like that title.
- Second line (`hint`): `At each sounding, P50 is the middle of the posterior; P5 and P95 bracket 90 % of it. The colour
  scale is the same for P5, P50 and P95.` (for other percentiles: `At each sounding, P{p} is the value that {p} % of the
  posterior lies below. The colour scale is the same for every percentile.`)
- Every value equal (min = max, e.g. no clay anywhere): `Every sounding has the same value ({v} {unit}), so the map has
  one colour.`
- Switching the percentile swaps the map and the headline only; it starts no job (the server serves one column of the
  finished job per request, §11).

### 4.3 The map and its colours (viz-dev; the Tier-2 contract for the golden test)

The answer map is the existing `MapView` + `Colorbar` (the Decision probability map today), drawn from the job's map
array (`GET /api/jobs/{id}/map`, `?percentile={p}` for a percentile). Same decimation above 200 000 soundings as Explore.
Tools: as the Decision map today (Pan, Lasso, Box, Profile), with the purpose lines of §6.5.

| | Probability | Percentile |
|---|---|---|
| Library figure (Tier 1) | `ig.query_plot(P, meta)` (`integrate_query.py` ~423) | `ig.query_percentile_plot(values, meta)` (~706) |
| Values | P per sounding (`query_probability`) | column k of `values` `(N, n_pct)` (`query_percentile`) |
| Colour map | `hot_r` (the `cmap` default of `query_plot`; the same map as the library's `get_colormap_and_limits('temperature')`) | `viridis` (the `cmap` default of `query_percentile_plot`) |
| Limits | `[0, 1]` (the `clim` default) | `[min, max]` over **all** percentile columns of the whole result (the `clim` default: one shared scale for every subplot) |
| Scale | linear (`uselog` not set) | linear |
| Colour bar title | `Probability` | `P{p} thickness (m)`, or `P{p} of {name} ({unit})` |
| Caption (`hint`) | `Colours: hot_r, 0 to 1, as integrate.query_plot.` | `Colours: viridis, {min} to {max} {unit}, shared by P5, P50 and P95, as integrate.query_percentile_plot.` |

Rules that make the golden test possible and keep the colours honest:

- **Limits are computed by the server over the full result, never over the decimated or shown points**, and are the same
  for every percentile column; switching the percentile never rescales.
- **Not inverted** soundings are NaN in the values (ADR-0015): they are drawn as hollow rings, never coloured, and they
  never enter a limit, a mean or a median. The library's `percentile_values.min()` would give NaN on such a result; the
  app uses the minimum and maximum over the finite values (the same numbers the library gives when every sounding is
  inverted). parity-scout: candidate upstream note for `query_percentile_plot` (NaN-safe `clim`).
- **P = 0 must stay visible.** `hot_r` is white at 0; `query_plot` draws grey dots under the points for this reason
  (`plotPoints=True`). The Tier-2 map gives every sounding a thin neutral outline (or a backdrop dot) in
  `--color-text-muted` at reduced opacity, so white and near-black points read on the light and the dark theme.
- **Honest colour (rule 11 vs rule 2):** the colour maps are the library's. `viridis` is perceptually uniform and
  colourblind-safe. `hot_r` is not perceptually uniform, but its lightness rises monotonically from 1 (dark) to 0
  (white), so it reads without hue (greyscale, the common colour-vision deficiencies). The UI does not swap it: a
  different default is an upstream proposal, not a private choice (rule 1). The colour bar plus the headline, the second
  line and the focus readout (the value at the clicked sounding, as text) mean colour is never the only carrier.
- The map's `aria-label`: the headline and the caption, e.g. `Map of the probability per sounding. Mean probability 0.42
  · 11 693 soundings. Colours: hot_r, 0 to 1.`

Golden test (qa, rule 2): for one probability and one percentile fixture, the app's values, colour lookup table, limits
and NaN positions equal those of `ig.query_plot` / `ig.query_percentile_plot` on the same arrays (percentile: every
column, shared limits; a fixture with not-inverted soundings checks the finite-value limits).

### 4.4 Soundings not inverted (ADR-0015, `inversion-rejection.md` §8)

- The headline's sounding count is the **inverted** soundings (`n − n_not_inverted`), never the file's total.
- Under the second line, only when `k` > 0 (`hint`): `{k} soundings were not inverted in this run and are left out.`
  (`k` = 1: `1 sounding was not inverted in this run and is left out.`)
- Before the run (confirm, starting, running): `{k} soundings were not inverted in this run and will be left out.`
- The 409 for a POST with no inverted sounding: `No sounding of {POST name} was inverted in this run, so there is no
  posterior to ask.` (`role=alert`, in place of the answer).
- The map: hollow rings (§4.3).

## 5. Under the answer

### 5.1 How the question was understood

Fold, summary `How the question was understood`. Present after a translation. Inside: the AI model's interpretation
as text (`safeText`, at most 1000 characters, never HTML or Markdown), and under it `Translated by {model}.` (`hint`).

- After the JSON was edited (§5.2) or the hand-built form was run (§6.4), the summary becomes `How the question was
  understood (describes the original question, not your edits)` and the same sentence leads the text inside.
- An answer from loaded JSON with no translation: the fold says `No interpretation: this query was not written by the AI
  model.`

### 5.2 Query JSON (editable)

Fold, summary `Query JSON`. Always present, so a saved query can be run with no AI model at all.

```
▾ Query JSON
  Query JSON (sent to integrate.query)
  ┌──────────────────────────────────────────────────────────┐
  │ {                                                        │
  │   "constraints": [                                       │
  │     { "im": 2, "classes": [2], "thickness_mode": ...     │
  └──────────────────────────────────────────────────────────┘
  Edit it and press Run this JSON: no AI model is asked, so it costs nothing. Ctrl+Enter runs it.
  [Run this JSON]  [Save JSON...]  [Load JSON...]
```

- **Text:** the query exactly as the server sends it to `ig.query`, in the `ig.save_query` format (`json.dumps(q,
  indent=2)`), provided by the server (§11); the browser does not build it. A `<textarea>` with a visible label `Query JSON
  (sent to integrate.query)`, `--font-mono`, `--size-text-sm`, 12 rows, `spellcheck=false`, `autocapitalize=off`,
  `maxlength` 20 000. `Tab` leaves the field (it is not captured for indentation). Before any answer it is empty with the
  placeholder `{"constraints": [ ... ]} or {"metric": { ... }, "percentiles": [5, 50, 95]}`.
- **Run this JSON** (`.button`): runs the text as it is, with no translation: a `query` job when it has `"constraints"`,
  a `percentile` job when it has `"metric"` (the library's own dispatch rule). Same estimate, confirm, progress and
  cancel as Ask (§3.3, §7). `Ctrl+Enter` (`Cmd+Enter` on macOS) in the field does the same.
  - Before sending, the browser only checks that it can route the text: not JSON → `This is not valid JSON: {the
    browser's parser message}.`; neither key → `The JSON needs "constraints" (a probability) or "metric" (a range of
    values).`; both → `Give "constraints" or "metric", not both.` Everything else is checked by the server.
  - **Server 422:** shown inline under the field, `role=alert`, the field gets `aria-invalid=true` and
    `aria-describedby` the list: `The server cannot run this JSON:` then one item per error, `{path}: {message}`, with the
    path written as in the text the user edits (`constraints[0].thickness_threshold`, `metric.classes`), the request's
    wrapper (`body`, `query`) stripped. At most 10 items, then `and {n} more.` The messages are the server's, as text.
    A refusal without a field (the file lacks a model the JSON names): the server's sentence alone.
- **Edited:** any change to the text after an answer or a translation marks it edited (reverting to the exact text
  removes the mark). The interpretation fold then carries the note of §5.1.
- **Save JSON...** (`.button`): downloads the text as `{POST stem}-query.json` (it must parse as JSON first; otherwise the
  same message as above). Nothing is written into the project. Desktop: the native save dialog, same file.
- **Load JSON...** (`.button`): opens a file picker (`.json`, at most 100 kB). The file's text replaces the field and the
  fold opens; it does **not** run. Errors (`role=alert`, under the buttons): `This file is not JSON.`, `This file is
  larger than 100 kB.` A file written by `ig.save_query` must load and run unchanged.

### 5.3 Python (ADR-0016)

The shared folded-Python component (`module-form.md` "Folded Python"), present once there is an answer:

`Library calls: integrate.query, integrate.query_plot   ▸ Show Python` (percentile: `integrate.query,
integrate.query_percentile_plot`). Inside: the server's text, then **`Copy as Python`** (this view has the button: ADR-0018
and the approved plan; unlike Explore views, the answer is an action the user can repeat in a script), the `Copied.`
status and the clipboard fallback. Summary `aria-label`: `Show Python for the answer`.

The text (built by the server, one source with the provenance) reproduces the answer without calling the AI model again:

```python
import integrate
# The query below was written by anthropic/claude-opus-5-5 from: "What is the probability of more than 10 m clay
# in the top 30 m?" (to translate again: integrate.query_from_text(text, "PRIOR.h5", model=...))
query = {
    "constraints": [ ... ]
}
P, meta = integrate.query("POST.h5", query)
integrate.query_plot(P, meta, query_text="What is the probability of more than 10 m clay in the top 30 m?")
```

No key ever appears in it. After an edit, a load or the hand form, the comment says `# The query below was edited by
hand.` / `# Loaded from {file name}.` / `# Built with the question form.`

## 6. Next steps (the former Decision features)

Fold, summary `Next steps: an area, the volume, a comparison, or edit the question by hand`. Always present (the hand-built
question in §6.4 must be reachable without an AI model). Inside, four parts, each an h4 (`inspection-subheading`), in this
order. All controls, texts and jobs are today's Decision ones unless said otherwise; they start from **the answer's
query** instead of their own form.

### 6.1 Restrict to an area

The former step 1. Radio group, legend `Sum the volume over`:
`The whole survey` (default) · `An area where the probability is high enough (click a starting point on the answer map)`
· `My lasso or box (drawn on the Explore map or on the answer map)`.

- **Coherent area** (`find_coherent_area`): needs a probability answer. With a percentile answer (or none) the option is
  disabled and says `Needs a probability answer: ask a probability question first.`
  - It uses **the answer map** (no second map): a click on a sounding there sets the shared focus, and the area grows
    from it; its outline and seed cross are drawn on the answer map.
  - Controls, texts and re-growing as today: `Minimum probability` slider, `Maximum area (optional)` with unit, the
    status sentence (`Coherent area: {n} soundings, {area}, from sounding #{seed}, probability at least {p}.`), the
    hint `Click a sounding on the answer map above: the area grows from there through neighbours whose probability is at
    least the minimum.`, and the Region panel under it.
- **Lasso or box:** as today (`Your lasso or box: {n} soundings on the map.` or the reason it cannot be used).

### 6.2 Estimate the volume

The former step 2 (`region_volumes`, P5/P50/P95).

- What is summed comes from the answer: a percentile answer's `metric`; for a probability answer, its first constraint
  without the comparison (the server's `TextQueryResult.metric` rule). Shown as the sentence `{metric sentence}, summed
  over the {area}`.
- `Change what is summed` opens today's `MetricFormView` in place (the former "Write the material in words" fold is gone:
  to change the material in words, ask a new question).
- `Compute the volume`, the bar chart, the table and the hints: as today.

### 6.3 Comparison and export

`Add to the comparison` with optional notes, the session's comparison table and `Export JSON` / `Export Markdown`: as
today (file names stay `decision-*.json|md`; the comparison lives in this browser tab only).

### 6.4 Edit the question by hand

Today's `QuestionFormView` (models, classes, thresholds, depth window, up to 3 conditions, the plain sentence).

- Filled from the answer's question when it is a probability question; otherwise from today's default question.
- `Run the question` runs it as a `query` job. Its result **becomes the Answer above** (one answer on the page): the
  Query JSON is replaced by the form's query, the interpretation gets the "not your edits" note, and the heading says
  `Answer (from the question built by hand)`.
- Percentile questions have no hand form in this version: edit the Query JSON instead (the part's hint says so).

### 6.5 Map tool purpose lines

The answer map's purpose lines (`toolPurpose`, today `DECISION_MAP_PURPOSE`):
- Lasso: `Lasso: drag a free shape to select a region. The region is counted in the Region panel and offered in Next steps as "My lasso or box".`
- Box: `Box: drag a rectangle to select a region (the same region as the lasso: Region panel, Next steps).`
- Pan, Profile: the shared default lines.

The Explore map's Lasso and Box lines end `... and offered in Ask under Next steps as "My lasso or box".`
(`explore-profile.md`, `explore-region.md` §2).

## 7. States

| State | What the user sees |
|---|---|
| Jobs switched off / summary loading / no models | today's texts (`JOBS_DISABLED`; `Loading the posterior summary...`; `This file has no posterior statistics for any model, so there is nothing to ask a question about.`) |
| PRIOR of this POST not found | `role=alert` under the heading: `The PRIOR file this posterior was made from is not in the project, so no question can be answered here.` Ask and Run this JSON disabled. |
| `/api/llm` unavailable (old server) | The AI model line is hidden; Ask disabled with `Questions in words are not available on this server.`; Query JSON and Next steps work. |
| **LiteLLM not installed** on the server | Model line: `AI model: not available (LiteLLM is not installed on the server)`. Under the box: `Questions in words need the LiteLLM package on the server (pip install litellm). You can still run a query JSON below, or build the question by hand under Next steps.` Ask disabled; example buttons still fill the box; the Query JSON fold opens by itself (not remembered). |
| **No AI model available** (no key, no Ollama, nothing remembered) | The model setting is open (§2.3); Ask disabled with `Choose an AI model first (above).`; Query JSON and Next steps work. |
| **Translating** | `Understanding your question ({model})...`, indeterminate bar, `Cancel`. |
| **Evaluating** | `Computing the answer: {done} of {N} soundings`, bar, `Cancel`. Queued: `Waiting for a free worker...`. |
| **Long run** (estimate above `AUTO_SECONDS` = 10 s, the existing threshold) | The confirm box after the translation, with what was understood first, so the user can stop before paying for a wrong question: `Understood as: {interpretation}` then `{N} soundings, {n_post} realizations each: this can take {min} to {max}.` (and the not-inverted line), `[Run anyway]` `[Do not run]`. Runs within the threshold start by themselves. |
| Do not run | `Not run. The question's JSON is kept below.` The Query JSON holds the translation; focus returns to `Ask`. |
| **Cancel** | Translating: `Cancelled.` Evaluating: `Cancelled. The question's JSON is kept below.` Focus returns to `Ask` (or `Run this JSON`). |
| **The AI model said UNSUPPORTED** | `role=alert`: `The AI model says this question cannot be answered from this file:` then its reason as text (at most 500 characters). Then `Try other words, or look at What can I ask about?` (the words are a link-button that opens that fold and moves focus to it). |
| **Invalid answer** from the AI model (not JSON after its retry, or JSON the app cannot run) | `role=alert`: `The AI model's answer was not a query the app can run. Ask again, use other words, or write the query JSON yourself.` plus the `Library message` box (view-3d §5.1). If the answer was JSON but failed the app's check, that JSON is put into the Query JSON field (marked as not run) with the server's field errors under it, so it can be fixed by hand. |
| The AI model could not be reached (auth, network, timeout, model not found) | `role=alert`: `The AI model could not be reached.` + `Library message` box + a link-button `Change the AI model` that opens the setting and moves focus into it. |
| **Server 422 on edited JSON** | Inline under the field, with the field paths (§5.2). |
| **Interpretation after edits** | `(describes the original question, not your edits)` (§5.1). |
| **Soundings not inverted** | §4.4. |
| Result expired | today's `RESULT_EXPIRED` notice; the answer and everything built on it is cleared; the question and the JSON stay. |
| A job failed in the library | today's `JobStatusView` failure (constant headline + `Library message`). |

## 8. Keyboard path and accessibility

**Tab order** (only what is present and not folded): `AI model` summary → (open: the radio group, provider, model, key,
`Use this model`, `Cancel`) → `Your question` → each example button → `Ask` → `Cancel` (while running) / `Run anyway`,
`Do not run` (confirm) → `What can I ask about?` summary → the P5 | P50 | P95 group (one Tab stop; arrows move) → the
answer map (its own keys, as Explore) → `How the question was understood` summary → `Query JSON` summary → (open: the
field, `Run this JSON`, `Save JSON...`, `Load JSON...`) → `Show Python` summary → (open: `Copy as Python`) → `Next
steps` summary → its parts in order.

- **Keys:** `Enter` in the question box asks, `Shift+Enter` new line; `Ctrl/Cmd+Enter` in the JSON field runs it;
  `Enter`/`Space` on a summary opens or closes it (native).
- **Focus moves:**
  - After an answer: to the `Answer` heading, **only if focus is still on `Ask`, `Cancel` or `Run anyway`** (the user
    waited). If the user moved on (e.g. is typing), focus stays and the headline is announced by its polite live region.
  - After `Use this model` passes: to the AI model summary. After `Cancel`, `Do not run`: back to the button that
    started the run. After an example click: to the question box.
- **Live regions:** one polite status for the Ask progress, the headline (polite), alerts (`role=alert`) for failures,
  refusals and the 422 list only. The long library message is never in an alert (view-3d §5.1).
- **Names and labels:** every field has a visible label; the example buttons are named by their question; the folds'
  summaries are their names; on this page the Python summary carries `aria-label="Show Python for the answer"`.
- **Colour:** WCAG AA text contrast with the existing tokens in light and dark; colour is never the only carrier (§4.3);
  hollow rings plus the sentence for not-inverted soundings.
- **Targets:** at least 24 × 24 px (example buttons, radios, `Change`).
- **qa:** axe with zero serious violations on: the open model setting, translating, the confirm box, a probability
  answer, a percentile answer, the 422 state, the UNSUPPORTED state; light and dark.

### Plain wording

Use: question, answer, AI model, key, probability, soundings, P5 / P50 / P95 with `(low)`, `(middle)`, `(high)`, Query
JSON, Next steps. Do not show: LLM, job, slot, query dict, Tier, constraint (except as the JSON field name),
`text_query`, `llm_test`. `LiteLLM`, `Ollama` and `OLLAMA_HOST` appear only where the user must act on them (install,
start, set).

## 9. What left the visible default, and where it went

| Before (Decision tab) | Now (Ask tab) |
|---|---|
| Tab label `Decision`, heading `Decision` | `Ask` (module id still `decision`) |
| "Step 1 (optional): the area" with its radio choice | Next steps › Restrict to an area (§6.1) |
| Coherent-area slider, maximum area, its own probability map, Region panel | Next steps › Restrict to an area, drawn on the answer map |
| "Step 2: the volume", chart and table | Next steps › Estimate the volume (§6.2) |
| Comparison with Export JSON / Markdown | Next steps › Comparison and export (§6.3) |
| The hand-built question form and `Run the question` | Next steps › Edit the question by hand (§6.4) |
| Two folds "Write the question/material in words (LLM)" | Gone: the question box is the main element; Ask translates and answers in one click |
| `LLM model` and `API key` fields inside each fold | Gone: one app-wide AI model setting, folded (§2) |
| `Translate into the form` | Gone: Ask does it |
| The question's JSON (never shown before) | Query JSON fold, editable (§5.2) |
| Percentile questions (only used for volumes) | A percentile answer with its own maps (§4.2) |

Nothing is removed from the product: every former control is still reachable, at most two folds deep.

## 10. Later (not in this contract)

- Click a sounding to see its realizations and the matching ones (`ig.query_plot(..., ip=i, ...)`, UI_QUERY.md
  "Click to drill down"): a Tier-1 figure under the map.
- Showing or editing the system prompt (`query_from_text(..., system_prompt=...)`; the plan's optional
  `system_prompt` field).
- A hand form for percentile questions.

## 11. Data the view needs (handoff to core-dev; names are core-dev's to choose)

1. `GET /api/llm` (alias `/api/decision/llm`): as today (`litellm`, `env_keys` names, `ollama`, `models`,
   `default_model`) **plus** the Ollama address for display (credentials stripped) and **one preset model per provider**
   (Claude, OpenAI, Gemini, Mistral), so the browser hard-codes no model name.
2. `llm_test` job: passes / fails, with the library message as `error_detail` (key removed); cancelable.
3. `text_query` result: for a percentile answer also its `percentiles`; for both kinds the **query JSON text exactly as
   it goes to `ig.query`** (the `ig.save_query` format); failure codes that tell apart UNSUPPORTED (with the reason),
   an invalid answer (with the offending JSON when it parsed), and "could not reach the provider".
4. `percentile` job: per percentile the median (for the headline, over inverted soundings), min, max; `n`,
   `n_not_inverted`; the unit; the shared limits over all columns and finite values; `GET /api/jobs/{id}/map?percentile=`
   serving one column with `clim` = the shared limits, `cmap` `viridis`, and a `colour_source` naming
   `query_percentile_plot`. The probability map's `colour_source` should name `query_plot` (`hot_r`, 0 to 1).
5. The Python text of §5.3 for an answer (query + plot call, with the comment line), one source with the provenance.
6. A 422 with pydantic `loc`s for a JSON run that fails the schema, and a library-format file from `ig.save_query`
   accepted as is.

## 12. Acceptance (per agent)

- **web-dev:** the auto choice of §2.1 in each case (env key, Ollama skipping `:cloud`, remembered model, nothing); the
  folded line texts of §2.2; a typed key never in storage, URL or DOM attribute after use; `Use this model` folds on
  success and stays open on failure; one-click Ask (translate → answer); examples fill without asking; Run this JSON
  makes no AI call; 422 at the field path; the "not your edits" note; every state of §7; the Tab order of §8.
- **viz-dev:** the answer map and colour bar of §4.3 (shared percentile limits, NaN rings, P = 0 visible in both themes),
  the switch swapping one column without rescaling.
- **qa:** the golden tests of §4.3; e2e with a fake `query_from_text` (probability, percentile, UNSUPPORTED, edit JSON
  and run); axe of §8; visual regression of a probability and a percentile answer in light and dark.
- **docs-writer:** user page "Ask a question in words".
