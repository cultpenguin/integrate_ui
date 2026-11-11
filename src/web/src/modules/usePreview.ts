// The live preview of a module (docs/design/module-form.md §6, prior-generic.md §3): a `module_preview` job of the
// form's values (the server sets N = 1000), started 600 ms after the last valid change while `Auto` is on; the running
// one is cancelled when a newer one starts (last wins). Then the library's own figure of the preview file.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { statusMessage } from "../project/errors";
import { toDataUrl } from "../project/useFigure";
import { useJobSlot } from "../project/decision/useJobSlot";
import { PREVIEW_FAILURE } from "./texts";

export const PREVIEW_DEBOUNCE_MS = 600;
export const previewTiming = { ms: PREVIEW_DEBOUNCE_MS };

/**
 * `focus` (the inversion preview, design §5): the focused file sounding, sent with the request so it replaces the
 * nearest preview sounding. It is read when a preview starts and is not part of `key` (a new focus alone starts no
 * preview unless the caller puts it into the key).
 */
export function usePreview(module: string | null, params: Record<string, unknown> | null, key: string | null, auto: boolean, focus: number | null = null) {
  const slot = useJobSlot({ failures: PREVIEW_FAILURE });
  const [startedKey, setStartedKey] = useState<string | null>(null);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const startedRef = useRef<string | null>(null);
  startedRef.current = startedKey;
  const startRef = useRef(slot.startNow);
  startRef.current = slot.startNow;

  const start = useCallback(() => {
    const p = paramsRef.current;
    if (module === null || key === null || p === null) return;
    setStartedKey(key);
    const f = focusRef.current;
    startRef.current(f === null ? { kind: "module_preview", module, params: p } : { kind: "module_preview", module, params: p, focus: f });
  }, [module, key]);

  useEffect(() => {
    if (!auto || key === null || key === startedRef.current) return;
    const id = setTimeout(start, previewTiming.ms);
    return () => clearTimeout(id);
  }, [auto, key, start]);

  /** `Update`: start now (also retries the same values after a failure). */
  const update = useCallback(() => {
    if (key === null) return;
    if (key === startedRef.current && (slot.phase === "active" || slot.phase === "starting" || slot.phase === "done")) return;
    start();
  }, [key, slot.phase, start]);

  const current = key !== null && key === startedKey;
  const doneId = current && slot.phase === "done" ? (slot.status?.id ?? null) : null;
  return { slot, update, current, doneId, startedKey };
}

export interface PreviewFigure {
  status: "idle" | "loading" | "ok" | "error";
  url: string | null;
  call: string | null;
  error: string | null;
}

const IDLE: PreviewFigure = { status: "idle", url: null, call: null, error: null };

/** The query of a preview figure (`model` of a prior preview; `figure`, `sounding`, `data_id`, `model` of an inversion's). */
export interface PreviewFigureQuery {
  model?: number | null;
  figure?: "data_fit" | "post_stats" | null;
  sounding?: number | null;
  data_id?: number | null;
}

/** `GET /api/jobs/{id}/preview-figure?model=<im>`: the last figure stays until the next one is there. */
export function usePreviewFigure(jobId: string | null, model: number | null): PreviewFigure {
  return usePreviewFigureQuery(jobId, model === null ? {} : { model });
}

/** `GET /api/jobs/{id}/preview-figure?<query>` (`query` `null`: no figure wanted yet). */
export function usePreviewFigureQuery(jobId: string | null, query: PreviewFigureQuery | null): PreviewFigure {
  const [state, setState] = useState<PreviewFigure>(IDLE);
  const queryKey = query === null ? null : JSON.stringify(query);
  useEffect(() => {
    if (jobId === null || queryKey === null) return;
    let live = true;
    const q = JSON.parse(queryKey) as PreviewFigureQuery;
    setState((s) => ({ ...s, status: "loading", error: null }));
    void (async () => {
      try {
        const { data, response } = await api.GET("/api/jobs/{job_id}/preview-figure", {
          params: { path: { job_id: jobId }, query: q },
          parseAs: "blob",
        });
        if (!live) return;
        if (response.ok && data !== undefined) {
          const url = await toDataUrl(data);
          if (live) setState({ status: "ok", url, call: response.headers.get("X-Library-Call"), error: null });
        } else {
          setState((s) => ({ ...s, status: "error", error: statusMessage("figure", response.status) }));
        }
      } catch {
        if (live) setState((s) => ({ ...s, status: "error", error: statusMessage("figure", null) }));
      }
    })();
    return () => {
      live = false;
    };
  }, [jobId, queryKey]);
  return state;
}
