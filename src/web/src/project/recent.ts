// The last folders that were opened, kept in localStorage so they can be opened again with one click
// (owner request; the paths are not secrets). Every storage access is guarded: without storage, or with
// corrupt data, the list is simply empty. Nothing here ever reaches a URL or the page title.

const KEY = "integrate_ui_recent_folders";
export const MAX_RECENT = 5;
const MAX_LENGTH = 4096;

function isControl(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

function isValidPath(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || value.length > MAX_LENGTH) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (isControl(value.charCodeAt(i))) return false;
  }
  return true;
}

export function loadRecent(): string[] {
  try {
    const raw = globalThis.localStorage.getItem(KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (isValidPath(item) && !seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
      if (out.length >= MAX_RECENT) break;
    }
    return out;
  } catch {
    return [];
  }
}

function save(paths: string[]): void {
  try {
    globalThis.localStorage.setItem(KEY, JSON.stringify(paths));
  } catch {
    // Storage is off or full: the feature just does not remember.
  }
}

/** Put `path` first (deduplicated, at most five). Call only after a successful open. */
export function addRecent(path: string): string[] {
  if (!isValidPath(path)) return loadRecent();
  const next = [path, ...loadRecent().filter((p) => p !== path)].slice(0, MAX_RECENT);
  save(next);
  return next;
}

export function clearRecent(): void {
  try {
    globalThis.localStorage.removeItem(KEY);
  } catch {
    // Nothing to remove.
  }
}
