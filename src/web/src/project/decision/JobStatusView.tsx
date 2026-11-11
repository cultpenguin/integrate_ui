import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { notInvertedEstimateSentence } from "../notInverted";
import { formatSeconds } from "./question";
import type { JobEstimate, JobSlot } from "./useJobSlot";

/** How long `Copied.` stays beside "Copy message". */
export const COPIED_MS = 2000;
export const COPIED_TEXT = "Copied.";
export const COPY_FALLBACK_TEXT = "Press Ctrl+C to copy (Cmd+C on macOS).";

/** The library's message of a failed job (ADR-0013), or null when the server sent none. */
function failureDetail(slot: JobSlot): string | null {
  if (slot.phase !== "failed") return null;
  const d = slot.status?.error_detail;
  return typeof d === "string" && d.trim() !== "" ? d : null;
}

/** Select the text of `node` so that the user can copy it with the keyboard. */
function selectText(node: HTMLElement | null): void {
  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  if (node === null || selection === null) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * The library message below the headline of a failed job (docs/design/view-3d.md §5.1): a label, "Copy message"
 * and the text exactly as received, as a text node in a `<pre>` (never HTML), not collapsed, never truncated here.
 */
export function FailureDetail({ detail, labelId, preId }: { detail: string; labelId: string; preId: string }) {
  const [copyStatus, setCopyStatus] = useState("");
  const preRef = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopyStatus("");
  }, [detail]);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    try {
      if (navigator.clipboard === undefined) throw new Error("no clipboard");
      await navigator.clipboard.writeText(detail);
      setCopyStatus(COPIED_TEXT);
      timer.current = setTimeout(() => setCopyStatus(""), COPIED_MS);
    } catch {
      selectText(preRef.current);
      setCopyStatus(COPY_FALLBACK_TEXT);
    }
  };

  return (
    <div className="job-detail">
      <div className="job-detail-row">
        <span id={labelId} className="hint">
          Library message
        </span>
        <button type="button" className="button" onClick={() => void copy()}>
          Copy message
        </button>
        <span role="status" aria-live="polite" className="hint">
          {copyStatus}
        </span>
      </div>
      <pre id={preId} ref={preRef} className="job-detail-text" aria-labelledby={labelId}>
        {detail}
      </pre>
    </div>
  );
}

/** The estimate, the progress bar with Cancel, and the constant failure texts of one job (plus the library message). */
export default function JobStatusView({
  slot,
  label,
  rerun,
  confirmText,
  cancelledText,
  done,
  onStopped,
  showLeftOut = true,
}: {
  slot: JobSlot;
  label: string;
  rerun?: string;
  /** The cost sentence of the confirm step (default: soundings and realizations of a question). */
  confirmText?: (estimate: JobEstimate) => string;
  /** When set, a cancel is this `hint` instead of the failure alert. */
  cancelledText?: string;
  /** Replaces the default "Done." line. */
  done?: ReactNode;
  /** Called after "Do not run" and "Cancel" (to move the focus back). */
  onStopped?: () => void;
  /** Say before the run how many soundings were not inverted and will be left out (false: the caller says it). */
  showLeftOut?: boolean;
}) {
  const ids = { detailLabel: `${useId()}-detail-label`, detail: useId() };
  const e = slot.estimate;
  const p = slot.status?.progress;
  const state = slot.status?.state;
  const detail = failureDetail(slot);
  const showCancelled = cancelledText !== undefined && slot.phase === "failed" && slot.cancelled;
  // Before the run: the soundings the job will leave out (`JobEstimate.n_not_inverted`, design inversion-rejection §8).
  const leftOutText = notInvertedEstimateSentence(e?.n_not_inverted);
  return (
    <div className="job-status">
      {slot.phase === "estimating" && (
        <p role="status" aria-live="polite" className="hint">
          Estimating the cost...
        </p>
      )}
      {showLeftOut && leftOutText !== null && (slot.phase === "confirm" || slot.phase === "starting" || slot.phase === "active") && (
        <p className="hint job-not-inverted">{leftOutText}</p>
      )}
      {slot.phase === "confirm" && e !== null && (
        <div className="app-status" role="group" aria-label="Cost estimate">
          <p>
            {confirmText !== undefined
              ? confirmText(e)
              : `${e.n_soundings} soundings, ${e.n_post} realizations each: this can take ${formatSeconds(e.seconds_min)} to ${formatSeconds(e.seconds_max)}.`}
          </p>
          <div className="button-row">
            <button type="button" className="button button--primary" onClick={slot.confirm}>
              Run anyway
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                slot.reset();
                onStopped?.();
              }}
            >
              Do not run
            </button>
          </div>
        </div>
      )}
      {slot.phase === "starting" && (
        <p role="status" aria-live="polite" className="hint">
          Starting...
        </p>
      )}
      {slot.phase === "active" && (
        <div>
          <p aria-live="polite" className="hint">
            {state === "queued"
              ? "Waiting for a free worker..."
              : `Running: ${label}${p !== undefined && !p.indeterminate ? `: ${p.done} of ${p.total} soundings` : ""}`}
          </p>
          <div className="button-row">
            {p !== undefined && !p.indeterminate ? (
              <progress className="job-progress" max={p.total} value={p.done} aria-label={`Progress of ${label}`} />
            ) : (
              <progress className="job-progress" aria-label={`Progress of ${label}`} />
            )}
            <button
              type="button"
              className="button"
              onClick={() => {
                slot.cancel();
                onStopped?.();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {showCancelled && <p className="hint">{cancelledText}</p>}
      {!showCancelled && (slot.phase === "failed" || slot.phase === "refused") && slot.message !== null && (
        <p role="alert" className="app-status app-status--unavailable" aria-describedby={detail === null ? undefined : ids.detail}>
          {slot.message}
          {rerun !== undefined && slot.phase === "failed" ? ` ${rerun}` : ""}
        </p>
      )}
      {!showCancelled && detail !== null && <FailureDetail detail={detail} labelId={ids.detailLabel} preId={ids.detail} />}
      {slot.phase === "done" &&
        (done !== undefined ? done : e !== null && <p className="hint">{`Done. Estimated ${formatSeconds(e.seconds_min)} to ${formatSeconds(e.seconds_max)}.`}</p>)}
    </div>
  );
}
