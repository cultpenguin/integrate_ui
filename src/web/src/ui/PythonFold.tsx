// Folded Python (ADR-0016, docs/design/module-form.md §5 "Folded Python"): the one way the UI shows Python. A visible
// one-line label names the library function (`Library call: integrate.plot_profile`); the exact text sits in a closed
// `Show Python` disclosure, with `Copy as Python`, its status and the clipboard fallback where the place offers a copy.
// Closed on every mount (the open state is not remembered); while mounted it keeps the state the user gave it, also when
// the text changes. The text is in the DOM also while closed (traceability).
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export const SHOW_PYTHON = "Show Python";
export const COPY_AS_PYTHON = "Copy as Python";
export const COPIED = "Copied.";
/** How long `Copied.` stays beside the button. */
export const COPIED_MS = 2000;
export const BACKEND_UNAVAILABLE = "The Python text is not available (backend unavailable).";

const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The status when the clipboard is missing or refused (the text is selected instead). */
export function clipboardFallbackText(mac: boolean = isMac()): string {
  return `The clipboard is not available: the Python is selected, press ${mac ? "Cmd+C" : "Ctrl+C"} to copy.`;
}

// `integrate.f(`, `ig.f(`, `integrate.integrate_plot.f(` and the figure header's `integrate_plot.f(`.
const LIBRARY_CALL = /\b(integrate_plot|integrate|ig)((?:\.[A-Za-z_]\w*)+)\s*\(/g;

/**
 * The library function a call text runs, as the library exposes it (`integrate.plot_profile`,
 * `integrate.integrate_plot.plot_prior_stats`): the last library call in the text, since a snippet runs its helpers
 * (`get_geometry`, `find_points_along_line_segments`) first and the call that makes the result last. Null when the text
 * calls no library function.
 */
export function libraryFunction(code: string): string | null {
  let found: string | null = null;
  for (const m of code.matchAll(LIBRARY_CALL)) {
    const path = m[2] ?? "";
    found = m[1] === "integrate_plot" ? `integrate.integrate_plot${path}` : `integrate${path}`;
  }
  return found;
}

/** The function names of several call texts (each text's own function, in order, without repeats). */
export function libraryFunctions(codes: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const code of codes) {
    const name = code == null ? null : libraryFunction(code);
    if (name !== null && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * What a copy gives: the text to copy, a status to show instead (e.g. the backend is unavailable), or null for nothing
 * at all (the caller said why, e.g. the form's error summary).
 */
export type CopyAnswer = string | { readonly status: string } | null;

interface Props {
  /** The exact text inside the disclosure (null: not known yet; the label and, where offered, the copy still show). */
  code: string | null;
  /** The function(s) the label names; derived from `code` when omitted. */
  name?: string | readonly string[];
  /** Ends the summary's accessible name: `Show Python for {subject}` (the run, the preview, the section...). */
  subject?: string;
  /**
   * Copy as Python, only where the surface has it (run bars, the Explore section): the text to copy (`true`: `code`
   * itself), or a function that answers it at the click (a module run fetches the text of the current values).
   */
  copy?: true | string | (() => Promise<CopyAnswer>);
  /** Extra class of the outer element. */
  className?: string;
  /** Lines inside the disclosure after the text. */
  children?: ReactNode;
}

interface Shown {
  /**
   * The texts the status belongs to (the one shown at the click and the one copied, which the page may show only after
   * the copy fetched it): another text drops it.
   */
  codes: readonly (string | null)[];
  status: string;
  /** The text shown and selected for Ctrl+C when the clipboard refused. */
  fallback: string | null;
}

export default function PythonFold({ code, name, subject, copy, className, children }: Props) {
  const labelId = useId();
  const preRef = useRef<HTMLPreElement>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [selectPending, setSelectPending] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  // Select the text for Ctrl+C once it is in the `<pre>` (focus stays on the button).
  useEffect(() => {
    if (selectPending === 0 || preRef.current === null) return;
    const selection = window.getSelection();
    if (selection === null) return;
    const range = document.createRange();
    range.selectNodeContents(preRef.current);
    selection.removeAllRanges();
    selection.addRange(range);
  }, [selectPending]);

  const state = shown !== null && shown.codes.includes(code) ? shown : null;
  // After a refused clipboard the `<pre>` holds (and selects) exactly the text that was to be copied.
  const text = state?.fallback ?? code;

  const names = name === undefined ? libraryFunctions([code]) : typeof name === "string" ? [name] : [...name];
  const lead = names.length > 1 ? "Library calls" : "Library call";

  const onCopy = async () => {
    if (copy === undefined) return;
    const at = code;
    const answer: CopyAnswer = copy === true ? code : typeof copy === "string" ? copy : await copy();
    if (!mounted.current || answer === null) return;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (typeof answer !== "string") {
      setShown({ codes: [at], status: answer.status, fallback: null });
      return;
    }
    try {
      if (navigator.clipboard === undefined) throw new Error("no clipboard");
      await navigator.clipboard.writeText(answer);
      if (!mounted.current) return;
      setShown({ codes: [at, answer], status: COPIED, fallback: null });
      timer.current = setTimeout(() => {
        timer.current = null;
        setShown((s) => (s !== null && s.status === COPIED ? null : s));
      }, COPIED_MS);
    } catch {
      if (!mounted.current) return;
      setShown({ codes: [at, answer], status: clipboardFallbackText(), fallback: answer });
      setSelectPending((n) => n + 1);
    }
  };

  return (
    <div className={className === undefined ? "python-fold-block" : `python-fold-block ${className}`}>
      <p id={labelId} className="hint python-fold-label">
        {lead}
        {names.length > 0 && (
          <>
            {": "}
            {names.map((n, i) => (
              <span key={n}>
                {i > 0 && ", "}
                <code>{n}</code>
              </span>
            ))}
          </>
        )}
      </p>
      <details className="python-fold">
        <summary aria-label={subject === undefined ? undefined : `${SHOW_PYTHON} for ${subject}`} aria-describedby={labelId}>
          {SHOW_PYTHON}
        </summary>
        <div className="python-fold-body">
          {text !== null && (
            <pre ref={preRef} className="python-fold-code" aria-label="Python">
              {text}
            </pre>
          )}
          {children}
          {copy !== undefined && (
            <div className="button-row">
              <button type="button" className="button" aria-describedby={labelId} onClick={() => void onCopy()}>
                {COPY_AS_PYTHON}
              </button>
              <span role="status" aria-live="polite" className="hint">
                {state?.status ?? ""}
              </span>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
