// The pure side of the 3D tab (docs/design/view-3d.md): the build form, its validation and request body,
// stale detection, the estimate texts, the threshold slider mapping and the text of the view state. No
// science here: the values, the colour scale and the cells come from the library through the job.
import type { components } from "../api/generated/schema";
import {
  notInvertedJobSentence,
  type ExploreSummary,
  type Voronoi3dMeta,
  type Voronoi3dUncertaintyOpacity,
  type Voronoi3dUncertaintyStat,
  type Voronoi3dViewState,
} from "../viz";
import { formatSeconds } from "./decision/question";
import { notInvertedEstimateSentence } from "./notInverted";
import { AUTO_SECONDS, type JobEstimate } from "./decision/useJobSlot";
import { defaultClass } from "./useExplore";

export type Voronoi3dRequest = components["schemas"]["Voronoi3dJobRequest"];
export type Voronoi3dParams = components["schemas"]["Voronoi3dParams"];
export type Voronoi3dEstimate = components["schemas"]["Voronoi3dEstimate"];
export type SummaryModel = ExploreSummary["models"][number];

/** The default of `r_max` [m] in the 3D view (the library default is 150). */
export const R_MAX_DEFAULT = 20;

/** The labels of Explore (`STAT_LABEL` of ExplorePanel): the statistic list reads the same in both tabs. */
export const STAT_LABEL_3D: Record<string, string> = { Mode: "Mode (most probable class)", P: "Probability of class" };

export const CHOOSE_CLASS = "Choose a class.";
export const CLASS_ASSUMED_NOTE = "Class names and colours are assumed: the PRIOR file was not found.";

// ---- build form ----------------------------------------------------------------------------------

export interface BuildForm {
  model: number;
  stat: string;
  /** The class of the probability (`stat` `P`, design §0.1, §1): a value of the model's `class_ids`; null for every other statistic. */
  classId: number | null;
  /** Text of the inputs, validated on every change. */
  stride: string;
  izStep: string;
  zMax: string;
  rMax: string;
  /** The user typed a stride: the suggested one no longer replaces it. */
  strideEdited: boolean;
}

export interface BuildErrors {
  classId?: string;
  stride?: string;
  izStep?: string;
  zMax?: string;
  rMax?: string;
}

/** A discrete model that stores `P` and knows its classes: the probability of one class can be shown (design §0.1). */
export const hasClassProbability = (model: SummaryModel): boolean => model.is_discrete && model.stats.includes("P") && model.class_ids.length > 0;

/** The statistics a 3D model can show: every `/M{i}/{key}` column array, and `P` (one class at a time) of a discrete model that stores it. */
export function statsFor3d(model: SummaryModel): string[] {
  return model.stats.filter((s) => s !== "P" || hasClassProbability(model));
}

export function modelsFor3d(summary: ExploreSummary | null): SummaryModel[] {
  return (summary?.models ?? []).filter((m) => statsFor3d(m).length > 0);
}

/** `Median` if present, else `Mode` (the library default), else the first statistic; `P` only when it is the only one. */
export function defaultStat3d(model: SummaryModel): string {
  const stats = statsFor3d(model);
  if (stats.includes("Median")) return "Median";
  if (stats.includes("Mode")) return "Mode";
  return stats.find((s) => s !== "P") ?? stats[0] ?? "Median";
}

/** The class a form has with `stat`: for `P` the current one when the model has it, else the first class (Explore's rule); else null. */
export function classFor(model: SummaryModel, stat: string, current: number | null): number | null {
  if (stat !== "P") return null;
  return current !== null && model.class_ids.includes(current) ? current : defaultClass(model, stat);
}

/** The form after a change of statistic: `P` brings the class, any other statistic drops it. */
export function withStat(form: BuildForm, model: SummaryModel, stat: string): BuildForm {
  return { ...form, stat, classId: classFor(model, stat, form.classId) };
}

export function initialBuildForm(models: readonly SummaryModel[]): BuildForm | null {
  const first = models[0];
  if (first === undefined) return null;
  const stat = defaultStat3d(first);
  return { model: first.index, stat, classId: classFor(first, stat, null), stride: "1", izStep: "1", zMax: "", rMax: String(R_MAX_DEFAULT), strideEdited: false };
}

/** A new model keeps the statistic when it has it, else takes its default; for `P` it keeps the class when it has it, else the first. */
export function withModel(form: BuildForm, model: SummaryModel): BuildForm {
  const stat = statsFor3d(model).includes(form.stat) ? form.stat : defaultStat3d(model);
  return { ...form, model: model.index, stat, classId: classFor(model, stat, form.classId) };
}

const INTEGER = /^\s*\d+\s*$/;

function parseInteger(text: string): number | null {
  return INTEGER.test(text) ? Number(text) : null;
}

function parseDecimal(text: string): number | null {
  const t = text.trim();
  if (t === "") return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** Depth of the top of the first layer (the lower bound for `z_max`), 0 when the PRIOR depth grid is not known. */
export function firstDepth(model: SummaryModel | undefined): number {
  const z = model?.depth.z?.[0];
  return z !== undefined && Number.isFinite(z) ? z : 0;
}

/** The deepest depth of the PRIOR grid (for the placeholder), or null. */
export function fullDepth(model: SummaryModel | undefined): number | null {
  const z = model?.depth.z;
  const last = z?.[z.length - 1];
  return last !== undefined && Number.isFinite(last) ? last : null;
}

export function validateBuild(form: BuildForm, model: SummaryModel | undefined, nTotal: number): BuildErrors {
  const errors: BuildErrors = {};
  if (form.stat === "P" && (form.classId === null || !(model?.class_ids.includes(form.classId) ?? false))) errors.classId = CHOOSE_CLASS;
  const total = Math.max(1, nTotal);
  const stride = parseInteger(form.stride);
  if (stride === null || stride < 1 || stride > total) errors.stride = `Every n-th sounding must be a whole number from 1 to ${total}`;
  const layers = Math.max(1, model?.n_layers ?? 1);
  const izStep = parseInteger(form.izStep);
  if (izStep === null || izStep < 1 || izStep > layers) errors.izStep = `Every n-th layer must be a whole number from 1 to ${layers}`;
  if (form.zMax.trim() !== "") {
    const zMax = parseDecimal(form.zMax);
    const top = firstDepth(model);
    if (zMax === null || zMax <= top || zMax < 0) errors.zMax = `Max depth must be empty (full depth) or a number above ${top} m`;
  }
  const rMax = parseDecimal(form.rMax);
  if (rMax === null || rMax <= 0) errors.rMax = "r_max must be a number above 0";
  return errors;
}

export const isValidBuild = (errors: BuildErrors): boolean => Object.keys(errors).length === 0;

/** The parameters of the form (no file), or null when the form is not valid. */
export function toParams(form: BuildForm, errors: BuildErrors): Voronoi3dParams | null {
  if (!isValidBuild(errors)) return null;
  const zMax = form.zMax.trim() === "" ? null : Number(form.zMax);
  return {
    model: form.model,
    stat: form.stat,
    // `class_id` exactly with `P` (the server refuses either one alone)
    ...(form.stat === "P" && form.classId !== null ? { class_id: form.classId } : {}),
    stride: Number(form.stride),
    iz_step: Number(form.izStep),
    z_max: zMax,
    r_max: Number(form.rMax),
  };
}

/** What a build asks for the per-cell uncertainty (design §0): `auto` (resolved by the server) or a named statistic. */
export type UncertaintyRequest = NonNullable<Voronoi3dRequest["uncertainty_stat"]>;

/**
 * The request body of a build. `uncertaintyStat` defaults to the one of `params` (a finished job's parameters), else
 * `auto`: the server resolves it (discrete: Entropy; log scale: LogStd; else Std; else none, design §0).
 */
export function toRequest(params: Voronoi3dParams, path: string, uncertaintyStat?: UncertaintyRequest): Voronoi3dRequest {
  return {
    kind: "voronoi3d",
    path,
    model: params.model,
    stat: params.stat,
    ...(params.stat === "P" && params.class_id !== null && params.class_id !== undefined ? { class_id: params.class_id } : {}),
    stride: params.stride,
    iz_step: params.iz_step,
    z_max: params.z_max ?? null,
    r_max: params.r_max,
    uncertainty_stat: uncertaintyStat ?? params.uncertainty_stat ?? "auto",
  };
}

/**
 * The `uncertainty_stat` of a Build-button build (design §0): `auto`, except while the form's model is the shown
 * model's: then the shown model's statistic (the rail's `Uncertainty statistic`, which always shows the built one).
 * It is not a form field and never makes the model stale (§5).
 */
export function buildUncertaintyStat(formModel: number, shown: { params: Voronoi3dParams; meta: Voronoi3dMeta } | null): UncertaintyRequest {
  if (shown === null || shown.params.model !== formModel) return "auto";
  return shown.meta.uncertainty_stat ?? "auto";
}

/** The build fields of two parameter sets agree (the model is stale otherwise; the class is one, §5). `uncertainty_stat` is not one (§5). */
export function sameParams(a: Voronoi3dParams, b: Voronoi3dParams): boolean {
  return (
    a.model === b.model &&
    a.stat === b.stat &&
    (a.class_id ?? null) === (b.class_id ?? null) &&
    a.stride === b.stride &&
    a.iz_step === b.iz_step &&
    (a.z_max ?? null) === (b.z_max ?? null) &&
    a.r_max === b.r_max
  );
}

/** Stale: a model was built and the (possibly invalid) form no longer asks for the same one. */
export function isStale(built: Voronoi3dParams | null, current: Voronoi3dParams | null): boolean {
  if (built === null) return false;
  return current === null || !sameParams(built, current);
}

// ---- texts ---------------------------------------------------------------------------------------

const count = (n: number): string => Math.round(n).toLocaleString("en-US");

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** Megabytes as in the build estimate: `bytes / 1e6`, at most 3 significant digits. */
export function megabytes(bytes: number): string {
  const mb = bytes / 1e6;
  if (mb < 0.1) return "0.1";
  return mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
}

export function estimateText(e: JobEstimate): string | null {
  const v = e.voronoi3d;
  if (v === null || v === undefined) return null;
  const skipped = notInvertedEstimateSentence(e.n_not_inverted);
  return (
    `${count(v.n_columns)} columns × ${count(v.n_layers)} layers (${count(v.layer_cells)} prisms at most), about ${megabytes(v.transfer_bytes)} MB, about ${formatSeconds(e.seconds_max)}.` +
    (skipped === null ? "" : ` ${skipped}`)
  );
}

/** Under the caption of a built model: the chosen soundings the run did not invert (design inversion-rejection §8). */
export function notInverted3dText(meta: Voronoi3dMeta): string | null {
  const k = meta.n_not_inverted;
  return typeof k === "number" && k > 0 ? notInvertedJobSentence(k) : null;
}

// ---- probability of a class (design §0.1) ---------------------------------------------------------

/** The class of a built probability: `meta` first (the server's), else the build's own parameters; null for every other statistic. */
export function probabilityClass(
  meta: Voronoi3dMeta,
  params: Voronoi3dParams,
  model: SummaryModel | undefined,
): { id: number; name: string } | null {
  const id = meta.class_id ?? (params.stat === "P" ? (params.class_id ?? undefined) : undefined);
  if (id === undefined || id === null) return null;
  const i = model?.class_ids.indexOf(id) ?? -1;
  const name = meta.class_name ?? (i >= 0 ? model?.class_names[i] : undefined) ?? "";
  return { id, name };
}

/** The colour bar label: `Probability of class 2 sand`, `Probability of class 2` without a name. */
export const probabilityLabel = (id: number, name: string): string => `Probability of class ${id}${name === "" ? "" : ` ${name}`}`;

/** The caption's visible `hint` (§2): the dataset in the mono font between `before` and `after`. */
export function probabilityNoteParts(id: number, name: string, im: number): { before: string; dataset: string; after: string } {
  return {
    before: `${probabilityLabel(id, name)}: the cells come from post_to_voronoi_columns; the probabilities are read from `,
    dataset: `/M${im}/P`,
    after: " by this app, because the library has no class option yet. The picture is not a library figure.",
  };
}

export const slowHint = (suggested: number): string =>
  `Fewer than every ${ordinal(suggested)} sounding: building and drawing can be slow.`;

export const overCapHint = (suggested: number): string =>
  `Too large to draw in the browser: use every ${ordinal(suggested)} sounding or more, or every n-th layer.`;

export const tooLargeText = (suggested: number): string => `Too large to draw in the browser: use every ${ordinal(suggested)} sounding or more.`;

export const confirmText = (e: JobEstimate): string => {
  const v = e.voronoi3d;
  const size = v === null || v === undefined ? "" : `${count(v.n_columns)} columns × ${count(v.n_layers)} layers: `;
  return `${size}building the 3D model can take ${formatSeconds(e.seconds_min)} to ${formatSeconds(e.seconds_max)}.`;
};

/** The duplicate locations line (design §2); null when there are none. */
export function duplicatesText(n: number): string | null {
  if (!(n > 0)) return null;
  if (n === 1) return "1 sounding shares a location with another sounding and is not shown (only the first one at that location has a column).";
  return `${count(n)} soundings share a location with another sounding and are not shown (only the first one at each location has a column).`;
}

// ---- the .vtu export (design §6) ------------------------------------------------------------------

/** Above this estimated file size the export asks first, as it does above `AUTO_SECONDS` (orchestrator decision). */
export const VTU_CONFIRM_BYTES = 1e9;

export const vtuNeedsConfirm = (e: JobEstimate): boolean => e.seconds_max > AUTO_SECONDS || (e.vtu?.file_bytes ?? 0) > VTU_CONFIRM_BYTES;

export function vtuIdleText(e: JobEstimate): string | null {
  const v = e.vtu;
  if (v === null || v === undefined) return null;
  return `${count(v.n_wedges)} wedges, about ${megabytes(v.file_bytes)} MB, about ${formatSeconds(e.seconds_max)} to write. Opens in ParaView or pyvista.`;
}

export function vtuConfirmText(e: JobEstimate): string {
  const size = e.vtu === null || e.vtu === undefined ? "" : ` and makes a file of about ${megabytes(e.vtu.file_bytes)} MB`;
  return `Writing the .vtu file takes ${formatSeconds(e.seconds_min)} to ${formatSeconds(e.seconds_max)}${size}.`;
}

/** The name the server gives the file (`Content-Disposition`, which browsers prefer over `download`). */
export function vtuFileName(path: string, stat: string): string {
  const base = path.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base; // as PurePosixPath.stem: a leading dot is not a suffix
  const safe = stem.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, "") || "posterior";
  return `${safe}_${stat}_voronoi3d.vtu`;
}

export const STALE_TEXT = "The settings changed since this model was built: press Build again to apply them.";
export const EMPTY_TEXT = "Choose the settings and press Build 3D model.";
export const WEBGL_TEXT =
  "3D needs WebGL, which this browser does not provide (or it is switched off). You can still build the model and download it as .vtu.";
export const CONTEXT_LOST_TEXT = "The 3D view lost its graphics context.";
export const DRAW_FAILED_TEXT = "The 3D view could not be drawn.";

// ---- numbers -------------------------------------------------------------------------------------

/** 3 significant digits, as the colour bar ticks. */
export function fmt3(v: number): string {
  if (!Number.isFinite(v)) return "-";
  return String(Number(v.toPrecision(3)));
}

/** Metres with a space between groups of three digits: `543 210`. */
export function groupDigits(v: number, decimals = 0): string {
  if (!Number.isFinite(v)) return "-";
  const fixed = Math.abs(v).toFixed(decimals);
  const [whole = "0", frac] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const sign = v < 0 && Number(fixed) !== 0 ? "-" : "";
  return `${sign}${grouped}${frac === undefined ? "" : `.${frac}`}`;
}

export type Axis = "x" | "y" | "z";

export const AXIS_NAME: Record<Axis, string> = { x: "easting", y: "northing", z: "elevation" };

/** `x = 543 210 m`, `z = -42.5 m`. */
export function slicePositionText(axis: Axis, v: number): string {
  return `${axis} = ${groupDigits(v, axis === "z" ? 1 : 0)} m`;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// ---- threshold ----------------------------------------------------------------------------------

/** A threshold kept inside `extent` with lo <= hi. */
export function clampThreshold(t: readonly [number, number], extent: readonly [number, number]): [number, number] {
  const lo = clamp(t[0], extent[0], extent[1]);
  const hi = clamp(t[1], extent[0], extent[1]);
  return lo <= hi ? [lo, hi] : [hi, lo];
}

// ---- view state ----------------------------------------------------------------------------------

/** The text of "Copy view state": the JSON of design §7, 2-space indented. */
export function viewStateJson(state: Voronoi3dViewState): string {
  return JSON.stringify(state, null, 2);
}

// ---- text summary (screen readers) ---------------------------------------------------------------

export interface SummaryInput {
  label: string;
  meta: Voronoi3dMeta;
  view: Voronoi3dViewState;
  describe: (v: number) => string;
  focus: { sounding: number; value: number | null } | null;
  /** Selected soundings left out for a shared location (the §2 sentence follows when > 0). */
  nDuplicate?: number;
  /** Transparency from uncertainty while it is on (§3.1, §4), with `n_unc_missing`; null or absent while off. */
  uncertainty?: { uo: Voronoi3dUncertaintyOpacity; nMissing: number } | null;
}

export function summaryText({ label, meta, view, describe, focus, nDuplicate = 0, uncertainty = null }: SummaryInput): string {
  const [c0 = 0, c1 = 0] = meta.clim;
  const slices = (["x", "y", "z"] as const).filter((a) => view.slices[a].on).map((a) => slicePositionText(a, view.slices[a].pos));
  const outside = view.opacity_out === 0 ? "hidden" : `opacity ${view.opacity_out}`;
  const focusText =
    focus === null
      ? "no sounding is focused"
      : `sounding #${focus.sounding}, ${focus.value === null ? "no value at the top layer" : describe(focus.value)}`;
  return (
    `${label}, ${count(meta.n_columns)} columns × ${count(meta.n_layers)} layers, values ${fmt3(c0)} to ${fmt3(c1)} (${meta.log ? "logarithmic" : "linear"}). ` +
    `Opaque: ${describe(view.threshold[0])} to ${describe(view.threshold[1])}; outside ${outside}.` +
    (uncertainty === null ? "" : transparencySentence(uncertainty.uo, uncertainty.nMissing)) +
    ` Vertical exaggeration ${view.z_scale}×. Slices: ${slices.length === 0 ? "none" : slices.join(", ")}. ` +
    `Volume ${view.show_volume ? "shown" : "hidden"}. Focus: ${focusText}.` +
    (duplicatesText(nDuplicate) === null ? "" : ` ${duplicatesText(nDuplicate)}`) +
    (notInverted3dText(meta) === null ? "" : ` ${notInverted3dText(meta)}`)
  );
}

// ---- transparency from uncertainty (design §3.1, a display option of the app) ---------------------

export const UNCERTAINTY_CHECKBOX = "Transparency from uncertainty";

/** The options of the `Uncertainty statistic` select (§3.1 row 2). */
export const UNCERTAINTY_STAT_LABEL: Record<"LogStd" | "Std", string> = {
  LogStd: "LogStd (decades)",
  Std: "Std (model units)",
};

/** An uncertainty value as shown: LogStd and Std with 3 significant digits, Entropy with 2 decimals. */
export function uncertaintyNumber(stat: Voronoi3dUncertaintyStat, v: number): string {
  return stat === "Entropy" ? v.toFixed(2) : fmt3(v);
}

/** The value with its unit: LogStd values are followed by ` decades`. */
export function uncertaintyWithUnit(stat: Voronoi3dUncertaintyStat, v: number): string {
  const n = uncertaintyNumber(stat, v);
  return stat === "LogStd" ? `${n} decades` : n;
}

/** `aria-valuetext` of `Solid below` / `Faded above`: `LogStd 0.05 decades`, `Std 12.3`. */
export const sigmaValueText = (stat: Voronoi3dUncertaintyStat, v: number): string => `${stat} ${uncertaintyWithUnit(stat, v)}`;

/** The legend of the σ range (§3.1 row 3). */
export const uncertaintyRangeLegend = (stat: Voronoi3dUncertaintyStat, label: string): string =>
  stat === "LogStd" ? "Uncertainty range (LogStd, decades)" : `Uncertainty range (${stat}, unit of ${label})`;

/** A strength (a multiple of 0.05) without float noise: `0.8`, `0.15`. */
export const strengthNumber = (s: number): string => String(Math.round(s * 100) / 100);

/** `aria-valuetext` of `Strength`: `strength 0.8`; at 0: `0, no fading`. */
export const strengthValueText = (s: number): string => (s > 0 ? `strength ${strengthNumber(s)}` : "0, no fading");

/** An opacity with 2 decimals (as the opacity output). */
export const opacityText = (a: number): string => a.toFixed(2);

/** `{n} cells have no {stat} value and are never faded.`; null when there is none. */
export function missingUncertaintyText(n: number, stat: Voronoi3dUncertaintyStat): string | null {
  if (!(n > 0)) return null;
  if (n === 1) return `1 cell has no ${stat} value and is never faded.`;
  return `${count(n)} cells have no ${stat} value and are never faded.`;
}

/** The hint line under `Strength` (§3.1 row 5); `nMissing` above 0 adds its sentence. */
export function uncertaintyHintText(uo: Voronoi3dUncertaintyOpacity, nMissing: number): string {
  const s = uo.strength;
  let line: string;
  if (!(s > 0)) line = "Strength 0: nothing fades.";
  else if (uo.stat === "Entropy" || uo.range === null) {
    line = `Opacity 1 at entropy 0, down to ${s >= 1 ? "hidden" : opacityText(1 - s)} at entropy 1.`;
  } else {
    const lo = Math.min(uo.range[0], uo.range[1]);
    const hi = Math.max(uo.range[0], uo.range[1]);
    line =
      `Solid at ${uo.stat} ${uncertaintyWithUnit(uo.stat, lo)} or less; ` +
      `${s >= 1 ? "hidden" : `opacity ${opacityText(1 - s)}`} at ${uncertaintyWithUnit(uo.stat, hi)} or more.`;
  }
  const missing = missingUncertaintyText(nMissing, uo.stat);
  return missing === null ? line : `${line} ${missing}`;
}

/** The summary's `{transparency}` sentence (§4), with a leading space, then the missing-count sentence when above 0. */
export function transparencySentence(uo: Voronoi3dUncertaintyOpacity, nMissing: number): string {
  let range = "";
  if (uo.stat !== "Entropy" && uo.range !== null) {
    const lo = Math.min(uo.range[0], uo.range[1]);
    const hi = Math.max(uo.range[0], uo.range[1]);
    range = ` ${uncertaintyNumber(uo.stat, lo)} to ${uncertaintyWithUnit(uo.stat, hi)}`;
  }
  const missing = missingUncertaintyText(nMissing, uo.stat);
  // At strength 0 the sentence says so, as the slider's `aria-valuetext` does (`0, no fading`).
  const strength = uo.strength > 0 ? strengthNumber(uo.strength) : "0, no fading";
  return ` Transparency from ${uo.stat}${range}, strength ${strength}.${missing === null ? "" : ` ${missing}`}`;
}

/**
 * The hover readout's addition while the option is on (§3): `; LogStd 0.231 decades, opacity 0.54`, and the outside
 * and no-value variants. `u` NaN: the cell has no uncertainty (drawn opaque inside the range, owner decision).
 */
export function hoverUncertaintyText(stat: Voronoi3dUncertaintyStat, u: number, opacity: number, inside: boolean, opacityOut: number): string {
  const known = Number.isFinite(u);
  if (inside) return known ? `; ${stat} ${uncertaintyWithUnit(stat, u)}, opacity ${opacityText(opacity)}` : `; uncertainty (${stat}): no value (drawn opaque)`;
  const outside = `(outside the opaque range: opacity ${opacityOut})`;
  return known ? `; ${stat} ${uncertaintyWithUnit(stat, u)} ${outside}` : `; uncertainty (${stat}): no value ${outside}`;
}

/** The `{stat}` and `Opacity` cells of the column table (§4); `-` for a layer without a value (it has no cell). */
export function columnUncertaintyCells(stat: Voronoi3dUncertaintyStat, value: number, u: number, opacity: number, inside: boolean): [string, string] {
  if (!Number.isFinite(value)) return ["-", "-"];
  if (Number.isFinite(u)) return [uncertaintyNumber(stat, u), opacityText(opacity)];
  return ["no value", inside ? `${opacityText(1)} (no value: opaque)` : opacityText(opacity)];
}

/** The reason under the disabled checkbox when the build has no uncertainty block (§3.1). */
export function noUncertaintyReason(isDiscrete: boolean, model: number): string {
  return isDiscrete
    ? `This posterior has no Entropy for M${model}: run integrate_posterior_stats to add it.`
    : `This posterior has no LogStd or Std for M${model}: run integrate_posterior_stats to add them.`;
}

/** The reason when the block has no finite value in the built cells (`uncertainty_range` null). */
export const noUncertaintyValuesReason = (stat: Voronoi3dUncertaintyStat): string => `${stat} has no values in the built cells, so nothing can fade.`;

/** The reason under the checkbox when every built cell has the same σ (the range controls are disabled). */
export const flatUncertaintyReason = (stat: Voronoi3dUncertaintyStat, v: number): string =>
  `Every built cell has ${stat} ${uncertaintyWithUnit(stat, v)}: the range cannot be set.`;

/** The caption note while the option is on (§2): the text before and after the dataset (shown in the mono font). */
export function uncertaintyNoteParts(stat: Voronoi3dUncertaintyStat, im: number): { before: string; dataset: string; after: string } {
  return {
    before: `Transparency from ${stat} (`,
    dataset: `/M${im}/${stat}`,
    after:
      ", integrate_posterior_stats) is a display option of this app: plot_voronoi_3d has no such option, so this picture is not the library figure. " +
      "Faded colours mix with what is behind them; read values from the hover readout.",
  };
}

/** The library call text made safe line by line: with a block, the second call is on its own line (§2). */
export function libraryCallLines(call: string, safe: (line: string) => string): string {
  return call.split("\n").map(safe).join("\n");
}
