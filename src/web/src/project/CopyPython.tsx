// "Copy as Python" (AGENT.md rule 10): asks the backend for the script that does what the app does and
// copies it. The script is data: it only ever goes to the clipboard or into a read-only textarea value.
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { paths } from "../api/generated/schema";
import { statusMessage } from "./errors";

export type PythonQuery = paths["/api/project/python"]["get"]["parameters"]["query"];

const COPIED_MS = 2000;

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "copied" }
  | { kind: "manual"; code: string }
  | { kind: "error"; text: string };

interface Props {
  query: PythonQuery;
  label?: string;
}

export default function CopyPython({ query, label = "Copy as Python" }: Props) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textId = useId();
  const queryKey = JSON.stringify(query);

  // A different selection makes any answer or shown code stale.
  useEffect(() => {
    generation.current += 1;
    setState({ kind: "idle" });
    return () => {
      generation.current += 1;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [queryKey]);

  async function copy() {
    if (state.kind === "loading") return;
    generation.current += 1;
    const id = generation.current;
    if (timer.current !== null) clearTimeout(timer.current);
    setState({ kind: "loading" });

    let code: string | null = null;
    let failure: string | null = null;
    try {
      const { data, response } = await api.GET("/api/project/python", { params: { query } });
      if (response.ok && data !== undefined) code = data.code;
      else failure = statusMessage("python", response.ok ? null : response.status);
    } catch {
      failure = statusMessage("python", null);
    }
    if (generation.current !== id) return;
    if (code === null) {
      setState({ kind: "error", text: failure ?? statusMessage("python", null) });
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // No clipboard API, or it refused: show the code so it can be copied by hand.
      if (generation.current === id) setState({ kind: "manual", code });
      return;
    }
    if (generation.current !== id) return;
    setState({ kind: "copied" });
    timer.current = setTimeout(() => {
      if (generation.current === id) setState({ kind: "idle" });
    }, COPIED_MS);
  }

  return (
    <span className="copy-python">
      <button type="button" className="button copy-python-button" disabled={state.kind === "loading"} onClick={() => void copy()}>
        <span aria-live="polite">{state.kind === "copied" ? "Copied" : label}</span>
      </button>
      {state.kind === "error" && (
        <span role="alert" className="hint copy-python-error">
          {state.text}
        </span>
      )}
      {state.kind === "manual" && (
        <details open className="copy-python-manual">
          <summary>Python code (the clipboard is not available: copy it by hand)</summary>
          <label htmlFor={textId} className="hint">
            Python code
          </label>
          <textarea
            id={textId}
            readOnly
            rows={12}
            value={state.code}
            onFocus={(event) => event.currentTarget.select()}
            className="copy-python-code"
          />
        </details>
      )}
    </span>
  );
}
