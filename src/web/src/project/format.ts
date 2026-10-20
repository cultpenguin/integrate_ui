// Display helpers. Everything that comes from a file or the API is shown as bounded plain text.

export const MAX_TEXT = 200;

const KIB = 1024;

export function formatSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes < KIB) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / KIB;
  let unit = 0;
  while (value >= KIB && unit < units.length - 1) {
    value /= KIB;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** An ISO timestamp as `YYYY-MM-DD HH:MM UTC`, so the text does not depend on the browser locale. */
export function formatModified(iso: string | null): string {
  if (iso === null) return "-";
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "-";
  const text = new Date(time).toISOString();
  return `${text.slice(0, 10)} ${text.slice(11, 16)} UTC`;
}

// C0 and C1 controls, Arabic letter mark, zero-width and bidi formatting characters, line and
// paragraph separators, byte order mark. Listed as code points so no invisible character sits in
// this source file.
const INVISIBLE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x061c, 0x061c],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];

function isInvisible(code: number): boolean {
  return INVISIBLE_RANGES.some(([low, high]) => code >= low && code <= high);
}

function escapeInvisible(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    out += isInvisible(code) ? `\\u${code.toString(16).padStart(4, "0")}` : ch;
  }
  return out;
}

/**
 * Text from a file or the API, made safe to show: control and bidi override characters become
 * visible escapes, and long text is cut with an explicit "...(+N chars)" suffix. Only the first
 * `max` characters are ever examined.
 */
export function safeText(value: string, max: number = MAX_TEXT): string {
  if (value.length <= max) return escapeInvisible(value);
  return `${escapeInvisible(value.slice(0, max))}...(+${value.length - max} chars)`;
}

/** A project-relative path made of clean segments (`""` is the root); never `..`, `.`, absolute or `\`. */
export function isSafeRelative(path: string): boolean {
  if (path === "") return true;
  if (path.includes("\\") || path.includes("\u0000")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Join a directory and an entry name with `/`; `null` when the name is not a plain file name. */
export function joinPath(dir: string, name: string): string | null {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) return null;
  if (name.includes("\u0000")) return null;
  return dir === "" ? name : `${dir}/${name}`;
}

export interface Crumb {
  label: string;
  path: string;
}

export function breadcrumbs(dir: string): Crumb[] {
  if (dir === "") return [];
  const crumbs: Crumb[] = [];
  let path = "";
  for (const label of dir.split("/")) {
    path = path === "" ? label : `${path}/${label}`;
    crumbs.push({ label, path });
  }
  return crumbs;
}
