// The ModuleSpec vocabulary (ADR-0006 with its "Amendment 2026-11-10", docs/design/module-form.md §2) read from the
// served `params_schema`. The API types it as `{[key: string]: unknown}` (it is JSON Schema), so this file is the one
// place that turns it into typed field descriptions; anything the vocabulary does not have is ignored here and refused
// by the checks (`check.ts`), never guessed.
import type { components } from "../api/generated/schema";

export type ModuleSpec = components["schemas"]["ModuleSpec"];
export type ModuleRule = components["schemas"]["ModuleRule"];
export type FieldError = components["schemas"]["FieldError"];

export type JsonPrimitive = string | number | boolean | null;
export type FieldType = "integer" | "number" | "boolean" | "string" | "array" | "other";

export interface VisibleIf {
  field: string;
  in: readonly JsonPrimitive[];
}

export interface FileRef {
  role: string;
  direction: "in" | "out";
}

export interface H5Ref {
  fileField: string;
  pattern: string;
}

/** `x-per-type: {source, field}` (ADR-0006 amendment 2026-11-11): one value per entry of the list field `field`. */
export interface PerType {
  source: string;
  field: string;
}

/** The `items` of an array property: the scalar checks of one item. */
export interface ItemSpec {
  type: FieldType;
  enum: readonly JsonPrimitive[] | null;
  minimum: number | null;
  exclusiveMinimum: number | null;
  maximum: number | null;
  exclusiveMaximum: number | null;
}

export interface FieldSpec {
  name: string;
  /** The library argument name (label text). */
  title: string;
  type: FieldType;
  enum: readonly JsonPrimitive[] | null;
  /** `items.enum` of an array (a checkbox group). */
  itemsEnum: readonly JsonPrimitive[] | null;
  /** The item checks of an array (`null`: not an array). */
  items: ItemSpec | null;
  uniqueItems: boolean;
  minItems: number | null;
  maxItems: number | null;
  hasDefault: boolean;
  default: unknown;
  description: string;
  minimum: number | null;
  exclusiveMinimum: number | null;
  maximum: number | null;
  exclusiveMaximum: number | null;
  maxLength: number | null;
  unit: string | null;
  advanced: boolean;
  visibleIf: VisibleIf | null;
  nullable: boolean;
  group: string | null;
  viaKwargs: boolean;
  app: boolean;
  widget: string | null;
  file: FileRef | null;
  h5: H5Ref | null;
  /** Drawn as a column of the widget of `perType.field`, never on its own. */
  perType: PerType | null;
  /** `x-argument`: the library argument this field fills when it is not the field's own name. */
  argument: string | null;
  source: string | null;
}

export interface Preset {
  id: string;
  title: string;
  /** The library example it was taken from (`examples/gallery/...py:51`). */
  from: string;
  /** N of that example (shown, never applied). */
  n: number | null;
  values: Record<string, unknown>;
}

export interface PreviewSpec {
  /** Parameters the server overrides for a preview (`{N: 1000}`). */
  params: Record<string, unknown>;
  figure: string | null;
}

export interface FormSpec {
  id: string;
  title: string;
  source: string;
  description: string;
  outputRole: string;
  fields: FieldSpec[];
  required: readonly string[];
  rules: readonly ModuleRule[];
  presets: Preset[];
  preview: PreviewSpec | null;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const isPrimitive = (v: unknown): v is JsonPrimitive => v === null || ["string", "number", "boolean"].includes(typeof v);
const primitives = (v: unknown): JsonPrimitive[] | null => (Array.isArray(v) && v.every(isPrimitive) ? v : null);

const TYPES: readonly FieldType[] = ["integer", "number", "boolean", "string", "array"];

function typeOf(raw: Obj): FieldType {
  const t = str(raw.type);
  return t !== null && (TYPES as readonly string[]).includes(t) ? (t as FieldType) : "other";
}

function parseItems(raw: Obj): ItemSpec {
  return {
    type: typeOf(raw),
    enum: primitives(raw.enum),
    minimum: num(raw.minimum),
    exclusiveMinimum: num(raw.exclusiveMinimum),
    maximum: num(raw.maximum),
    exclusiveMaximum: num(raw.exclusiveMaximum),
  };
}

function parseField(name: string, raw: Obj): FieldSpec {
  const type = typeOf(raw);
  const items = isObj(raw.items) ? raw.items : null;
  const perType = isObj(raw["x-per-type"]) ? raw["x-per-type"] : null;
  const perTypeField = perType === null ? null : str(perType.field);
  const visible = isObj(raw["x-visible-if"]) ? raw["x-visible-if"] : null;
  const visibleIn = visible === null ? null : primitives(visible.in);
  const visibleField = visible === null ? null : str(visible.field);
  const file = isObj(raw["x-file"]) ? raw["x-file"] : null;
  const fileRole = file === null ? null : str(file.role);
  const fileDirection = file === null ? null : file.direction;
  const h5 = isObj(raw["x-h5"]) ? raw["x-h5"] : null;
  const h5Field = h5 === null ? null : str(h5.file_field);
  const h5Pattern = h5 === null ? null : str(h5.pattern);
  return {
    name,
    title: str(raw.title) ?? name,
    type,
    enum: primitives(raw.enum),
    itemsEnum: items === null ? null : primitives(items.enum),
    items: type === "array" ? parseItems(items ?? {}) : null,
    uniqueItems: raw.uniqueItems === true,
    minItems: num(raw.minItems),
    maxItems: num(raw.maxItems),
    hasDefault: "default" in raw,
    default: raw.default,
    description: str(raw.description) ?? "",
    minimum: num(raw.minimum),
    exclusiveMinimum: num(raw.exclusiveMinimum),
    maximum: num(raw.maximum),
    exclusiveMaximum: num(raw.exclusiveMaximum),
    maxLength: num(raw.maxLength),
    unit: str(raw["x-unit"]),
    advanced: raw["x-advanced"] === true,
    visibleIf: visibleField !== null && visibleIn !== null ? { field: visibleField, in: visibleIn } : null,
    nullable: raw["x-nullable"] === true,
    group: str(raw["x-group"]),
    viaKwargs: raw["x-via-kwargs"] === true,
    app: raw["x-app"] === true,
    widget: str(raw["x-widget"]),
    file:
      fileRole !== null && (fileDirection === "in" || fileDirection === "out")
        ? { role: fileRole, direction: fileDirection }
        : null,
    h5: h5Field !== null && h5Pattern !== null ? { fileField: h5Field, pattern: h5Pattern } : null,
    perType: perType !== null && perTypeField !== null ? { source: str(perType.source) ?? "", field: perTypeField } : null,
    argument: str(raw["x-argument"]),
    source: str(raw["x-source"]),
  };
}

function parsePresets(raw: unknown): Preset[] {
  if (!Array.isArray(raw)) return [];
  const out: Preset[] = [];
  for (const p of raw) {
    if (!isObj(p)) continue;
    const id = str(p.id);
    const title = str(p.title);
    if (id === null || title === null || !isObj(p.values)) continue;
    out.push({ id, title, from: str(p.from) ?? "", n: num(p.n), values: p.values });
  }
  return out;
}

function parsePreview(raw: unknown): PreviewSpec | null {
  if (!isObj(raw) || Object.keys(raw).length === 0) return null;
  return { params: isObj(raw.params) ? raw.params : {}, figure: str(raw.figure) };
}

/** The typed form description of a served spec. */
export function parseSpec(spec: ModuleSpec): FormSpec {
  const schema = spec.params_schema;
  const props = isObj(schema.properties) ? schema.properties : {};
  const fields = Object.entries(props)
    .filter((entry): entry is [string, Obj] => isObj(entry[1]))
    .map(([name, raw]) => parseField(name, raw));
  const required = Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : [];
  return {
    id: spec.id,
    title: spec.title,
    source: spec.source,
    description: spec.description,
    outputRole: spec.output_role,
    fields,
    required,
    rules: spec.rules,
    presets: parsePresets(schema["x-presets"]),
    preview: parsePreview(schema["x-preview"]),
  };
}

/** A field that names the new file (`x-widget: file`, `x-file.direction: out`): sent as the request's `output`. */
export const isOutputField = (f: FieldSpec): boolean => f.widget === "file" && f.file?.direction === "out";

/** Number fields hold their text while edited. */
export const isNumeric = (f: FieldSpec): boolean => (f.type === "integer" || f.type === "number") && f.enum === null;

/**
 * A nullable field shows a "Library default" checkbox (module-form §2), except an enum (its first option instead), an
 * `x-app` field (null means the app's own default, said by its hint), the output name (empty means the default name)
 * and a field drawn by a custom widget (its own `x-widget`, or an `x-per-type` column of one): the widget says what
 * null means (all soundings, every usable data type, Auto for every type).
 */
export const hasDefaultCheckbox = (f: FieldSpec): boolean =>
  f.nullable && f.enum === null && !f.app && !isOutputField(f) && f.widget === null && f.perType === null;
