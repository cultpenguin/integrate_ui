// What the user chose about the file list: which type groups are folded and whether the whole panel stays
// open after a file is picked. One localStorage key, every access guarded, validated on load; without
// storage it all still works for the session.
import { useCallback, useEffect, useState } from "react";

export type FileKind = "PRIOR" | "DATA" | "POST" | "FORWARD" | "UNKNOWN";
export const FILE_KINDS: readonly FileKind[] = ["PRIOR", "DATA", "POST", "FORWARD", "UNKNOWN"];

export const STORAGE_KEY = "integrate_ui_file_list";

export interface FileBrowserPrefs {
  /** Types whose button is off: the group is not shown at all. */
  hidden: readonly FileKind[];
  /** Groups of types that are on but folded from their heading: only the heading line shows. */
  folded: readonly FileKind[];
  /** Do not fold the whole panel when a file is picked. */
  keepOpen: boolean;
}

const DEFAULTS: FileBrowserPrefs = { hidden: [], folded: [], keepOpen: false };

export function loadPrefs(): FileBrowserPrefs {
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULTS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return DEFAULTS;
    const { hidden, folded, keepOpen } = parsed as { hidden?: unknown; folded?: unknown; keepOpen?: unknown };
    const known = (v: unknown): FileKind[] => (Array.isArray(v) ? FILE_KINDS.filter((k) => v.includes(k)) : []);
    return { hidden: known(hidden), folded: known(folded), keepOpen: keepOpen === true };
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
  /** The type button: show or hide the whole group. */
  toggleKind: (kind: FileKind) => void;
  /** The group heading: fold or unfold the rows of a group that is shown. */
  toggleFold: (kind: FileKind) => void;
  /** All groups shown and unfolded (`true`), or none shown (`false`). */
  setAll: (shown: boolean) => void;
  /** Call when the user picked a file: folds the panel unless "Keep files open" is on. */
  afterSelect: () => void;
}

export function useFileBrowserUi(): FileBrowserUi {
  const [prefs, setPrefs] = useState<FileBrowserPrefs>(loadPrefs);
  const [open, setOpen] = useState(true);

  useEffect(() => savePrefs(prefs), [prefs]);

  const setKeepOpen = useCallback((keepOpen: boolean) => setPrefs((p) => ({ ...p, keepOpen })), []);
  const flip = (list: readonly FileKind[], kind: FileKind): FileKind[] =>
    FILE_KINDS.filter((k) => (k === kind ? !list.includes(k) : list.includes(k)));
  const toggleKind = useCallback((kind: FileKind) => setPrefs((p) => ({ ...p, hidden: flip(p.hidden, kind) })), []);
  const toggleFold = useCallback((kind: FileKind) => setPrefs((p) => ({ ...p, folded: flip(p.folded, kind) })), []);
  const setAll = useCallback((shown: boolean) => setPrefs((p) => ({ ...p, hidden: shown ? [] : FILE_KINDS, folded: shown ? [] : p.folded })), []);
  const afterSelect = useCallback(() => {
    if (!prefs.keepOpen) setOpen(false);
  }, [prefs.keepOpen]);

  return { ...prefs, open, setOpen, setKeepOpen, toggleKind, toggleFold, setAll, afterSelect };
}
