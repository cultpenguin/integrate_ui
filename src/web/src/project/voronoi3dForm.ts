// The pure side of the 3D tab (docs/design/view-3d.md): the build form, its validation and request body,
// stale detection, the estimate texts, the threshold slider mapping and the text of the view state. No
// science here: the values, the colour scale and the cells come from the library through the job.
import type { components } from "../api/generated/schema";
import { notInvertedJobSentence, type ExploreSummary, type Voronoi3dMeta, type Voronoi3dViewState } from "../viz";
import { formatSeconds } from "./decision/question";
import { notInvertedEstimateSentence } from "./notInverted";
import { AUTO_SECONDS, type JobEstimate } from "./decision/useJobSlot";

export type Voronoi3dRequest = components["schemas"]["Voronoi3dJobRequest"];
export type Voronoi3dParams = components["schemas"]["Voronoi3dParams"];
export type Voronoi3dEstimate = components["schemas"]["Voronoi3dEstimate"];
export type SummaryModel = ExploreSummary["models"][number];

/** The library default of `r_max` [m]. */
export const R_MAX_DEFAULT = 150;

export const STAT_LABEL_3D: Record<string, string> = { Mode: "Mode (most probable class)" };

// ---- build form ----------------------------------------------------------------------------------

export interface BuildForm {
  model: number;
  stat: string;
  /** Text of the inputs, validated on every change. */
  stride: string;
  izStep: string;
  zMax: string;
  rMax: string;
  /** The user typed a stride: the suggested one no longer replaces it. */
  strideEdited: boolean;
}

export interface BuildErrors {
  stride?: string;
  izStep?: string;
  zMax?: string;
  rMax?: string;
}

/** The statistics a 3D model can show: every `/M{i}/{key}` column array, not the per-class probability `P`. */
export function statsFor3d(model: SummaryModel): string[] {
  return model.stats.filter((s) => s !== "P");
}

export function modelsFor3d(summary: ExploreSummary | null): SummaryModel[] {
  return (summary?.models ?? []).filter((m) => statsFor3d(m).length > 0);
}

/** `Median` if present, else `Mode` (the library default), else the first statistic. */
export function defaultStat3d(model: SummaryModel): string {
  const stats = statsFor3d(model);
  if (stats.includes("Median")) return "Median";
  if (stats.includes("Mode")) return "Mode";
  return stats[0] ?? "Median";
}

export function initialBuildForm(models: readonly SummaryModel[]): BuildForm | null {
  const first = models[0];
  if (first === undefined) return null;
  return { model: first.index, stat: defaultStat3d(first), stride: "1", izStep: "1", zMax: "", rMax: String(R_MAX_DEFAULT), strideEdited: false };
}

/** A new model keeps the statistic when it has it, else takes its default. */
export function withModel(form: BuildForm, model: SummaryModel): BuildForm {
  const stat = statsFor3d(model).includes(form.stat) ? form.stat : defaultStat3d(model);
  return { ...form, model: model.index, stat };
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
  return { model: form.model, stat: form.stat, stride: Number(form.stride), iz_step: Number(form.izStep), z_max: zMax, r_max: Number(form.rMax) };
}

export function toRequest(params: Voronoi3dParams, path: string): Voronoi3dRequest {
  return {
    kind: "voronoi3d",
    path,
    model: params.model,
    stat: params.stat,
    stride: params.stride,
    iz_step: params.iz_step,
    z_max: params.z_max ?? null,
    r_max: params.r_max,
  };
}

/** The build fields of two parameter sets agree (the model is stale otherwise). */
export function sameParams(a: Voronoi3dParams, b: Voronoi3dParams): boolean {
  return (
    a.model === b.model &&
    a.stat === b.stat &&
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
}

export function summaryText({ label, meta, view, describe, focus, nDuplicate = 0 }: SummaryInput): string {
  const [c0 = 0, c1 = 0] = meta.clim;
  const slices = (["x", "y", "z"] as const).filter((a) => view.slices[a].on).map((a) => slicePositionText(a, view.slices[a].pos));
  const outside = view.opacity_out === 0 ? "hidden" : `opacity ${view.opacity_out}`;
  const focusText =
    focus === null
      ? "no sounding is focused"
      : `sounding #${focus.sounding}, ${focus.value === null ? "no value at the top layer" : describe(focus.value)}`;
  return (
    `${label}, ${count(meta.n_columns)} columns × ${count(meta.n_layers)} layers, values ${fmt3(c0)} to ${fmt3(c1)} (${meta.log ? "logarithmic" : "linear"}). ` +
    `Opaque: ${describe(view.threshold[0])} to ${describe(view.threshold[1])}; outside ${outside}. ` +
    `Vertical exaggeration ${view.z_scale}×. Slices: ${slices.length === 0 ? "none" : slices.join(", ")}. ` +
    `Volume ${view.show_volume ? "shown" : "hidden"}. Focus: ${focusText}.` +
    (duplicatesText(nDuplicate) === null ? "" : ` ${duplicatesText(nDuplicate)}`) +
    (notInverted3dText(meta) === null ? "" : ` ${notInverted3dText(meta)}`)
  );
}
