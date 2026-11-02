import { formatSeconds } from "./question";
import type { JobEstimate, JobSlot } from "./useJobSlot";

/** The estimate, the progress bar with Cancel, and the constant failure texts of one job. */
export default function JobStatusView({
  slot,
  label,
  rerun,
  confirmText,
}: {
  slot: JobSlot;
  label: string;
  rerun?: string;
  /** The cost sentence of the confirm step (default: soundings and realizations of a question). */
  confirmText?: (estimate: JobEstimate) => string;
}) {
  const e = slot.estimate;
  const p = slot.status?.progress;
  const state = slot.status?.state;
  return (
    <div className="job-status">
      {slot.phase === "estimating" && (
        <p role="status" aria-live="polite" className="hint">
          Estimating the cost...
        </p>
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
            <button type="button" className="button" onClick={slot.reset}>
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
            <button type="button" className="button" onClick={slot.cancel}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {(slot.phase === "failed" || slot.phase === "refused") && slot.message !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {slot.message}
          {rerun !== undefined && slot.phase === "failed" ? ` ${rerun}` : ""}
        </p>
      )}
      {slot.phase === "done" && e !== null && (
        <p className="hint">{`Done. Estimated ${formatSeconds(e.seconds_min)} to ${formatSeconds(e.seconds_max)}.`}</p>
      )}
    </div>
  );
}
