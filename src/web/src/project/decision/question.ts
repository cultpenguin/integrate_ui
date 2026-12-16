// The question of the decision view: the form model, its validation (mirroring the backend limits), the
// plain-language sentence, and the request bodies. Types come from the generated schema only.
import type { components } from "../../api/generated/schema";
import type { ExploreSummary } from "../../viz";
import { safeText } from "../format";

export type QueryConstraint = components["schemas"]["QueryConstraint"];
export type QuerySpec = components["schemas"]["QuerySpec"];
export type QueryMetric = components["schemas"]["QueryMetric"];
export type SummaryModel = ExploreSummary["models"][number];

export const MAX_CONSTRAINTS = 3;
export const MAX_CLASSES = 64;

export type ThicknessMode = QueryConstraint["thickness_mode"];
export type Comparison = QueryConstraint["thickness_comparison"];

const COMPARISONS: readonly Comparison[] = [">", ">=", "<", "<="];
export const THICKNESS_MODES: readonly ThicknessMode[] = ["cumulative", "from_surface", "first_occurrence"];

/** The value of a select as a typed choice. */
export const asComparison = (text: string): Comparison => COMPARISONS.find((c) => c === text) ?? ">";
export const asThicknessMode = (text: string): ThicknessMode => THICKNESS_MODES.find((m) => m === text) ?? "cumulative";

/** One constraint as the user edits it: numbers are kept as text until they are validated. */
export interface ConstraintForm {
  model: number;
  classIds: number[];
  valueComparison: Comparison;
  valueThreshold: string;
  thicknessMode: ThicknessMode;
  thicknessComparison: Comparison;
  thicknessThreshold: string;
  depthMin: string;
  depthMax: string;
  negate: boolean;
}

export interface QuestionForm {
  constraints: ConstraintForm[];
}

export function blankConstraint(model: SummaryModel | undefined): ConstraintForm {
  return {
    model: model?.index ?? 1,
    classIds: model !== undefined && model.is_discrete && model.class_ids[0] !== undefined ? [model.class_ids[0]] : [],
    valueComparison: "<",
    valueThreshold: "",
    thicknessMode: "cumulative",
    thicknessComparison: ">",
    thicknessThreshold: "5",
    depthMin: "0",
    depthMax: "",
    negate: false,
  };
}

export function initialForm(models: readonly SummaryModel[]): QuestionForm {
  return { constraints: [blankConstraint(models[0])] };
}

/** A continuous model that looks like resistivity (by name), else the first continuous model. */
function resistivityModel(models: readonly SummaryModel[]): SummaryModel | undefined {
  const continuous = models.filter((m) => !m.is_discrete);
  return continuous.find((m) => /resist|rho/i.test(m.name ?? "")) ?? continuous[0];
}

/** Class names that mean coarse, producible raw material (sand/gravel). */
const COARSE = /coarse|gravel|grus|stone|sten|groft/i;

/**
 * Step 1 default (owner's example): P(cumulative thickness of resistivity > 200 is more than 10 m). Without a
 * continuous model: the first model's first class.
 */
export function defaultAreaQuestion(models: readonly SummaryModel[]): QuestionForm {
  const rho = resistivityModel(models);
  if (rho === undefined) return initialForm(models);
  return {
    constraints: [{ ...blankConstraint(rho), valueComparison: ">", valueThreshold: "200", thicknessThreshold: "10", depthMin: "0" }],
  };
}

/**
 * Step 2 default, the producible raw material: the coarse classes of a discrete model (by class name), else
 * resistivity above 300 ohm-m. The cumulative thickness from the surface down, summed over the area.
 */
export function defaultMetricForm(models: readonly SummaryModel[]): QuestionForm {
  for (const m of models) {
    if (!m.is_discrete) continue;
    const coarse = m.class_ids.filter((_, i) => COARSE.test(m.class_names[i] ?? ""));
    if (coarse.length > 0) return { constraints: [{ ...blankConstraint(m), classIds: coarse, thicknessThreshold: "0" }] };
  }
  const rho = resistivityModel(models);
  if (rho !== undefined) {
    return { constraints: [{ ...blankConstraint(rho), valueComparison: ">", valueThreshold: "300", thicknessThreshold: "0" }] };
  }
  return { constraints: [{ ...blankConstraint(models[0]), thicknessThreshold: "0" }] };
}

export const modelOf = (models: readonly SummaryModel[], index: number): SummaryModel | undefined =>
  models.find((m) => m.index === index);

export function modelLabel(model: SummaryModel | undefined, index: number): string {
  if (model === undefined) return `M${index}`;
  return model.name === null || model.name === "" ? `M${model.index}` : `M${model.index} ${safeText(model.name, 60)}`;
}

export function className(model: SummaryModel | undefined, id: number): string {
  const i = model?.class_ids.indexOf(id) ?? -1;
  const name = i >= 0 ? model?.class_names[i] : undefined;
  return name === undefined || name === "" ? `class ${id}` : safeText(name, 60);
}

// ---- parsing ----------------------------------------------------------------------------------------

function parseNumber(text: string): number | null {
  const t = text.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
}

export type FieldErrors = Partial<Record<"classes" | "valueThreshold" | "thicknessThreshold" | "depthMin" | "depthMax", string>>;

/** Messages mirror the backend limits (thickness 0..1e5 m, depths 0..1e5 m with min <= max, value +-1e12). */
export function validateConstraint(c: ConstraintForm, model: SummaryModel | undefined): FieldErrors {
  const errors: FieldErrors = {};
  if (model === undefined) {
    errors.classes = "Choose a model of this file";
    return errors;
  }
  if (model.is_discrete) {
    if (c.classIds.length < 1) errors.classes = "Choose at least one class";
    else if (c.classIds.length > MAX_CLASSES) errors.classes = `Choose at most ${MAX_CLASSES} classes`;
  } else {
    const v = parseNumber(c.valueThreshold);
    if (v === null) errors.valueThreshold = "Enter a value";
    else if (Number.isNaN(v)) errors.valueThreshold = "The value must be a number";
    else if (Math.abs(v) > 1e12) errors.valueThreshold = "The value must be between -1e12 and 1e12";
  }
  const t = parseNumber(c.thicknessThreshold);
  if (t === null) errors.thicknessThreshold = "Enter a thickness in metres";
  else if (Number.isNaN(t)) errors.thicknessThreshold = "The thickness must be a number";
  else if (t < 0 || t > 1e5) errors.thicknessThreshold = "The thickness must be between 0 and 100000 m";
  const lo = parseNumber(c.depthMin);
  const hi = parseNumber(c.depthMax);
  if (lo !== null && (Number.isNaN(lo) || lo < 0 || lo > 1e5)) errors.depthMin = "The top depth must be between 0 and 100000 m";
  if (hi !== null && (Number.isNaN(hi) || hi < 0 || hi > 1e5)) errors.depthMax = "The bottom depth must be between 0 and 100000 m";
  if (errors.depthMin === undefined && errors.depthMax === undefined && lo !== null && hi !== null && lo > hi) {
    errors.depthMax = "The bottom depth must not be above the top depth";
  }
  return errors;
}

export function validateForm(form: QuestionForm, models: readonly SummaryModel[]): FieldErrors[] {
  return form.constraints.map((c) => validateConstraint(c, modelOf(models, c.model)));
}

export const isValid = (errors: readonly FieldErrors[]): boolean => errors.every((e) => Object.keys(e).length === 0);

// ---- request bodies ---------------------------------------------------------------------------------

function depthFields(c: ConstraintForm): { depth_min?: number; depth_max?: number } {
  const lo = parseNumber(c.depthMin);
  const hi = parseNumber(c.depthMax);
  return { ...(lo === null ? {} : { depth_min: lo }), ...(hi === null ? {} : { depth_max: hi }) };
}

/** A valid constraint form as the typed request constraint. Call only after `validateConstraint` found no error. */
export function toConstraint(c: ConstraintForm, model: SummaryModel | undefined): QueryConstraint {
  const discrete = model?.is_discrete === true;
  return {
    im: c.model,
    ...(discrete
      ? { classes: [...c.classIds].sort((a, b) => a - b) }
      : { value_comparison: c.valueComparison, value_threshold: parseNumber(c.valueThreshold) ?? 0 }),
    thickness_mode: c.thicknessMode,
    thickness_comparison: c.thicknessComparison,
    thickness_threshold: parseNumber(c.thicknessThreshold) ?? 0,
    ...depthFields(c),
    negate: c.negate,
  };
}

export function toQuery(form: QuestionForm, models: readonly SummaryModel[]): QuerySpec {
  return { constraints: form.constraints.map((c) => toConstraint(c, modelOf(models, c.model))) };
}

/** The percentile metric of the volume job: the FIRST constraint without its comparison fields (R78). */
export function toMetric(form: QuestionForm, models: readonly SummaryModel[]): QueryMetric | null {
  const c = form.constraints[0];
  if (c === undefined) return null;
  const model = modelOf(models, c.model);
  const discrete = model?.is_discrete === true;
  return {
    im: c.model,
    ...(discrete
      ? { classes: [...c.classIds].sort((a, b) => a - b) }
      : { value_comparison: c.valueComparison, value_threshold: parseNumber(c.valueThreshold) ?? 0 }),
    thickness_mode: c.thicknessMode,
    ...depthFields(c),
  };
}

// ---- sentences --------------------------------------------------------------------------------------

const num = (text: string): string => String(Number(text.trim()));

function what(c: ConstraintForm, model: SummaryModel | undefined): string {
  if (model?.is_discrete === true) return c.classIds.map((id) => className(model, id)).join(" or ");
  return `${modelLabel(model, c.model)} ${c.valueComparison} ${num(c.valueThreshold === "" ? "0" : c.valueThreshold)}`;
}

function depthText(c: ConstraintForm): string {
  const lo = parseNumber(c.depthMin);
  const hi = parseNumber(c.depthMax);
  if (lo !== null && hi !== null) return ` between ${num(c.depthMin)} and ${num(c.depthMax)} m`;
  if (hi !== null) return ` down to ${num(c.depthMax)} m`;
  if (lo !== null) return ` from ${num(c.depthMin)} m`;
  return "";
}

const MODE_TEXT: Record<ThicknessMode, string> = {
  cumulative: "cumulative thickness",
  from_surface: "top-layer thickness",
  first_occurrence: "first-occurrence thickness",
};
const modeText = (m: ThicknessMode): string => MODE_TEXT[m];

/** `Till cumulative thickness > 5 m between 0 and 40 m`, one per constraint, joined by AND. */
export function constraintSentence(c: ConstraintForm, model: SummaryModel | undefined): string {
  const t = parseNumber(c.thicknessThreshold);
  const thickness = t === null || Number.isNaN(t) ? "?" : String(t);
  const core = `${what(c, model)} ${modeText(c.thicknessMode)} ${c.thicknessComparison} ${thickness} m${depthText(c)}`;
  return c.negate ? `not (${core})` : core;
}

export function questionSentence(form: QuestionForm, models: readonly SummaryModel[]): string {
  const parts = form.constraints.map((c) => constraintSentence(c, modelOf(models, c.model)));
  return `P(${parts.join(" AND ")})`;
}

/** What the volume is the volume of: the first constraint's material, without its comparison. */
export function metricSentence(form: QuestionForm, models: readonly SummaryModel[]): string {
  const c = form.constraints[0];
  if (c === undefined) return "";
  const model = modelOf(models, c.model);
  const material = model?.is_discrete === true ? what(c, model) : `${modelLabel(model, c.model)} ${c.valueComparison} ${num(c.valueThreshold === "" ? "0" : c.valueThreshold)}`;
  return `${material} (${modeText(c.thicknessMode)})${depthText(c)}`;
}

/** `cumulative thickness of Coarse sand/Gravel/Stone from 0 m` (step 2, the volume question). */
export function volumeSentence(form: QuestionForm, models: readonly SummaryModel[]): string {
  const c = form.constraints[0];
  if (c === undefined) return "";
  const model = modelOf(models, c.model);
  return `${modeText(c.thicknessMode)} of ${what(c, model)}${depthText(c)}`;
}

// ---- units ------------------------------------------------------------------------------------------

function sig(v: number): string {
  return String(Number(v.toPrecision(3)));
}

/** `850 m³`, `12.4 thousand m³`, `3.2 million m³`. */
export function formatVolume(m3: number): string {
  if (!Number.isFinite(m3)) return "-";
  const a = Math.abs(m3);
  if (a < 1e3) return `${sig(m3)} m³`;
  if (a < 1e6) return `${sig(m3 / 1e3)} thousand m³`;
  if (a < 1e9) return `${sig(m3 / 1e6)} million m³`;
  return `${sig(m3 / 1e9)} billion m³`;
}

/** `850 m²`, `3.2 ha`, `1.4 km²`. */
export function formatArea(m2: number): string {
  if (!Number.isFinite(m2)) return "-";
  if (m2 < 1e4) return `${sig(m2)} m²`;
  if (m2 < 1e6) return `${sig(m2 / 1e4)} ha`;
  return `${sig(m2 / 1e6)} km²`;
}

export type AreaUnit = "ha" | "km2";
export const areaToM2 = (value: number, unit: AreaUnit): number => value * (unit === "ha" ? 1e4 : 1e6);

export function formatSeconds(s: number): string {
  if (s < 1) return "under a second";
  if (s < 90) return `${Math.round(s)} s`;
  return `${Math.round(s / 60)} min`;
}

// ---- answers (the AI model's, an edited JSON's) as form fields ---------------------------------------

export type TextQueryResult = components["schemas"]["TextQueryResult"];

/**
 * A constraint or metric the LLM wrote, as the fields of the form; a text when the form cannot show it (a model
 * of the PRIOR without posterior statistics in this file, classes the model does not have, a depth taken from
 * another model). Nothing is guessed: the user checks the filled form before running it.
 */
export function formOfConstraint(c: QueryConstraint | QueryMetric, models: readonly SummaryModel[]): ConstraintForm | string {
  const model = modelOf(models, c.im);
  if (model === undefined) return `The answer uses model M${c.im}, which has no posterior statistics in this file.`;
  if ((c.depth_min_im ?? null) !== null || (c.depth_max_im ?? null) !== null) {
    return "The answer takes a depth from another model (for example the water level): the form cannot show that yet.";
  }
  let classIds: number[] = [];
  if (model.is_discrete) {
    const classes = c.classes ?? [];
    if (classes.length === 0) return `The answer compares values of ${modelLabel(model, model.index)}, which has classes: ask for classes instead.`;
    if (classes.some((id) => !model.class_ids.includes(id))) return `The answer uses classes that ${modelLabel(model, model.index)} does not have.`;
    classIds = [...classes];
  } else if ((c.value_comparison ?? null) === null || (c.value_threshold ?? null) === null) {
    return `The answer selects classes of ${modelLabel(model, model.index)}, which has values: ask for a value above or below a number instead.`;
  }
  const comparison = "thickness_comparison" in c ? c.thickness_comparison : undefined;
  const threshold = "thickness_threshold" in c ? c.thickness_threshold : undefined;
  return {
    model: model.index,
    classIds,
    valueComparison: c.value_comparison ?? "<",
    valueThreshold: c.value_threshold === null || c.value_threshold === undefined ? "" : String(c.value_threshold),
    thicknessMode: c.thickness_mode ?? "cumulative",
    thicknessComparison: comparison ?? ">",
    thicknessThreshold: String(threshold ?? 0),
    depthMin: c.depth_min === null || c.depth_min === undefined ? "" : String(c.depth_min),
    depthMax: c.depth_max === null || c.depth_max === undefined ? "" : String(c.depth_max),
    negate: "negate" in c ? c.negate === true : false,
  };
}

/** A probability question (the answer's) as the hand-built form (or why the form cannot show it). */
export function formOfQuery(query: QuerySpec, models: readonly SummaryModel[]): QuestionForm | string {
  if (query.constraints.length > MAX_CONSTRAINTS) return `The question has more than ${MAX_CONSTRAINTS} conditions: the form holds at most ${MAX_CONSTRAINTS}.`;
  const constraints: ConstraintForm[] = [];
  for (const c of query.constraints) {
    const form = formOfConstraint(c, models);
    if (typeof form === "string") return form;
    constraints.push(form);
  }
  return constraints.length === 0 ? "The question has no condition." : { constraints };
}

/** What a volume sums (a metric) as the volume form (or why the form cannot show it). */
export function formOfMetric(metric: QueryMetric, models: readonly SummaryModel[]): QuestionForm | string {
  const form = formOfConstraint(metric, models);
  return typeof form === "string" ? form : { constraints: [{ ...form, thicknessThreshold: "0", thicknessComparison: ">", negate: false }] };
}
