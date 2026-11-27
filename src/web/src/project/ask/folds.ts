// The remembered folds of the Ask tab (docs/design/ask.md §1): one boolean each in localStorage, per browser; nothing
// about them goes into the project. Every access is guarded (no storage: the fold starts closed and is not kept).
import { useCallback, useState } from "react";

export const FOLD_KEYS = {
  interpretation: "integrate-ui.ask.fold.interpretation",
  json: "integrate-ui.ask.fold.json",
  next: "integrate-ui.ask.fold.next",
} as const;

export type FoldName = keyof typeof FOLD_KEYS;

function read(key: string): boolean {
  try {
    return globalThis.localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function write(key: string, open: boolean): void {
  try {
    globalThis.localStorage.setItem(key, open ? "true" : "false");
  } catch {
    // no storage: not remembered
  }
}

/** `[open, setOpen]` of a remembered fold. `remember: false` opens it without storing (a fold that opens by itself). */
export function usePersistentFold(name: FoldName): [boolean, (open: boolean, remember?: boolean) => void] {
  const key = FOLD_KEYS[name];
  const [open, setOpenState] = useState(() => read(key));
  const setOpen = useCallback(
    (next: boolean, remember = true) => {
      setOpenState(next);
      if (remember) write(key, next);
    },
    [key],
  );
  return [open, setOpen];
}
