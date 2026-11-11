// The generic module form renderer (ADR-0006: the custom renderer; docs/design/module-form.md §2, §3, §7). It reads a
// parsed `ModuleSpec` and its `x-*` vocabulary and has no per-module code. The state lives with the caller (pure data,
// `formState.ts`); this component only draws it and reports edits.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { CheckError } from "./check";
import { formatNumber } from "./check";
import { isChanged, numberText, type Draft, type Evaluation, type FormState } from "./formState";
import { hasDefaultCheckbox, isNumeric, isOutputField, type FieldError, type FieldSpec, type FormSpec, type JsonPrimitive } from "./spec";
import { DEFAULT_WIDGETS, type WidgetContext, type WidgetRegistry } from "./widgets";

/** Docstrings longer than this show their first sentence and a `More` button. */
export const LONG_HELP = 160;
export const SERVER_REFUSED = "The server refused these values.";

export const fieldId = (idBase: string, name: string): string => `${idBase}-f-${name}`;

/** The errors that are on screen: a field's after it was left or Run was pressed, a rule's when either field was. */
export interface ShownErrors {
  /** Messages by field (only visible fields). */
  byField: Map<string, string[]>;
  /** Server errors that name no visible field. */
  general: string[];
}

export function shownErrors(
  spec: FormSpec,
  state: FormState,
  evaluation: Evaluation,
  serverErrors: readonly FieldError[] = [],
): ShownErrors {
  const byField = new Map<string, string[]>();
  const add = (field: string, message: string) => {
    const list = byField.get(field) ?? [];
    if (!list.includes(message)) list.push(message);
    byField.set(field, list);
  };
  const seen = (name: string): boolean => state.submitted || state.touched[name] === true;
  for (const e of evaluation.errors as CheckError[]) {
    if (!evaluation.visible.has(e.field)) continue;
    const show = e.rule !== undefined ? e.rule.some(seen) : seen(e.field);
    if (show) add(e.field, e.message);
  }
  const general: string[] = [];
  // A server error the browser did not predict: on its field when the server names one, else in the summary.
  for (const e of serverErrors) {
    if (evaluation.visible.has(e.field) && spec.fields.some((f) => f.name === e.field)) {
      if (!evaluation.errors.some((c) => c.field === e.field)) add(e.field, e.message);
    } else if (!general.includes(SERVER_REFUSED)) general.push(SERVER_REFUSED);
  }
  return { byField, general };
}

function splitHelp(text: string): { first: string; rest: string } {
  if (text.length <= LONG_HELP) return { first: text, rest: "" };
  const m = /^(.+?[.!?])\s+(\S[\s\S]*)$/.exec(text);
  return m === null ? { first: text, rest: "" } : { first: m[1] ?? text, rest: m[2] ?? "" };
}

function literal(value: unknown): string {
  if (typeof value === "number") return formatNumber(value);
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** `uniform shows NLAY_min, NLAY_max. chi2 shows NLAY_deg.` for the field that controls others. */
export function visibilityText(spec: FormSpec, name: string): string {
  const groups = new Map<string, { values: readonly JsonPrimitive[]; fields: string[] }>();
  for (const f of spec.fields) {
    if (f.visibleIf?.field !== name) continue;
    const key = JSON.stringify(f.visibleIf.in);
    const group = groups.get(key) ?? { values: f.visibleIf.in, fields: [] };
    group.fields.push(f.title);
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => `${g.values.map(literal).join(" or ")} shows ${g.fields.join(", ")}.`).join(" ");
}

/**
 * What a page says about one of its fields instead of the spec's words (the design's texts; ADR-0006 keeps the library
 * name as the label unless a page's design names the control otherwise):
 * - `label`: plain label text (`Repeatable (one core, slower)`); `null`: no label, the widget labels itself;
 * - `hint`: replaces the docstring hint (`""`: none);
 * - `note`: a sentence added to the hint (live facts, e.g. `Uses all 100,000 realizations of the PRIOR.`).
 */
export interface FieldText {
  label?: string | null;
  hint?: string;
  note?: string;
}

interface FieldProps {
  spec: FormSpec;
  field: FieldSpec;
  state: FormState;
  idBase: string;
  messages: readonly string[];
  widgets: WidgetRegistry;
  context: WidgetContext;
  text: FieldText | undefined;
  onDraft: (name: string, draft: Draft) => void;
  onLibDefault: (name: string, on: boolean) => void;
  onBlur: (name: string) => void;
  setDrafts: (drafts: Readonly<Record<string, Draft>>) => void;
  messagesOf: (name: string) => readonly string[];
}

function Label({ field, htmlFor, text }: { field: FieldSpec; htmlFor?: string; text?: string }) {
  if (text !== undefined) return <label htmlFor={htmlFor}>{text}</label>;
  return (
    <label htmlFor={htmlFor}>
      <code className="field-name">{field.title}</code>
      {field.unit !== null && ` [${field.unit}]`}
    </label>
  );
}

function Field({ spec, field, state, idBase, messages, widgets, context, text, onDraft, onLibDefault, onBlur, setDrafts, messagesOf }: FieldProps) {
  const [more, setMore] = useState(false);
  const id = fieldId(idBase, field.name);
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const noteId = `${id}-note`;
  const invalid = messages.length > 0;
  const draft = state.drafts[field.name] ?? null;
  const onDefault = state.libDefault[field.name] === true;
  const { first, rest } = splitHelp(text?.hint ?? field.description);
  const shows = visibilityText(spec, field.name);
  const differs = field.hasDefault && field.default !== null && !field.app && isChanged(field, state);
  const note = text?.note ?? "";
  const hasHint = first !== "" || shows !== "" || differs || field.viaKwargs || note !== "";
  // Only ids that exist (the spike's dangling ids must not come back); the note id is added by the widget's own render.
  const noteShown = isOutputField(field) && context.output.taken && !invalid;
  const describedBy = [hasHint ? hintId : null, invalid ? errId : null, noteShown ? noteId : null].filter((x) => x !== null).join(" ") || undefined;
  const blur = () => onBlur(field.name);
  const set = (d: Draft) => onDraft(field.name, d);

  let control: ReactNode;
  const Widget = field.widget !== null ? widgets[field.widget] : undefined;
  if (Widget !== undefined) {
    control = (
      <Widget
        field={field}
        id={id}
        value={draft}
        state={state}
        onChange={set}
        onBlur={blur}
        describedBy={describedBy}
        invalid={invalid}
        context={context}
        noteId={noteId}
        setDrafts={setDrafts}
        touch={onBlur}
        idOf={(name) => fieldId(idBase, name)}
        messagesOf={messagesOf}
      />
    );
  } else if (field.type === "boolean" && field.enum === null) {
    control = (
      <span className="check">
        <input id={id} type="checkbox" checked={draft === true} aria-describedby={describedBy} aria-invalid={invalid || undefined} onBlur={blur} onChange={(e) => set(e.target.checked)} />
        <Label field={field} htmlFor={id} text={text?.label ?? undefined} />
      </span>
    );
  } else if (field.enum !== null) {
    const enumValues = field.enum;
    const index = enumValues.findIndex((m) => typeof m === typeof draft && m === draft);
    control = (
      <select
        id={id}
        value={draft === null ? "" : String(index)}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onBlur={blur}
        onChange={(e) => set(e.target.value === "" ? null : (enumValues[Number(e.target.value)] ?? null))}
      >
        {(field.nullable || draft === null) && <option value="">{field.nullable ? "Library default" : "—"}</option>}
        {enumValues.map((m, i) => (
          <option key={i} value={String(i)}>
            {literal(m)}
          </option>
        ))}
      </select>
    );
  } else if (field.type === "array" && field.itemsEnum !== null) {
    const chosen = Array.isArray(draft) ? draft : [];
    control = (
      <span className="class-checks">
        {field.itemsEnum.map((m, i) => (
          <span className="check" key={i}>
            <input
              id={i === 0 ? id : `${id}-${i}`}
              type="checkbox"
              checked={chosen.some((c) => c === m)}
              aria-describedby={describedBy}
              onBlur={blur}
              onChange={(e) => set(e.target.checked ? [...chosen, m] : chosen.filter((c) => c !== m))}
            />
            <label htmlFor={i === 0 ? id : `${id}-${i}`}>{literal(m)}</label>
          </span>
        ))}
      </span>
    );
  } else if (isNumeric(field)) {
    control = (
      <input
        id={id}
        type="number"
        className="field-number"
        value={onDefault ? "" : typeof draft === "string" ? draft : numberText(draft)}
        placeholder={onDefault ? "library default" : undefined}
        disabled={onDefault}
        min={field.minimum ?? undefined}
        max={field.maximum ?? undefined}
        step={field.type === "integer" ? 1 : "any"}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onBlur={blur}
        onChange={(e) => set(e.target.value)}
      />
    );
  } else {
    control = (
      <input
        id={id}
        type="text"
        value={onDefault ? "" : typeof draft === "string" ? draft : ""}
        placeholder={onDefault ? "library default" : undefined}
        disabled={onDefault}
        maxLength={field.maxLength ?? undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onBlur={blur}
        onChange={(e) => set(e.target.value)}
      />
    );
  }

  const isGroup = field.type === "array" && field.itemsEnum !== null && Widget === undefined;
  const noLabel = (field.type === "boolean" && field.enum === null && Widget === undefined) || text?.label === null;
  const label = noLabel ? null : <Label field={field} htmlFor={isGroup ? undefined : id} text={text?.label ?? undefined} />;
  const hint = hasHint && (
    <p id={hintId} className="hint field-hint">
      {first}
      {note !== "" && `${first === "" ? "" : " "}${note}`}
      {rest !== "" && (
        <>
          {" "}
          <button type="button" className="link-button" aria-expanded={more} onClick={() => setMore(!more)}>
            More
          </button>
          {more && <span className="field-more">{` ${rest}`}</span>}
        </>
      )}
      {shows !== "" && ` ${shows}`}
      {differs && ` Library default: ${literal(field.default)}`}
      {field.viaKwargs && <span className="field-kwargs">{" (via **kwargs)"}</span>}
    </p>
  );
  const body = (
    <>
      {hasDefaultCheckbox(field) && (
        <span className="check">
          <input
            id={`${id}-default`}
            type="checkbox"
            checked={onDefault}
            onChange={(e) => {
              onLibDefault(field.name, e.target.checked);
            }}
          />
          <label htmlFor={`${id}-default`}>
            Library default<span className="visually-hidden">{` for ${field.title}`}</span>
          </label>
        </span>
      )}
      {control}
      {hint}
      {invalid && (
        <p id={errId} className="field-error">
          {messages.join(" ")}
        </p>
      )}
    </>
  );
  if (isGroup) {
    return (
      <fieldset className="field field-set" data-field={field.name}>
        <legend>
          <code className="field-name">{field.title}</code>
        </legend>
        {body}
      </fieldset>
    );
  }
  return (
    <div className="field" data-field={field.name}>
      {label}
      {body}
    </div>
  );
}

/** Consecutive fields of the same `x-group` in one fieldset with that legend. */
function Groups({ fields, render }: { fields: FieldSpec[]; render: (f: FieldSpec) => ReactNode }) {
  const runs: { group: string | null; fields: FieldSpec[] }[] = [];
  for (const f of fields) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.group === f.group) last.fields.push(f);
    else runs.push({ group: f.group, fields: [f] });
  }
  return (
    <>
      {runs.map((run, i) =>
        run.group === null ? (
          <Fragment key={i}>{run.fields.map(render)}</Fragment>
        ) : (
          <fieldset key={i} className="field-group">
            <legend>{run.group}</legend>
            {run.fields.map(render)}
          </fieldset>
        ),
      )}
    </>
  );
}

export interface SpecFormProps {
  spec: FormSpec;
  state: FormState;
  evaluation: Evaluation;
  /** Errors of the server's check that the browser did not predict. */
  serverErrors?: readonly FieldError[];
  /** A user edit (`field` = the field changed; `null` for touched/blur bookkeeping). */
  onChange: (next: FormState, field: string | null) => void;
  idBase: string;
  context: WidgetContext;
  widgets?: WidgetRegistry;
  /** Increment to move the focus to the error summary (a refused Run). */
  summaryFocus?: number;
  /**
   * Fields this form does not draw: a page's widget draws them, or they do not apply (the page sends their defaults).
   * `x-per-type` fields are never drawn on their own (the widget of their `field` draws them as columns).
   */
  omit?: ReadonlySet<string>;
  /** A page's words for some of its fields (`FieldText`). */
  fieldText?: Readonly<Record<string, FieldText>>;
  /** The summary of the advanced disclosure (default `Advanced`; the inversion page says `More options`). */
  advancedLabel?: string;
  /** Drawn after the main groups (before the advanced disclosure): read-only lines such as the backend. */
  afterMain?: ReactNode;
  /** Drawn first inside the open advanced disclosure. */
  advancedTop?: ReactNode;
}

const NONE: ReadonlySet<string> = new Set();

export default function SpecForm({
  spec,
  state,
  evaluation,
  serverErrors = [],
  onChange,
  idBase,
  context,
  widgets = DEFAULT_WIDGETS,
  summaryFocus = 0,
  omit = NONE,
  fieldText = {},
  advancedLabel = "Advanced",
  afterMain = null,
  advancedTop = null,
}: SpecFormProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  const summaryHeading = useRef<HTMLHeadingElement>(null);
  const shown = shownErrors(spec, state, evaluation, serverErrors);
  const visible = spec.fields.filter((f) => evaluation.visible.has(f.name));
  const drawn = visible.filter((f) => !omit.has(f.name) && f.perType === null);
  const main = drawn.filter((f) => !f.advanced && !isOutputField(f));
  const advanced = drawn.filter((f) => f.advanced && !isOutputField(f));
  const outputs = drawn.filter(isOutputField);
  const advancedInvalid = advanced.filter((f) => shown.byField.has(f.name)).length;
  const advancedChanged = advanced.filter((f) => isChanged(f, state)).length;

  useEffect(() => {
    if (advancedInvalid > 0) setAdvancedOpen(true);
  }, [advancedInvalid]);

  useEffect(() => {
    if (summaryFocus > 0) summaryHeading.current?.focus();
  }, [summaryFocus]);

  useEffect(() => {
    if (pendingFocus === null) return;
    document.getElementById(fieldId(idBase, pendingFocus))?.focus();
    setPendingFocus(null);
  }, [pendingFocus, idBase]);

  const onDraft = (name: string, draft: Draft) => onChange({ ...state, drafts: { ...state.drafts, [name]: draft } }, name);
  const onLibDefault = (name: string, on: boolean) => {
    const field = spec.fields.find((f) => f.name === name);
    const drafts = { ...state.drafts };
    // Unchecking enables the control with the last value or the default.
    if (!on && field !== undefined && (drafts[name] === "" || drafts[name] === null) && field.hasDefault && field.default !== null) {
      drafts[name] = isNumeric(field) ? numberText(field.default) : (field.default as Draft);
    }
    onChange({ ...state, drafts, libDefault: { ...state.libDefault, [name]: on } }, name);
  };
  const onBlur = (name: string) => {
    if (state.touched[name] !== true) onChange({ ...state, touched: { ...state.touched, [name]: true } }, null);
  };
  // Several fields at once; the change is reported as the first one's.
  const setDrafts = (drafts: Readonly<Record<string, Draft>>) => {
    const names = Object.keys(drafts);
    if (names.length > 0) onChange({ ...state, drafts: { ...state.drafts, ...drafts } }, names[0] ?? null);
  };
  const messagesOf = (name: string): readonly string[] => shown.byField.get(name) ?? [];
  const render = (f: FieldSpec) => (
    <Field
      key={f.name}
      spec={spec}
      field={f}
      state={state}
      idBase={idBase}
      messages={shown.byField.get(f.name) ?? []}
      widgets={widgets}
      context={context}
      text={fieldText[f.name]}
      onDraft={onDraft}
      onLibDefault={onLibDefault}
      onBlur={onBlur}
      setDrafts={setDrafts}
      messagesOf={messagesOf}
    />
  );

  const summaryFields = visible.filter((f) => shown.byField.has(f.name));
  const count = summaryFields.length + shown.general.length;
  const showSummary = state.submitted && count > 0;
  const focusField = (f: FieldSpec) => {
    if (f.advanced) setAdvancedOpen(true);
    setPendingFocus(f.name);
  };

  return (
    <div className="spec-form">
      {showSummary && (
        <div role="alert" className="error-summary">
          <h3 ref={summaryHeading} tabIndex={-1} className="error-summary-heading">
            {count === 1 ? "1 field needs attention" : `${count} fields need attention`}
          </h3>
          <ul>
            {summaryFields.map((f) => (
              <li key={f.name}>
                <button type="button" className="link-button" onClick={() => focusField(f)}>
                  {`${f.title}: ${(shown.byField.get(f.name) ?? []).join(" ")}`}
                </button>
              </li>
            ))}
            {shown.general.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      <Groups fields={main} render={render} />
      {afterMain}
      {advanced.length > 0 && (
        <details className="form-advanced" open={advancedOpen} onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}>
          <summary>
            {`${advancedLabel} (${advanced.length})`}
            {advancedChanged > 0 && ` · ${advancedChanged} changed`}
            {advancedInvalid > 0 && ` · ${advancedInvalid} ${advancedInvalid === 1 ? "needs" : "need"} attention`}
          </summary>
          {advancedOpen && (
            <>
              {advancedTop}
              <Groups fields={advanced} render={render} />
            </>
          )}
        </details>
      )}
      {outputs.length > 0 && <div className="form-output">{outputs.map(render)}</div>}
    </div>
  );
}
