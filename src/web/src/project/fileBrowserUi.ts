// What the user chose about the file list: which type groups are folded and whether the whole panel stays
// open after a file is picked. One localStorage key, every access guarded, validated on load; without
// storage it all still works for the session.
import { useCallback, useEffect, useState } from "react";

export type FileKind = "PRIOR" | "DATA" | "POST" | "FORWARD" | "UNKNOWN";
export const FILE_KINDS: readonly FileKind[] = ["PRIOR", "DATA", "POST", "FORWARD", "UNKNOWN"];

export const STORAGE_KEY = "integrate_ui_file_list";

export interface FileBrowserPrefs {
  /** The folded type groups (the same state as a type button that is off). */
  folded: readonly FileKind[];
  /** Do not fold the whole panel when a file is picked. */
  keepOpen: boolean;
}

const DEFAULTS: FileBrowserPrefs = { folded: [], keepOpen: false };

export function loadPrefs(): FileBrowserPrefs {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULTS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return DEFAULTS;
    const { folded, keepOpen } = parsed as { folded?: unknown; keepOpen?: unknown };
    const kinds = Array.isArray(folded) ? FILE_KINDS.filter((k) => folded.includes(k)) : [];
    return { folded: kinds, keepOpen: keepOpen === true };
  } catch {
    return DEFAULTS;
  }
}

function savePrefs(prefs: FileBrowserPrefs): void {
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // No storage: the choice lasts for this session only.
  }
}

export interface FileBrowserUi extends FileBrowserPrefs {
  /** The whole panel is open (false: a slim strip). Not remembered between visits. */
  open: boolean;
  setOpen: (open: boolean) => void;
  setKeepOpen: (keep: boolean) => void;
  toggleKind: (kind: FileKind) => void;
  /** All groups unfolded (`true`) or all folded (`false`). */
  setAll: (shown: boolean) => void;
  /** Call when the user picked a file: folds the panel unless "Keep files open" is on. */
  afterSelect: () => void;
}

export function useFileBrowserUi(): FileBrowserUi {
  const [prefs, setPrefs] = useState<FileBrowserPrefs>(loadPrefs);
  const [open, setOpen] = useState(true);

  useEffect(() => savePrefs(prefs), [prefs]);

  const setKeepOpen = useCallback((keepOpen: boolean) => setPrefs((p) => ({ ...p, keepOpen })), []);
  const toggleKind = useCallback(
    (kind: FileKind) =>
      setPrefs((p) => ({ ...p, folded: p.folded.includes(kind) ? p.folded.filter((k) => k !== kind) : FILE_KINDS.filter((k) => k === kind || p.folded.includes(k)) })),
    [],
  );
  const setAll = useCallback((shown: boolean) => setPrefs((p) => ({ ...p, folded: shown ? [] : FILE_KINDS })), []);
  const afterSelect = useCallback(() => {
    if (!prefs.keepOpen) setOpen(false);
  }, [prefs.keepOpen]);

  return { ...prefs, open, setOpen, setKeepOpen, toggleKind, setAll, afterSelect };
}
