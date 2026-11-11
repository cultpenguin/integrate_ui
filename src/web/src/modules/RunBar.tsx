// The run bar of a module page (docs/design/module-form.md §5): the estimate, Run (with confirm), progress and Cancel,
// Copy as Python, the result or failure, and the call line. The texts are the design's; the states are those of
// `useJobSlot` (idle -> estimating -> confirm -> starting -> active -> done | failed).
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { components } from "../api/generated/schema";
import type { JobSlot, JobStatus } from "../project/decision/useJobSlot";
import { FailureDetail } from "../project/decision/JobStatusView";
import { formatNumber } from "./check";
import type { EstimateAnswer } from "./useModuleRequests";
import { CANCELLED, ESTIMATING, FORM_CHANGED, NOTHING_WRITTEN, estimateText, megabytes, refusedText, secondsText } from "./texts";

export interface CopyState {
  status: string;
  /** The text shown selected when the clipboard was refused. */
  fallback: string | null;
}

interface Props {
  slot: JobSlot;
  /** Run is offered (the project can save and jobs are on). */
  canRun: boolean;
  /** Why Run is not offered. */
  blockedText: string | null;
  estimate: EstimateAnswer | null;
  estimating: boolean;
  /** The backend's call line of the current values (or the run's). */
  callLine: string | null;
  formChanged: boolean;
  onRun: () => void;
  onCopy: () => void;
  copy: CopyState;
  onOpen: (path: string) => void;
  runButton: RefObject<HTMLButtonElement | null>;
  /** The estimate sentence (default: the module form's `estimateText`). */
  estimateLine?: (e: ModuleEstimate) => string;
  /** The running text by the job's progress (`null`: the module form's generic text). */
  progressText?: (status: JobStatus) => string | null;
  /** A hint under the progress while running (`Progress updates once per core (8 steps).`). */
  progressHint?: string | null;
  /** Lines after the call line (the inversion's repeatability and correlation notes). */
  lines?: ReactNode;
  /** A sentence added to the done text (`3 soundings fell back to random prior samples (library warning).`). */
  doneNote?: string | null;
}

type ModuleEstimate = components["schemas"]["ModuleEstimate"];

function useElapsed(active: boolean): number {
  const [start, setStart] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) {
      setStart(null);
      return;
    }
    const t0 = Date.now();
    setStart(t0);
    setNow(t0);
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return start === null ? 0 : Math.max(0, (now - start) / 1000);
}

/**
 * Where the focus goes when the focused control of the run bar disappears with a phase change (WCAG 2.4.3; module-form
 * §7.3–7.4): the confirm group when it opens, Cancel while the run is starting or running, Run when it is offered again,
 * else the bar itself. The focus only moves when it was in the bar and its element is gone (or it was on the bar or
 * the confirm group as placeholders), never when the user is elsewhere (e.g. Ctrl+Enter in a field).
 */
export function useRunBarFocus(phase: string, targets: { bar: RefObject<HTMLElement | null>; confirm: RefObject<HTMLElement | null>; cancel: RefObject<HTMLElement | null>; run: RefObject<HTMLElement | null> }) {
  const last = useRef<HTMLElement | null>(null);
  const { bar, confirm, cancel, run } = targets;
  useLayoutEffect(() => {
    const was = last.current;
    if (was === null) return;
    const placeholder = was === bar.current || was === confirm.current;
    if (was.isConnected && !placeholder) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active !== was) return;
    let to: HTMLElement | null;
    if (phase === "confirm") to = confirm.current;
    else if (phase === "starting" || phase === "active") to = cancel.current;
    else to = run.current;
    to ??= bar.current;
    if (to !== null && to !== was) to.focus();
  }, [phase, bar, confirm, cancel, run]);
  return {
    onFocus: (e: FocusEvent<HTMLElement>) => {
      last.current = e.target;
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      // A focused element that is removed may blur without a new target: keep it, the layout effect checks it.
      const next = e.relatedTarget;
      if (next instanceof Node && !e.currentTarget.contains(next)) last.current = null;
    },
  };
}

export default function RunBar({
  slot,
  canRun,
  blockedText,
  estimate,
  estimating,
  callLine,
  formChanged,
  onRun,
  onCopy,
  copy,
  onOpen,
  runButton,
  estimateLine = estimateText,
  progressText,
  progressHint = null,
  lines = null,
  doneNote = null,
}: Props) {
  const ids = { detail: useId(), detailLabel: `${useId()}-label` };
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const active = slot.phase === "active" || slot.phase === "starting";
  const elapsed = useElapsed(active);
  const module = slot.status?.module ?? null;
  const p = slot.status?.progress;
  const est = estimate?.estimate?.module ?? null;
  const refused = est === null ? null : refusedText(est);
  const failed = slot.phase === "failed" && !slot.cancelled;
  const detail = failed && typeof slot.status?.error_detail === "string" && slot.status.error_detail.trim() !== "" ? slot.status.error_detail : null;
  const result = slot.phase === "done" ? (slot.status?.module_result ?? null) : null;
  const busy = slot.phase === "estimating" || slot.phase === "confirm" || active;
  const barRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const focus = useRunBarFocus(slot.phase, { bar: barRef, confirm: confirmRef, cancel: cancelRef, run: runButton });
  // Do not run and Escape in the confirm group (module-form §7.3–7.4): the focus returns to Run, also after a click that
  // did not focus the button (Safari).
  const doNotRun = () => {
    slot.reset();
    setTimeout(() => runButton.current?.focus(), 0);
  };
  const onConfirmKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      doNotRun();
    }
  };

  useEffect(() => {
    if (copy.fallback !== null) {
      fallbackRef.current?.focus();
      fallbackRef.current?.select();
    }
  }, [copy.fallback]);

  let running = "";
  if (slot.phase === "active" && slot.status?.state === "queued") running = "Waiting for a free worker...";
  else if (active) {
    const custom = slot.status !== null && progressText !== undefined ? progressText(slot.status) : null;
    const name = module?.module ?? "";
    const unit = p?.unit ?? null;
    const counts = p !== undefined && !p.indeterminate && unit !== null && p.total > 0 ? `: ${formatNumber(p.done)} of ${formatNumber(p.total)} ${unit}` : "";
    const phase = p?.phase === "saving" ? " (saving)" : "";
    running = custom ?? `Running${name === "" ? "" : `: ${name}`}${counts}${phase}`;
  }
  const counted = p !== undefined && !p.indeterminate && p.unit != null && p.total > 0;

  return (
    <div ref={barRef} className="run-bar" role="group" aria-label="Run" tabIndex={-1} onFocus={focus.onFocus} onBlur={focus.onBlur}>
      {!busy && canRun && (
        <>
          {estimating && (
            <p role="status" className="hint">
              {ESTIMATING}
            </p>
          )}
          {!estimating && est !== null && refused === null && <p className="hint">{estimateLine(est)}</p>}
        </>
      )}
      {!canRun && blockedText !== null && <p className="hint run-bar-blocked">{blockedText}</p>}
      {canRun && refused !== null && !busy && <p className="app-status app-status--unavailable">{refused}</p>}
      {slot.phase === "estimating" && (
        <p role="status" className="hint">
          {ESTIMATING}
        </p>
      )}
      <div className="button-row">
        {canRun && refused === null && !busy && (
          <button ref={runButton} type="button" className="button button--primary" onClick={onRun}>
            Run
          </button>
        )}
        {slot.phase === "confirm" && slot.estimate?.module != null && (
          <div ref={confirmRef} className="run-confirm" role="group" aria-label="Cost estimate" tabIndex={-1} onKeyDown={onConfirmKey}>
            <p>{estimateLine(slot.estimate.module)}</p>
            <div className="button-row">
              <button type="button" className="button button--primary" onClick={slot.confirm}>
                Run anyway
              </button>
              <button type="button" className="button" onClick={doNotRun}>
                Do not run
              </button>
            </div>
          </div>
        )}
        {active && (
          <>
            <span aria-live="polite" className="hint">
              {running}
            </span>
            {counted ? (
              <progress className="job-progress" max={p.total} value={p.done} aria-label="Progress of the run" aria-valuetext={`${formatNumber(p.done)} of ${formatNumber(p.total)} ${p.unit ?? ""}`.trim()} />
            ) : (
              <progress className="job-progress" aria-label="Progress of the run" />
            )}
            <span className="hint">{`elapsed ${secondsText(elapsed)}`}</span>
            <button ref={cancelRef} type="button" className="button" onClick={slot.cancel}>
              Cancel
            </button>
          </>
        )}
        <button type="button" className="button" onClick={onCopy}>
          Copy as Python
        </button>
      </div>
      {active && progressHint !== null && <p className="hint">{progressHint}</p>}
      {active && formChanged && <p className="hint">{FORM_CHANGED}</p>}
      {slot.phase === "refused" && slot.message !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {slot.message}
        </p>
      )}
      {failed && slot.message !== null && (
        <p role="alert" className="app-status app-status--unavailable" aria-describedby={detail === null ? undefined : ids.detail}>
          {`${slot.message} ${NOTHING_WRITTEN}`}
        </p>
      )}
      {detail !== null && <FailureDetail detail={detail} labelId={ids.detailLabel} preId={ids.detail} />}
      {slot.phase === "failed" && slot.cancelled && <p className="hint">{CANCELLED}</p>}
      {slot.phase === "expired" && slot.message !== null && <p className="hint">{slot.message}</p>}
      <div role="status" className="run-done">
        {result !== null && (
          <p>
            {`Wrote ${result.path} (${megabytes(result.file_bytes)} MB, ${secondsText(result.seconds)}).`}
            {result.renamed && module?.requested_output != null && ` ${module.requested_output} already existed.`}
            {doneNote !== null && ` ${doneNote}`}
          </p>
        )}
      </div>
      {result !== null && (
        <button type="button" className="button" onClick={() => onOpen(result.path)}>
          {`Open ${result.path}`}
        </button>
      )}
      <p role="status" className="hint">
        {copy.status}
      </p>
      {callLine !== null && <code className="call-line">{callLine}</code>}
      {lines}
      {copy.fallback !== null && (
        <textarea ref={fallbackRef} className="copy-fallback" readOnly rows={Math.min(12, copy.fallback.split("\n").length + 1)} value={copy.fallback} aria-label="Python for this run" />
      )}
    </div>
  );
}
