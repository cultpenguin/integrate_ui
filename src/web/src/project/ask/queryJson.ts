// The editable Query JSON (docs/design/ask.md §5.2): the browser only checks that it can ROUTE the text (a probability
// `query` job for "constraints", a `percentile` job for "metric", the library's own dispatch rule); everything else is
// checked by the server, whose 422 field errors are written here with the paths of the text the user edits.
import type { QueryMetric, QuerySpec } from "../decision/question";
import type { JobBody, RequestFieldError } from "../decision/useJobSlot";

export const MAX_JSON_CHARS = 20_000;
export const MAX_JSON_FILE_BYTES = 100 * 1024;
export const MAX_FIELD_ERRORS = 10;
export const JSON_PLACEHOLDER = '{"constraints": [ ... ]} or {"metric": { ... }, "percentiles": [5, 50, 95]}';
export const NEEDS_A_KEY = 'The JSON needs "constraints" (a probability) or "metric" (a range of values).';
export const NOT_BOTH = 'Give "constraints" or "metric", not both.';
export const NOT_JSON_FILE = "This file is not JSON.";
export const FILE_TOO_LARGE = "This file is larger than 100 kB.";

export type Routed = { ok: true; body: JobBody; type: "probability" | "percentile" } | { ok: false; message: string };

/** The job a query text runs as, or why it cannot be sent. */
export function routeQueryJson(text: string, path: string): Routed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return { ok: false, message: `This is not valid JSON: ${e instanceof Error ? e.message : String(e)}.` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, message: NEEDS_A_KEY };
  const record = parsed as Record<string, unknown>;
  const hasConstraints = "constraints" in record;
  const hasMetric = "metric" in record;
  if (hasConstraints && hasMetric) return { ok: false, message: NOT_BOTH };
  if (hasConstraints) {
    // The server checks the shape (422 with field paths); the text goes as it is.
    return { ok: true, type: "probability", body: { kind: "query", path, query: record as unknown as QuerySpec } };
  }
  if (hasMetric) {
    const { metric, ...rest } = record;
    return { ok: true, type: "percentile", body: { ...rest, kind: "percentile", path, metric: metric as QueryMetric } };
  }
  return { ok: false, message: NEEDS_A_KEY };
}

/**
 * A 422 location as written in the edited text: the request's wrappers (`body`, and `query` of a probability job)
 * stripped, `constraints[0].thickness_threshold`, `metric.classes`. Empty for the whole request.
 */
export function fieldPath(loc: readonly (string | number)[]): string {
  const parts = [...loc];
  if (parts[0] === "body") parts.shift();
  if (parts[0] === "query") parts.shift();
  let out = "";
  for (const p of parts) {
    if (typeof p === "number") out += `[${p}]`;
    else out += out === "" ? p : `.${p}`;
  }
  return out;
}

/** At most `MAX_FIELD_ERRORS` lines `{path}: {message}`, then `and {n} more.`. */
export function fieldErrorLines(errors: readonly RequestFieldError[]): string[] {
  const lines = errors.slice(0, MAX_FIELD_ERRORS).map((e) => {
    const path = fieldPath(e.loc);
    return path === "" ? e.msg : `${path}: ${e.msg}`;
  });
  if (errors.length > MAX_FIELD_ERRORS) lines.push(`and ${errors.length - MAX_FIELD_ERRORS} more.`);
  return lines;
}

/** `{POST stem}-query.json`. */
export function queryFileName(postPath: string): string {
  const base = postPath.split("/").filter((p) => p !== "").pop() ?? "posterior";
  const stem = base.replace(/\.h5$/i, "").replace(/[^\w.-]+/g, "_");
  return `${stem === "" ? "posterior" : stem}-query.json`;
}

/** Save the text as a browser download (nothing is written into the project). */
export function downloadText(text: string, name: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** A picked file's text, or why it cannot be used. */
export async function readQueryFile(file: File): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  if (file.size > MAX_JSON_FILE_BYTES) return { ok: false, message: FILE_TOO_LARGE };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, message: NOT_JSON_FILE };
  }
  try {
    JSON.parse(text);
  } catch {
    return { ok: false, message: NOT_JSON_FILE };
  }
  return { ok: true, text };
}
