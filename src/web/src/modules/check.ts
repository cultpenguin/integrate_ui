// THE browser check of module values: the same steps as the server's `integrate_ui.modules.spec.check_params`
// (ADR-0006 amendments), so the instant answer here and the authoritative one there agree. Both pass the shared vectors
// `tests/backend/module_rule_vectors.json` and `module_rule_vectors_inversion.json` (check.test.ts). The steps:
//   1. a key that is not a property is an error (`Unknown parameter.`) on that key;
//   2. each property takes the given value, else its `default`;
//   3. a property whose `x-visible-if` does not hold (the controlling value after step 2 is not in `in`) is hidden:
//      not checked, not sent; so is a property whose controlling field is itself hidden (a chain);
//   4. `null` on an `x-nullable` property is not sent; on any other property it is `Required.`;
//   5. type and range (`integer`, `number`, `boolean`, `string`, `enum`; minimum / exclusiveMinimum / maximum /
//      exclusiveMaximum); `array`: a list (`Enter a list.`), `minItems` (`Choose at least one.` / `Choose at least
//      {n}.`), `maxItems` (`At most {n} values.`), every item with the checks above prefixed `Value {k}: ` (1-based),
//      then `uniqueItems` (`Each value only once.`);
//   6. rules (`le`: a <= b, `lt`: a < b) only when both fields are sent and valid; the message goes to field b with
//      `{a}` replaced by field a's value; a sent `x-per-type` list must have one value per entry of its sent `field`
//      (`One value per data type in use ({n}).`).
// Numbers in messages as the server writes them: whole values grouped (`2,000,000`), others like Python's
// `format(x, ",")` (`1,000.5`, `1e-05`).
import type { FieldSpec, FormSpec, ItemSpec } from "./spec";

export const UNKNOWN = "Unknown parameter.";
export const REQUIRED = "Required.";

export interface CheckError {
  field: string;
  message: string;
  /** The rule's two fields when the error comes from a cross-field rule. */
  rule?: readonly [string, string];
}

export interface CheckResult {
  /** The values sent to the library (visible, not null, valid; schema order; `x-app` fields included). */
  sent: Record<string, unknown>;
  errors: CheckError[];
  hidden: string[];
}

function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** A number as the server's messages write it (Python `f"{int(x):,}"` for whole values, else `format(x, ",")`). */
export function formatNumber(value: number | boolean): string {
  if (typeof value === "boolean") return value ? "True" : "False";
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) {
    const text = BigInt(value).toString();
    return text.startsWith("-") ? `-${groupDigits(text.slice(1))}` : groupDigits(text);
  }
  // Python's repr switches to the exponent form below 1e-4 (non-whole floats never reach 1e16).
  const [mantissa = "", exponentText = "0"] = value.toExponential().split("e");
  const exponent = Number(exponentText);
  if (exponent < -4) {
    const sign = exponent < 0 ? "-" : "+";
    return `${mantissa}e${sign}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  const text = String(value);
  const negative = text.startsWith("-");
  const [whole = "", fraction] = (negative ? text.slice(1) : text).split(".");
  return `${negative ? "-" : ""}${groupDigits(whole)}${fraction === undefined ? "" : `.${fraction}`}`;
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const sameMember = (value: unknown, member: unknown): boolean => typeof value === typeof member && value === member;

function typeError(field: FieldSpec | ItemSpec, value: unknown): string | null {
  if (field.enum !== null) {
    return field.enum.some((m) => sameMember(value, m)) ? null : "Choose one of the listed values.";
  }
  switch (field.type) {
    case "integer":
      return isNumber(value) && Number.isInteger(value) ? null : "Enter a whole number.";
    case "number":
      return isNumber(value) ? null : "Enter a number.";
    case "boolean":
      return typeof value === "boolean" ? null : "Enter true or false.";
    case "string":
      return typeof value === "string" ? null : "Enter a text.";
    default:
      // A property the vocabulary does not have: refuse rather than guess (as the server does).
      return "Enter a valid value.";
  }
}

function rangeError(field: FieldSpec | ItemSpec, value: unknown): string | null {
  if (!isNumber(value)) return null;
  if (field.minimum !== null && value < field.minimum) return `Must be at least ${formatNumber(field.minimum)}.`;
  if (field.exclusiveMinimum !== null && value <= field.exclusiveMinimum) return `Must be greater than ${formatNumber(field.exclusiveMinimum)}.`;
  if (field.maximum !== null && value > field.maximum) return `Must be at most ${formatNumber(field.maximum)}.`;
  if (field.exclusiveMaximum !== null && value >= field.exclusiveMaximum) return `Must be less than ${formatNumber(field.exclusiveMaximum)}.`;
  return null;
}

const NO_ITEMS: ItemSpec = { type: "other", enum: null, minimum: null, exclusiveMinimum: null, maximum: null, exclusiveMaximum: null };

function arrayError(field: FieldSpec, value: unknown): string | null {
  if (!Array.isArray(value)) return "Enter a list.";
  if (field.minItems !== null && value.length < field.minItems) {
    return field.minItems === 1 ? "Choose at least one." : `Choose at least ${formatNumber(field.minItems)}.`;
  }
  if (field.maxItems !== null && value.length > field.maxItems) return `At most ${formatNumber(field.maxItems)} values.`;
  const items = field.items ?? NO_ITEMS;
  for (let k = 0; k < value.length; k++) {
    const message = typeError(items, value[k]) ?? rangeError(items, value[k]);
    if (message !== null) return `Value ${k + 1}: ${message}`;
  }
  if (field.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) return "Each value only once.";
  return null;
}

function valueError(field: FieldSpec, value: unknown): string | null {
  if (field.type === "array") return arrayError(field, value);
  return typeError(field, value) ?? rangeError(field, value);
}

const MISSING: unique symbol = Symbol("missing");

/**
 * Does the `x-visible-if` of `field` hold for `filled` (defaults filled in), and is its controlling field visible too
 * (chains: `T_base` behind `autoT` behind `per_type_T`)? A cycle is hidden, as on the server.
 */
export function isVisible(field: FieldSpec, filled: Readonly<Record<string, unknown>>, fields: readonly FieldSpec[]): boolean {
  const seen = new Set<string>();
  let current: FieldSpec | undefined = field;
  while (current !== undefined) {
    const condition: FieldSpec["visibleIf"] = current.visibleIf;
    if (condition === null) return true;
    const value = filled[condition.field];
    if (!condition.in.some((m) => sameMember(value, m))) return false;
    if (seen.has(condition.field)) return false;
    seen.add(condition.field);
    current = fields.find((f) => f.name === condition.field);
  }
  return true;
}

/** Each property's value: the given one, else its default (step 2). Properties without either are left out. */
export function fillDefaults(spec: FormSpec, values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const filled: Record<string, unknown> = {};
  for (const f of spec.fields) {
    if (Object.prototype.hasOwnProperty.call(values, f.name)) filled[f.name] = values[f.name];
    else if (f.hasDefault) filled[f.name] = f.default;
  }
  return filled;
}

export function checkParams(spec: FormSpec, values: Readonly<Record<string, unknown>>): CheckResult {
  const names = new Set(spec.fields.map((f) => f.name));
  const required = new Set(spec.required);
  const errors: CheckError[] = Object.keys(values)
    .filter((key) => !names.has(key))
    .map((key) => ({ field: key, message: UNKNOWN }));
  const filled = fillDefaults(spec, values);
  const sent: Record<string, unknown> = {};
  const hidden: string[] = [];
  const bad = new Set<string>();
  for (const f of spec.fields) {
    if (!isVisible(f, filled, spec.fields)) {
      hidden.push(f.name);
      continue;
    }
    const value: unknown = Object.prototype.hasOwnProperty.call(filled, f.name) ? filled[f.name] : MISSING;
    if (value === MISSING) {
      if (required.has(f.name)) {
        errors.push({ field: f.name, message: REQUIRED });
        bad.add(f.name);
      }
      continue;
    }
    if (value === null || value === undefined) {
      if (!f.nullable) {
        errors.push({ field: f.name, message: REQUIRED });
        bad.add(f.name);
      }
      continue;
    }
    const message = valueError(f, value);
    if (message !== null) {
      errors.push({ field: f.name, message });
      bad.add(f.name);
      continue;
    }
    sent[f.name] = value;
  }
  for (const rule of spec.rules) {
    const [a, b] = rule.fields;
    if (a === undefined || b === undefined) continue;
    if (!(a in sent) || !(b in sent) || bad.has(a) || bad.has(b)) continue;
    const va = sent[a];
    const vb = sent[b];
    if (!isNumber(va) || !isNumber(vb)) continue;
    const holds = rule.kind === "le" ? va <= vb : va < vb;
    if (!holds) errors.push({ field: b, message: rule.message.replace("{a}", formatNumber(va)), rule: [a, b] });
  }
  for (const f of spec.fields) {
    const of = f.perType?.field;
    if (of === undefined || !(f.name in sent) || !(of in sent)) continue;
    const list = sent[f.name];
    const types = sent[of];
    if (Array.isArray(list) && Array.isArray(types) && list.length !== types.length) {
      errors.push({ field: f.name, message: `One value per data type in use (${formatNumber(types.length)}).` });
    }
  }
  return { sent, errors, hidden };
}
