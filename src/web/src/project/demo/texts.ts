// The texts of the demo download offer (owner request 2026-11-28).
export const DISMISSED_KEY = "integrate-ui.demo.dismissed";
export const OFFER_TEXT =
  "No posterior results here yet. Download the DAUGAARD demo data set to try the UI: a DATA file, the PRIOR it was inverted with, and the POSTERIOR result";
export const CANCEL_HINT = "Opening another folder cancels the download.";
export const FAILED = "The download failed.";
export const CANCELLED = "The download was cancelled.";

/** Refused estimate or start, by HTTP status and the server's constant `detail`. */
export function demoRefusal(status: number | null, detail: string | null): string | undefined {
  if (status === 403 && detail === "a folder outside a project needs a local server") return "Downloading into a folder outside a project needs the server on this computer.";
  if (status === 403 && detail === "saving is disabled on this server") return "Saving is disabled on this server (read-only).";
  if (status === 403) return "This folder cannot be written to (permission denied).";
  if (status === 409 && detail === "not enough free disk space") return "There is not enough free disk space in this folder.";
  if (status === 409 && detail === "a download into this folder is running") return "A download into this folder is already running.";
  if (status === 400) return "That folder path is not valid.";
  if (status === 422) return "That request is not valid.";
  return undefined;
}

const GB = 1_000_000_000;
export function gb(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

/** "about 3-8 min" from the estimate's seconds; null when not given. */
export function aboutTime(min: number | undefined, max: number | undefined): string | null {
  if (min === undefined || max === undefined || !(max > 0)) return null;
  if (max < 90) {
    const a = Math.max(1, Math.round(min));
    const b = Math.max(a, Math.round(max));
    return a === b ? `about ${a} s` : `about ${a}–${b} s`;
  }
  const a = Math.max(1, Math.round(min / 60));
  const b = Math.max(a, Math.round(max / 60));
  return a === b ? `about ${a} min` : `about ${a}–${b} min`;
}
