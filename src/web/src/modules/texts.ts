// Constant texts and number formats of the module pages (docs/design/module-form.md §3–§6, prior-generic.md §7).
import type { components } from "../api/generated/schema";
import { JOB_FAILURE } from "../project/errors";
import { formatNumber } from "./check";

type ModuleEstimate = components["schemas"]["ModuleEstimate"];

export const READ_ONLY = "This project is open read-only; nothing can be written.";
export const NOT_WRITABLE = "This project folder is not writable; nothing can be written.";
export const NOTHING_WRITTEN = "Nothing was written.";
export const CANCELLED = "Cancelled. Nothing was written.";
export const NO_FREE_NAME = "No free file name: choose another name. Nothing was written.";
export const STAGING_UNUSABLE = "The staging folder .integrate-ui-staging in the project cannot be used. Nothing was written.";
export const FORM_CHANGED = "The form has changed since this run started.";
export const COPIED_PYTHON = "Copied the Python for this run.";
export const PRESS_CTRL_C = "Press Ctrl+C to copy.";
export const LIBRARY_DEFAULTS_RESTORED = "Library defaults restored.";
export const CHOOSE_PRESET = "Choose a preset first.";
export const PREVIEW_STALE = "Preview shows the last valid values.";
export const PREVIEW_UPDATING = "Updating preview...";
export const ESTIMATING = "Estimating the cost...";
export const CLOSE_WITH_RUN = "A run is in progress. Cancel it and close?";

/** Failure headlines of a module run by `error_code`. */
export const RUN_FAILURE: Record<string, string> = {
  ...JOB_FAILURE,
  library_error: "The library call failed.",
  timed_out: "The run took too long and was stopped.",
  out_of_memory: "The run needed more memory than this machine allows.",
  cancelled: CANCELLED,
};

/** Failure texts of a preview by `error_code` (prior-generic.md §7). */
export const PREVIEW_FAILURE: Record<string, string> = {
  ...JOB_FAILURE,
  library_error: "The preview could not be made.",
  cancelled: "The preview was cancelled.",
};

export const noSuchFunction = (fn: string): string => `This library version has no ${fn}.`;
export const appliedPreset = (title: string, k: number): string => `Applied "${title}": ${k} ${k === 1 ? "value" : "values"} changed.`;

export function switchedText(fn: string, kept: number, restored: number, defaults: number): string {
  const parts = [`kept ${kept} ${kept === 1 ? "value" : "values"}`];
  if (restored > 0) parts.push(`${restored} as you left ${restored === 1 ? "it" : "them"}`);
  parts.push(`${defaults} ${defaults === 1 ? "is its default" : "are its defaults"}`);
  return `${fn}: ${parts.join(", ")}.`;
}

/** `From gallery/90_other/integrate_esbjerg.py:50, N = 50,000 there.` */
export function presetSource(from: string, n: number | null): string {
  const where = from.replace(/^examples\//, "");
  return n === null ? `From ${where}.` : `From ${where}, N = ${formatNumber(n)} there.`;
}

const MB = 1e6;
const GB = 1e9;

/** Decimal megabytes as the run bar writes them: `0.4`, `8.1`, `41`, `1,200`. */
export function megabytes(bytes: number): string {
  const mb = bytes / MB;
  if (mb < 10) return mb.toFixed(1);
  return formatNumber(Math.round(mb));
}

export function gigabytes(bytes: number): string {
  const gb = bytes / GB;
  return gb < 0.1 ? gb.toFixed(2) : gb.toFixed(1);
}

/** `41 MB` or `1.2 GB`. */
export function bytesText(bytes: number): string {
  return bytes >= GB ? `${gigabytes(bytes)} GB` : `${megabytes(bytes)} MB`;
}

export function secondsText(s: number): string {
  if (s < 1) return "under a second";
  if (s < 90) return `${Math.round(s)} s`;
  return `${Math.round(s / 60)} min`;
}

/** `2–6 s`, `under a second`, `2–5 min`. */
export function secondsRange(min: number, max: number): string {
  if (max < 1) return "under a second";
  if (max < 90) return `${Math.max(0, Math.round(min))}–${Math.max(1, Math.round(max))} s`;
  return `${Math.round(min / 60)}–${Math.round(max / 60)} min`;
}

export function estimateText(e: ModuleEstimate): string {
  const head = `About ${secondsRange(e.seconds_min, e.seconds_max)}, file about ${megabytes(e.file_bytes)} MB, memory about ${gigabytes(e.memory_bytes)} GB.`;
  if (e.basis === "preview" && e.preview_n !== null && e.preview_n !== undefined) {
    return `${head} Extrapolated from the ${formatNumber(e.preview_n)}-realization preview.`;
  }
  return head;
}

export function refusedText(e: ModuleEstimate): string | null {
  if (e.refused === "disk") {
    const free = e.free_disk_bytes ?? null;
    return free === null
      ? `Not enough free disk space (${bytesText(e.file_bytes)} needed).`
      : `Not enough free disk space (${bytesText(e.file_bytes)} needed, ${bytesText(free)} free).`;
  }
  if (e.refused === "memory") {
    const avail = e.available_memory_bytes ?? null;
    return avail === null
      ? `Needs about ${gigabytes(e.memory_bytes)} GB of memory, more than this computer has available.`
      : `Needs about ${gigabytes(e.memory_bytes)} GB of memory; this computer has ${gigabytes(avail)} GB available.`;
  }
  return null;
}

