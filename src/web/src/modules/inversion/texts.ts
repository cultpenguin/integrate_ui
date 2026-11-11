// Constant texts of the inversion page (docs/design/inversion-rejection.md; the design's words, numbers with
// thousands separators as everywhere else).
import type { components } from "../../api/generated/schema";
import { formatNumber } from "../check";
import { gigabytes, megabytes, secondsRange } from "../texts";

type ModuleEstimate = components["schemas"]["ModuleEstimate"];
type InversionDataType = components["schemas"]["InversionDataType"];
type JobStatus = components["schemas"]["JobStatus"];

export const PAGE_TITLE = "Run inversion";
export const ENTRY = "Run inversion...";

// ---- §2 Inputs ----
export const NO_DATA_FILE = "No DATA file in this project.";
export const USE_NEW_PRIOR = "Use New prior... first.";
export const NO_FORWARD_SUFFIX = " (no forward data)";
export const INPUTS_LOADING = "Reading the DATA and PRIOR files...";

// ---- §2.1 / §2.2 data types and temperature ----
export const NOISE_HINT =
  "Noise comes from the DATA file. To make the noise larger for a data type, use a fixed temperature: T_base acts like noise std × √T_base.";
export const SWITCH_LABEL = "Separate temperature per data type";
export const SWITCH_OFF_HINT =
  "One temperature for all data types, estimated for each sounding (T ≥ 1) from their summed likelihood (autoT=1).";
export const SWITCH_ON_HINT =
  "Each data type gets its own temperature (the library's per-type mode, autoT=[…]). This differs from one temperature for all types (autoT=1).";
export const AUTO_HINT =
  "T is estimated for each sounding (T ≥ 1), so that the T_N_above best prior samples are accepted with at least T_P_acc_level.";
export const FIXED_GAUSSIAN_HINT = "Like noise std × √T_base. T_base = 1: the noise as in the file.";
export const FIXED_MULTINOMIAL_HINT = "The likelihood is divided by T_base. T_base = 1: as in the file.";

/** `√9` = `3`, `√2` = `1.41` (3 significant digits). */
export function sqrtText(t: number): string {
  return formatNumber(Number(Math.sqrt(t).toPrecision(3)));
}

/** `T_base = 9: noise std × 3.` (only while T_base is not 1). */
export function fixedLiveText(tBase: number): string {
  return `T_base = ${formatNumber(tBase)}: noise std × ${sqrtText(tBase)}.`;
}

export const dataTypesCaption = (file: string, perType: boolean): string => `Data types in ${file}${perType ? " (temperature per data type)" : ""}`;

/** `40 values`, or `40 values, at 312 of 5,120 soundings` when `/D{i}/i_use` switches the type off somewhere. */
export function valuesText(t: InversionDataType, nSoundings: number): string {
  const values = `${formatNumber(t.n_values)} ${t.n_values === 1 ? "value" : "values"}`;
  if (t.n_soundings_used === null || t.n_soundings_used >= nSoundings) return values;
  return `${values}, at ${formatNumber(t.n_soundings_used)} of ${formatNumber(nSoundings)} soundings`;
}

/** `/D1, 40 values ✓`, else the reason the row cannot be used. */
export function matchText(t: InversionDataType): string {
  if (t.prior_values !== null && t.usable) return `/${t.prior_key}, ${formatNumber(t.prior_values)} ${t.prior_values === 1 ? "value" : "values"} ✓`;
  return t.reason ?? "";
}

// ---- §2.3 PRIOR without forward-modelled data ----
export const NO_FORWARD_HEADING = "This PRIOR has no forward-modelled data";
export const noForwardBody = (prior: string): string =>
  `${prior} holds prior models (/M1 …) but no data computed from them (/D1). Rejection sampling compares the observed data with data computed from every prior model, so it needs those first.`;
export const NO_FORWARD_NEXT =
  "The Forward page is not built yet. Make the data in Python with integrate.prior_data_gaaem (or prior_data_anemone or prior_data_simpeg), then choose the new PRIOR file here.";
export const CHOOSE_ANOTHER_PRIOR = "Choose another PRIOR";
export const NO_MATCH_HEADING = "No data type of the DATA file matches this PRIOR";
export const noMatchBody = (prior: string): string =>
  `${prior} holds forward-modelled data, but none of it fits a data type of the DATA file (see the PRIOR match column).`;

// ---- §3 Sampling, compute, Advanced ----
export const MORE_OPTIONS = "More options";
export const REPEATABLE_LABEL = "Repeatable (one core, slower)";
export const usesAll = (n: number): string => `Uses all ${formatNumber(n)} realizations of the PRIOR.`;
export const largerUsesAll = (n: number): string => `The PRIOR has ${formatNumber(n)}; larger values use all.`;
export const fewerSameMemory = (n: number): string => `Fewer realizations do not lower the memory of loading: the library reads all ${formatNumber(n)} first.`;
export const nrHint = (ndp: number, nr: number): string =>
  `Posterior samples kept per sounding. The file stores ${formatNumber(ndp)} × nr indices: about ${megabytes(ndp * nr * 8)} MB.`;
export const repeatableHint = (n: number): string => `One core: the same seed gives the same result on any computer. Off: ${formatNumber(n)} cores, about 3–4× faster.`;
export const ncpuNote = (n: number): string =>
  `Library default: min(cores, 8) = ${formatNumber(n)} on this computer. The result depends on the number of cores: the same seed with another Ncpu gives another result.`;
export const DTYPE_HINT = "float32 halves the memory of the likelihoods; results change slightly.";
export const USE_N_BEST_HINT = "Only the N samples with the smallest UNWEIGHTED squared residual get a likelihood (not weighted by the noise).";
export const NBATCH_HINT = "Soundings per batch. On a GPU, set it to make a run repeatable. Library default: chosen from free device memory, at most 64.";
export const T_N_ABOVE_HINT = "Number of top samples used to estimate the annealing temperature. Library default: 10.";
export const T_P_ACC_HINT = "Target acceptance probability level used to estimate the temperature. Library default: 0.2.";
export const NORMALIZE_HINT =
  "Keep on to compare evidence (EV) between soundings and hypotheses; compute_hypothesis_probability needs it. No effect on T or the samples.";
export const KL_HINT = "Also compute the KL divergence between prior and posterior for every model (/M{k}/KL).";
export const JAX_ADVANCED_LINE = "jax runs are repeatable with the seed; Repeatable (one core) applies to numpy only.";

/** `CPU`, or the GPU's name as the library reports it (`gpu` -> `GPU`). */
export const deviceText = (device: string | null | undefined): string | null =>
  device === null || device === undefined || device === "" ? null : device.toLowerCase() === "cpu" || device.toLowerCase() === "gpu" ? device.toUpperCase() : device;

/** The read-only backend line of the Compute group (§3). */
export function backendText(backend: "jax" | "numpy", device: string | null, repeatable: boolean, ncpu: number): string {
  if (backend === "jax") return device === null ? "Backend: jax" : `Backend: jax on ${device}`;
  return repeatable ? "Backend: numpy (jax not installed), one core" : `Backend: numpy (jax not installed), ${formatNumber(ncpu)} cores`;
}

// ---- §4 Soundings ----
export const allSoundings = (ndp: number | null): string => (ndp === null ? "All soundings" : `All soundings (${formatNumber(ndp)})`);
export const regionOption = (n: number | null): string => (n === null ? "Region on the map" : `Region on the map (${formatNumber(n)} ${n === 1 ? "sounding" : "soundings"})`);
export const DRAW_REGION = "Draw a lasso or box on the map.";
export const REGION_NEEDS_POINTER = "Draw a lasso or box on the map (it needs a pointer).";
export const CHOOSE_LINE = "Choose a line.";
export const LINE_LOADING = "Reading the soundings of the line...";
export const subsetHint = (n: number, ndp: number): string =>
  `${n === 1 ? "Only this 1 sounding is" : `Only these ${formatNumber(n)} soundings are`} inverted. The file still has all ${formatNumber(ndp)}; the others are marked "not inverted in this run" in Explore and the Data tab.`;
export const INVERSION_MAP_PURPOSE = {
  pan: "Pan: drag to move, wheel to zoom. Click a dot to focus it.",
  lasso: "Lasso (L): choose the soundings to invert. Drag a free shape.",
  box: "Box (B): choose the soundings to invert. Drag a rectangle.",
} as const;

// ---- §5 preview ----
export const previewCaption = (k: number, n: number): string => `Preview: ${formatNumber(k)} of ${formatNumber(n)} soundings, not the run.`;
export const CD_NOTE = "The library figure draws no ±2σ lines for noise given as Cd.";
export const autoOffText = (seconds: number): string => `Auto preview turned off: the last preview took ${formatNumber(Math.round(seconds))} s.`;
export const AUTO_OFF_SECONDS = 3;
export const COLUMN_HINTS = {
  T: "one temperature for all data types; with Separate temperature per data type: the largest T of the types",
  EV: "log-evidence",
  CHI2: "reduced chi-squared of the posterior samples; about 1 for a good fit",
  N_UNIQUE: "distinct prior realizations among the nr posterior samples",
} as const;
export const fallbackText = (k: number): string =>
  k === 1 ? "1 sounding fell back to random prior samples (library warning)." : `${formatNumber(k)} soundings fell back to random prior samples (library warning).`;

// ---- §6 estimate, progress, repeatability ----
export function inversionEstimateText(e: ModuleEstimate, nUse: number | null): string {
  const device = deviceText(e.device) ?? "CPU";
  const how =
    e.backend === "jax"
      ? ` with jax on ${device}`
      : e.backend === "numpy"
        ? e.ncpu !== null && e.ncpu !== undefined && e.ncpu > 1
          ? ` with numpy on ${formatNumber(e.ncpu)} cores`
          : " with numpy on one core"
        : "";
  const head = `About ${secondsRange(e.seconds_min, e.seconds_max)}${how}, file about ${megabytes(e.file_bytes)} MB, memory about ${gigabytes(e.memory_bytes)} GB.`;
  if (e.basis !== "preview" || e.preview_n === null || e.preview_n === undefined) return head;
  const likelihoods = nUse === null ? "" : `, ${formatNumber(nUse)} × ${formatNumber(e.n)} likelihoods`;
  return `${head} From the ${formatNumber(e.preview_n)}-sounding preview${likelihoods}.`;
}

/** The running text by the library's phase (§6 table); `null` for the module form's generic text. */
export function phaseText(status: JobStatus, nUse: number | null, nValues: number | null): string | null {
  const p = status.progress;
  switch (p.phase) {
    case "initializing":
      return nUse !== null && nValues !== null ? `Loading the prior data (${formatNumber(nUse)} × ${formatNumber(nValues)})...` : "Loading the prior data...";
    case "sampling":
      return p.indeterminate || p.total <= 0 ? "Sampling..." : `Sampling: ${formatNumber(p.done)} of ${formatNumber(p.total)} soundings`;
    case "saving":
      return "Writing the result...";
    case "post_processing":
      return "Computing posterior statistics...";
    default:
      return null;
  }
}

export const progressPerCore = (n: number): string => `Progress updates once per core (${formatNumber(n)} steps).`;

export interface RepeatFacts {
  backend: "jax" | "numpy";
  /** numpy: the user ticked Repeatable (one core). */
  repeatable: boolean;
  startMethod: "fork" | "spawn";
  seed: number | null;
  ncpu: number;
  /** jax: `CPU`, `GPU` or the device's name (`null`: not known yet, taken as CPU). */
  device: string | null;
  nbatchSet: boolean;
}

/** The repeatability line of the run bar (§6 table). */
export function repeatabilityText(f: RepeatFacts): string {
  const seed = f.seed === null ? "" : ` ${formatNumber(f.seed)}`;
  if (f.backend === "numpy") {
    if (f.repeatable) return `Repeatable: seed${seed}, numpy, one core.`;
    if (f.startMethod === "fork") return `Repeatable with seed${seed} only with the same backend, ${formatNumber(f.ncpu)} cores and library version.`;
    return "Not repeatable: parallel workers on this system start without the seed. Tick Repeatable (one core, slower) under More options.";
  }
  const device = f.device ?? "CPU";
  const gpu = device !== "CPU";
  if (gpu && !f.nbatchSet) return "Not repeatable: jax on the GPU chooses its batch size from free memory. Set Nbatch under More options.";
  return `Repeatable with seed${seed}, jax on ${device}.`;
}
