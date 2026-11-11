// The cross-file facts of the chosen DATA and PRIOR (`GET /api/inversion/inputs`, docs/design/inversion-rejection.md
// §2): data types with noise and PRIOR match, realizations, soundings, the backend a run uses. Also which PRIOR files
// hold forward-modelled data at all, for the ` (no forward data)` mark of the PRIOR options (the scan does not say;
// one cheap request per PRIOR file, cached by path and modification time).
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { components } from "../../api/generated/schema";
import { statusMessage } from "../../project/errors";
import type { InversionInputs } from "./context";

type H5File = components["schemas"]["H5File"];

export interface InputsState {
  status: "idle" | "loading" | "ok" | "error";
  inputs: InversionInputs | null;
  error: string | null;
  /** The files the facts are about (`data|prior`). */
  key: string | null;
}

const IDLE: InputsState = { status: "idle", inputs: null, error: null, key: null };

function inputsError(status: number | null): string {
  if (status === 409) return "The DATA or the PRIOR file cannot be read (no observed data /D{i}/d_obs, or an unreadable file).";
  if (status === 415) return "The file is not an HDF5 file.";
  if (status === 503) return "INTEGRATE library unavailable";
  return statusMessage("h5", status);
}

async function fetchInputs(data: string, prior: string | null): Promise<{ inputs: InversionInputs | null; status: number | null }> {
  try {
    const r = await api.GET("/api/inversion/inputs", { params: { query: prior === null ? { data } : { data, prior } } });
    return r.response.ok && r.data !== undefined ? { inputs: r.data, status: r.response.status } : { inputs: null, status: r.response.status };
  } catch {
    return { inputs: null, status: null };
  }
}

export function useInversionInputs(data: string | null, prior: string | null, enabled: boolean): InputsState {
  const [state, setState] = useState<InputsState>(IDLE);
  const key = data === null ? null : `${data}|${prior ?? ""}`;
  useEffect(() => {
    if (!enabled || data === null || key === null) return;
    let live = true;
    setState((s) => ({ ...s, status: "loading", error: null }));
    void fetchInputs(data, prior).then(({ inputs, status }) => {
      if (!live) return;
      setState(inputs !== null ? { status: "ok", inputs, error: null, key } : { status: "error", inputs: null, error: inputsError(status), key });
    });
    return () => {
      live = false;
    };
  }, [enabled, data, prior, key]);
  if (data === null) return IDLE;
  return state;
}

/** Whether each PRIOR file holds forward-modelled data `/D{k}` (absent: not known yet). */
export function usePriorForward(data: string | null, priors: readonly H5File[], enabled: boolean): Readonly<Record<string, boolean>> {
  const cache = useRef(new Map<string, boolean>());
  const [known, setKnown] = useState<Record<string, boolean>>({});
  const wanted = priors.map((p) => `${p.path}\u0000${p.modified ?? ""}`).join("\u0001");
  useEffect(() => {
    if (!enabled || data === null) return;
    let live = true;
    const list = wanted === "" ? [] : wanted.split("\u0001").map((w) => w.split("\u0000") as [string, string]);
    void Promise.all(
      list.map(async ([path, modified]) => {
        const id = `${path}\u0000${modified}`;
        if (!cache.current.has(id)) {
          const { inputs } = await fetchInputs(data, path);
          if (inputs !== null) cache.current.set(id, inputs.prior_data_keys.length > 0);
        }
        return [path, cache.current.get(id)] as const;
      }),
    ).then((pairs) => {
      if (!live) return;
      const next: Record<string, boolean> = {};
      for (const [path, has] of pairs) if (has !== undefined) next[path] = has;
      setKnown(next);
    });
    return () => {
      live = false;
    };
  }, [enabled, data, wanted]);
  return known;
}
