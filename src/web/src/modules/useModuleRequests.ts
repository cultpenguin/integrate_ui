// The server's answers about the form's current values, each debounced and keyed so a late answer for values the
// user already left is never shown (docs/design/module-form.md §3 "Name taken", §5 call line and estimate):
// - `useModuleCall`: `POST /api/modules/{id}/call` (the check, the output name and whether it is taken, the call line
//   and the Copy-as-Python text, all built by the backend);
// - `useModuleEstimate`: `POST /api/jobs/estimate` of a `module` run (with the done preview of the same values).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import type { RequestParts } from "./formState";

export type ModuleCallText = components["schemas"]["ModuleCallText"];
export type JobEstimate = components["schemas"]["JobEstimate"];

/** Debounce of the server check and the estimate after the last valid change. */
export const CHECK_DEBOUNCE_MS = 300;
export const timing = { checkMs: CHECK_DEBOUNCE_MS };

export interface Keyed<T> {
  key: string;
  data: T;
}

export async function fetchCallText(module: string, parts: RequestParts): Promise<ModuleCallText | null> {
  try {
    const r = await api.POST("/api/modules/{module_id}/call", {
      params: { path: { module_id: module } },
      body: { params: parts.params, output: parts.output },
    });
    return r.response.ok && r.data !== undefined ? r.data : null;
  } catch {
    return null;
  }
}

export function useModuleCall(module: string | null, parts: RequestParts | null, key: string | null) {
  const [answer, setAnswer] = useState<Keyed<ModuleCallText> | null>(null);
  const latest = useRef<string | null>(null);
  latest.current = key;
  const partsRef = useRef(parts);
  partsRef.current = parts;
  useEffect(() => {
    if (module === null || key === null) return;
    const id = setTimeout(() => {
      const p = partsRef.current;
      if (p === null) return;
      void fetchCallText(module, p).then((data) => {
        if (data !== null && latest.current === key) setAnswer({ key, data });
      });
    }, timing.checkMs);
    return () => clearTimeout(id);
  }, [module, key]);
  const fresh = answer !== null && answer.key === key ? answer.data : null;
  /** The answer now (for Copy as Python when the debounced one is not there yet). */
  const now = useCallback(async (): Promise<ModuleCallText | null> => {
    if (module === null || key === null || partsRef.current === null) return null;
    if (answer !== null && answer.key === key) return answer.data;
    const data = await fetchCallText(module, partsRef.current);
    if (data !== null && latest.current === key) setAnswer({ key, data });
    return data;
  }, [answer, key, module]);
  return { fresh, last: answer?.data ?? null, now };
}

export interface EstimateAnswer {
  /** The values key it answers (preview aside). */
  key: string;
  preview: string | null;
  estimate: JobEstimate | null;
  /** HTTP status of a refused estimate (`null`: no answer). */
  failure: number | null;
}

export function useModuleEstimate(module: string | null, parts: RequestParts | null, key: string | null, preview: string | null, enabled: boolean) {
  const [answer, setAnswer] = useState<EstimateAnswer | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const latest = useRef<string | null>(null);
  const fullKey = key === null ? null : `${key}|${preview ?? ""}`;
  latest.current = fullKey;
  const partsRef = useRef(parts);
  partsRef.current = parts;
  useEffect(() => {
    if (!enabled || module === null || key === null || fullKey === null) return;
    setLoadingKey(fullKey);
    const id = setTimeout(() => {
      const p = partsRef.current;
      if (p === null) return;
      void (async () => {
        let estimate: JobEstimate | null = null;
        let failure: number | null = null;
        try {
          const r = await api.POST("/api/jobs/estimate", {
            body: { kind: "module", module, params: p.params, output: p.output, preview },
          });
          if (r.response.ok && r.data !== undefined) estimate = r.data;
          else failure = r.response.status;
        } catch {
          failure = null;
        }
        if (latest.current !== fullKey) return;
        setAnswer({ key, preview, estimate, failure });
        setLoadingKey((k) => (k === fullKey ? null : k));
      })();
    }, timing.checkMs);
    return () => clearTimeout(id);
  }, [enabled, module, key, fullKey, preview]);
  // An answer for the same values stays good while a better one (with the preview) is on its way.
  const fresh = answer !== null && answer.key === key ? answer : null;
  const loading = loadingKey !== null && loadingKey === fullKey && (fresh === null || fresh.preview !== preview);
  return { answer: fresh, loading: loading && fresh === null };
}
