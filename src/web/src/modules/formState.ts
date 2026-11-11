// The state of one module form, as plain data and pure functions (docs/design/module-form.md §2–4):
// - `drafts`: what each control holds. Number fields keep their text while it is edited (so "1e" or "-" can be typed);
//   other fields hold their JSON value (`null` = not sent);
// - `libDefault`: fields on "Library default" (the value is not sent; the draft is kept for when it is unchecked);
// - `touched`: fields that were left once (their checks show from then on), `submitted`: Run was pressed (all show).
import { checkParams, isVisible, fillDefaults, REQUIRED, type CheckError, type CheckResult } from "./check";
import { hasDefaultCheckbox, isNumeric, isOutputField, type FieldSpec, type FormSpec } from "./spec";

export type Draft = string | number | boolean | null | readonly (string | number | boolean | null)[];

export interface FormState {
  drafts: Readonly<Record<string, Draft>>;
  libDefault: Readonly<Record<string, boolean>>;
  touched: Readonly<Record<string, boolean>>;
  submitted: boolean;
}

export const NAME_RULE = "Use a plain file name (letters, digits, - _ .).";
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** The text a number control shows for `value`. */
export function numberText(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

/** The value of a number control's text: `null` when empty, a number, or the text itself (the check refuses it). */
export function parseNumberText(text: string): number | string | null {
  const t = text.trim();
  if (t === "") return null;
  if (!NUMBER_TEXT.test(t)) return text;
  const n = Number(t);
  return Number.isFinite(n) ? n : text;
}

function draftOf(field: FieldSpec, value: unknown): Draft {
  if (isNumeric(field)) return numberText(value);
  if (isOutputField(field)) return typeof value === "string" ? value : null;
  if (value === undefined) return null;
  if (Array.isArray(value)) return value.filter((v): v is string | number | boolean | null => v === null || typeof v !== "object");
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return null;
}

/** The form with every field on its spec default (`values` override single fields, e.g. a random seed). */
export function initialState(spec: FormSpec, values: Readonly<Record<string, unknown>> = {}): FormState {
  const drafts: Record<string, Draft> = {};
  const libDefault: Record<string, boolean> = {};
  for (const f of spec.fields) {
    const value = f.name in values ? values[f.name] : f.hasDefault ? f.default : null;
    drafts[f.name] = draftOf(f, value);
    if (hasDefaultCheckbox(f)) libDefault[f.name] = value === null || value === undefined;
  }
  return { drafts, libDefault, touched: {}, submitted: false };
}

/** The value of one field as the checks see it (`null` = not sent). */
export function fieldValue(field: FieldSpec, state: FormState): unknown {
  if (state.libDefault[field.name] === true) return null;
  const draft = state.drafts[field.name] ?? null;
  if (isNumeric(field)) return typeof draft === "string" ? parseNumberText(draft) : draft;
  if (isOutputField(field)) return typeof draft === "string" && draft.trim() !== "" ? draft.trim() : null;
  return draft;
}

/** Every field's value (hidden ones too: visibility is the checks' business). */
export function formValues(spec: FormSpec, state: FormState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of spec.fields) out[f.name] = fieldValue(f, state);
  return out;
}

export interface Evaluation extends CheckResult {
  /** Names of the fields that are shown (not hidden by `x-visible-if`). */
  visible: Set<string>;
}

/**
 * The shared checks plus what only the form knows: a field taken off "Library default" but left empty, and the output
 * name rules (the server says the same, `NAME_RULE`).
 */
export function evaluate(spec: FormSpec, state: FormState): Evaluation {
  const values = formValues(spec, state);
  const result = checkParams(spec, values);
  const hidden = new Set(result.hidden);
  const errors: CheckError[] = [...result.errors];
  const has = new Set(errors.map((e) => e.field));
  for (const f of spec.fields) {
    if (hidden.has(f.name) || has.has(f.name)) continue;
    if (hasDefaultCheckbox(f) && state.libDefault[f.name] !== true && values[f.name] === null) {
      errors.push({ field: f.name, message: REQUIRED });
    } else if (isOutputField(f) && typeof values[f.name] === "string") {
      const name = values[f.name] as string;
      if (!PLAIN_NAME.test(name) || (f.maxLength !== null && name.length > f.maxLength)) errors.push({ field: f.name, message: NAME_RULE });
    }
  }
  const visible = new Set(spec.fields.filter((f) => !hidden.has(f.name)).map((f) => f.name));
  return { ...result, errors, visible };
}

export interface RequestParts {
  /** The library and app values by field name, without the output name. */
  params: Record<string, unknown>;
  /** The output name (`null`: the module's default name). */
  output: string | null;
}

/** What a request carries: the values the checks send, the output name apart. */
export function requestParts(spec: FormSpec, sent: Readonly<Record<string, unknown>>): RequestParts {
  const params: Record<string, unknown> = {};
  let output: string | null = null;
  for (const f of spec.fields) {
    if (!(f.name in sent)) continue;
    if (isOutputField(f)) output = typeof sent[f.name] === "string" ? (sent[f.name] as string) : null;
    else params[f.name] = sent[f.name];
  }
  return { params, output };
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Does the field differ from its spec default? (`x-app` fields never count: the seed is random by design.) */
export function isChanged(field: FieldSpec, state: FormState): boolean {
  if (field.app) return false;
  const value = fieldValue(field, state);
  const def = field.hasDefault ? field.default : null;
  return !sameJson(value ?? null, def ?? null);
}

/** Set fields to `values` (a preset): returns the new state and how many shown values changed. */
export function applyValues(spec: FormSpec, state: FormState, values: Readonly<Record<string, unknown>>): { state: FormState; changed: number } {
  const drafts: Record<string, Draft> = { ...state.drafts };
  const libDefault: Record<string, boolean> = { ...state.libDefault };
  let changed = 0;
  for (const f of spec.fields) {
    if (!(f.name in values)) continue;
    const before = fieldValue(f, state);
    const value = values[f.name];
    drafts[f.name] = draftOf(f, value);
    if (hasDefaultCheckbox(f)) libDefault[f.name] = value === null;
    const after = fieldValue(f, { ...state, drafts, libDefault });
    if (!sameJson(before ?? null, after ?? null)) changed += 1;
  }
  return { state: { ...state, drafts, libDefault }, changed };
}

/** Every library field back to its spec default; the app's own fields (seed, output name) stay. */
export function resetToDefaults(spec: FormSpec, state: FormState): FormState {
  const fresh = initialState(spec);
  const drafts: Record<string, Draft> = { ...fresh.drafts };
  const libDefault: Record<string, boolean> = { ...fresh.libDefault };
  for (const f of spec.fields) {
    if (!f.app) continue;
    drafts[f.name] = state.drafts[f.name] ?? null;
    if (f.name in state.libDefault) libDefault[f.name] = state.libDefault[f.name] === true;
  }
  return { drafts, libDefault, touched: {}, submitted: false };
}

function sameKind(a: FieldSpec, b: FieldSpec): boolean {
  return a.type === b.type && (a.enum === null) === (b.enum === null) && isOutputField(a) === isOutputField(b);
}

export interface CarryOver {
  state: FormState;
  /** Fields that took the previous spec's value. */
  kept: number;
  /** Fields that came back as they were left in this spec earlier in the session. */
  restored: number;
  /** Fields on the new spec's defaults. */
  defaults: number;
}

/**
 * Switch to `to` (module-form §1): fields with the same name and type that are valid in `to` keep their value; the
 * others take `base` (the values `to` was left with earlier in this session, else its defaults). The app's own fields
 * carry over too but are not counted.
 */
export function carryOver(from: FormSpec, fromState: FormState, to: FormSpec, base: FormState): CarryOver {
  const drafts: Record<string, Draft> = { ...base.drafts };
  const libDefault: Record<string, boolean> = { ...base.libDefault };
  const fresh = initialState(to);
  let kept = 0;
  let restored = 0;
  for (const f of to.fields) {
    const old = from.fields.find((o) => o.name === f.name);
    let carried = false;
    if (old !== undefined && sameKind(old, f)) {
      const value = fieldValue(old, fromState);
      const single: FormSpec = { ...to, fields: [f], rules: [], required: [] };
      const ok = value === null ? f.nullable : checkParams(single, { [f.name]: value }).errors.length === 0;
      // An unchanged draft that is on "Library default" carries as that.
      if (ok) {
        drafts[f.name] = fromState.drafts[f.name] ?? null;
        if (hasDefaultCheckbox(f)) libDefault[f.name] = value === null;
        carried = true;
      }
    }
    if (f.app) continue;
    if (carried) kept += 1;
    else if (!sameJson(fieldValue(f, { ...base, drafts, libDefault }) ?? null, fieldValue(f, fresh) ?? null)) restored += 1;
  }
  const total = to.fields.filter((f) => !f.app).length;
  return { state: { drafts, libDefault, touched: {}, submitted: false }, kept, restored, defaults: total - kept - restored };
}

/** Fields that render (not hidden), keeping the values of hidden ones for when they return. */
export function visibleFields(spec: FormSpec, state: FormState): FieldSpec[] {
  const filled = fillDefaults(spec, formValues(spec, state));
  return spec.fields.filter((f) => isVisible(f, filled, spec.fields));
}

/** A stable text of the values a request depends on (for "is this answer still about the current values"). */
export function valuesKey(module: string, parts: RequestParts): string {
  return JSON.stringify([module, parts.params, parts.output]);
}
