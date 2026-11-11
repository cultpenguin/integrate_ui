// The library's own figure (a PNG) for the selected file. The selected file lives in `useProject`
// (one selection model): this hook only follows the path it is given. A late answer for a file the
// user already left is dropped. The PNG becomes a `data:` URL, not a `blob:` URL: the page's
// Content-Security-Policy allows `img-src 'self' data:` only, and a data URL needs no revoking.
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { statusMessage } from "./errors";
import type { Status } from "./useProject";

export interface FigureState {
  status: Status;
  /** The PNG as a `data:image/png;base64,...` URL. */
  url: string | null;
  /** The constant `X-Library-Call` text: the library call and parameters that made the figure. */
  call: string | null;
  error: string | null;
}

export async function toDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

const IDLE: FigureState = { status: "idle", url: null, call: null, error: null };

/** `model` (PRIOR) and `dataKey` (DATA) come from the one selection in `useProject`; `null` is the default. */
export function useFigure(
  path: string | null,
  model: number | null = null,
  dataKey: string | null = null,
  sounding: number | null = null,
): FigureState {
  const [state, setState] = useState<FigureState>(IDLE);
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    if (path === null) {
      lastPath.current = null;
      setState(IDLE);
      return;
    }
    let current = true;
    // A new selector of the same file keeps its figure on screen until the next one is there (no flicker);
    // another file never shows the figure of the previous one.
    const sameFile = lastPath.current === path;
    lastPath.current = path;
    setState((s) => ({ status: "loading", url: sameFile ? s.url : null, call: sameFile ? s.call : null, error: null }));
    void (async () => {
      try {
        const { data, response } = await api.GET("/api/project/figure", {
          params: {
            query: {
              path,
              ...(model === null ? {} : { model }),
              ...(dataKey === null ? {} : { data_key: dataKey }),
              ...(sounding === null ? {} : { sounding }),
            },
          },
          parseAs: "blob",
        });
        if (!current) return;
        if (response.ok && data !== undefined) {
          const url = await toDataUrl(data);
          if (!current) return;
          setState({
            status: "ok",
            url,
            call: response.headers.get("X-Library-Call"),
            error: null,
          });
        } else {
          setState({ status: "error", url: null, call: null, error: statusMessage("figure", response.status) });
        }
      } catch {
        // The exception text is never shown: only "no answer".
        if (current) setState({ status: "error", url: null, call: null, error: statusMessage("figure", null) });
      }
    })();
    return () => {
      current = false;
    };
  }, [path, model, dataKey, sounding]);

  return state;
}
