// The inline folder chooser's state. Answers for a folder the user already left are dropped (a
// generation counter) and nothing is set after unmount. Absolute paths appear only in this
// route's answers; they are shown as text and sent back only as the `path` query.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import { statusMessage } from "./errors";
import type { Status } from "./useProject";

export type FolderListing = components["schemas"]["DirListing"];

export interface FolderBrowser {
  open: boolean;
  status: Status;
  error: string | null;
  listing: FolderListing | null;
  hidden: boolean;
  /** The server has folder browsing switched off: the chooser is not offered. */
  unavailable: boolean;
  openPanel: (startPath: string) => void;
  close: () => void;
  go: (path: string) => void;
  setHidden: (hidden: boolean) => void;
}

export function useFolderBrowser(): FolderBrowser {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [hidden, setHiddenState] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const alive = useRef(true);
  const generation = useRef(0);
  const hiddenRef = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current += 1;
    };
  }, []);

  const load = useCallback((path: string, fallbackToHome: boolean) => {
    generation.current += 1;
    const id = generation.current;
    setStatus("loading");
    setError(null);
    const query = { ...(path === "" ? {} : { path }), ...(hiddenRef.current ? { hidden: true } : {}) };
    void (async () => {
      let failure: number | null = null;
      let data: FolderListing | undefined;
      try {
        const result = await api.GET("/api/fs/dirs", { params: { query } });
        if (result.response.ok && result.data !== undefined) data = result.data;
        else failure = result.response.ok ? null : result.response.status;
      } catch {
        failure = null;
      }
      if (!alive.current || generation.current !== id) return;
      if (data !== undefined) {
        setListing(data);
        setStatus("ok");
        return;
      }
      if (failure === 404 && fallbackToHome && path !== "") {
        // The remembered folder is gone (or browsing is off): the home folder tells which.
        load("", false);
        return;
      }
      if (failure === 404 && path === "") {
        setUnavailable(true);
        setOpen(false);
        setListing(null);
        setStatus("idle");
        return;
      }
      setStatus("error");
      setError(statusMessage("browse", failure));
    })();
  }, []);

  const openPanel = useCallback(
    (startPath: string) => {
      setOpen(true);
      setListing(null);
      load(startPath, true);
    },
    [load],
  );

  const close = useCallback(() => {
    generation.current += 1;
    setOpen(false);
    setStatus("idle");
    setError(null);
  }, []);

  const go = useCallback((path: string) => load(path, false), [load]);

  const setHidden = useCallback(
    (value: boolean) => {
      hiddenRef.current = value;
      setHiddenState(value);
      load(listing?.path ?? "", false);
    },
    [load, listing],
  );

  return { open, status, error, listing, hidden, unavailable, openPanel, close, go, setHidden };
}
