import { useEffect, useId, useRef } from "react";
import PythonFold from "../../ui/PythonFold";
import { safeText } from "../format";
import { aboutTime, CANCEL_HINT, gb, OFFER_TEXT } from "./texts";
import { useDemoDownload, type DemoDownloadResult } from "./useDemoDownload";

interface Props {
  /** A project is open: the folder is project-relative. */
  hasProject: boolean;
  /** The download finished: the caller rescans (project) or opens the folder (no project), then selects the POST file. */
  onDone: (result: DemoDownloadResult) => void;
}

/** The focused element is gone (its button was replaced): focus is on the page body, or nowhere. */
function focusLost(): boolean {
  const active = globalThis.document?.activeElement ?? null;
  return active === null || active === globalThis.document.body;
}

/**
 * The offer to download the DAUGAARD demo data set; nothing at all when the server does not offer it or after
 * "Not now". One click: the button carries the size, the estimate runs and the download starts unless it refuses.
 */
export default function DemoOffer({ hasProject, onDone }: Props) {
  const d = useDemoDownload(hasProject, onDone);
  const folderId = useId();
  const { info, slot, estimate } = d;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const runningPhase = slot.phase === "starting" || slot.phase === "active";
  const refusedPhase = slot.phase === "confirm";
  // The clicked button goes away while the estimate runs: give keyboard focus to the control that replaces it.
  useEffect(() => {
    const target = runningPhase ? cancelRef.current : refusedPhase ? backRef.current : null;
    if (target !== null && focusLost()) target.focus();
  }, [runningPhase, refusedPhase]);
  if (info === null || !info.download_enabled || d.dismissed || d.folder === null) return null;
  const caseInfo = info.cases[0];
  const size = caseInfo === undefined ? "" : ` — ${gb(caseInfo.total_bytes)} from ${safeText(caseInfo.source)}`;
  const buttonLabel = caseInfo === undefined ? "Download demo" : `Download demo (${gb(caseInfo.total_bytes)})`;
  const phase = slot.phase;
  const idle = phase === "idle" || phase === "refused" || phase === "failed" || phase === "expired";
  const progress = slot.status?.progress;
  const label = progress?.label ?? "Starting the download...";
  const time = aboutTime(slot.estimate?.seconds_min, slot.estimate?.seconds_max);
  const refusedDisk = estimate?.refused === "disk";
  const saveTo = (
    <>
      Save to <code>{safeText(d.folder, 300)}</code>.
    </>
  );
  const detail = phase === "failed" && slot.status?.error_detail ? safeText(slot.status.error_detail, 600) : null;
  return (
    <section className="demo-offer" aria-label="Demo data set">
      {(idle || phase === "estimating") && (
        <p>
          {OFFER_TEXT}
          {size}.
        </p>
      )}
      {(idle || phase === "estimating") && (
        <div className="field">
          <label htmlFor={folderId}>Save to</label>
          <input
            id={folderId}
            type="text"
            value={d.folder}
            disabled={phase === "estimating"}
            onChange={(e) => d.setFolder(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      )}
      {phase === "confirm" && estimate !== null && (
        <div className="demo-offer-estimate">
          <p>
            {saveTo} {safeText(estimate.note, 600)}
          </p>
          {refusedDisk && (
            <p role="alert" className="app-status app-status--unavailable">
              Not enough free disk space:{estimate.free_disk_bytes !== null && ` ${gb(estimate.free_disk_bytes)} free,`} {gb(estimate.needed_disk_bytes)} needed.
            </p>
          )}
        </div>
      )}
      {(phase === "starting" || phase === "active") && (
        <div className="demo-offer-run">
          <p>
            {saveTo}
            {time !== null && ` The download takes ${time}.`}
          </p>
          <p role="status">{safeText(label, 300)}</p>
          <div className="button-row">
            {progress !== undefined && !progress.indeterminate ? (
              <progress className="job-progress" max={progress.total} value={progress.done} aria-label="Files downloaded" />
            ) : (
              <progress className="job-progress" aria-label="Files downloaded" />
            )}
            <button ref={cancelRef} type="button" className="button" onClick={slot.cancel}>
              Cancel
            </button>
          </div>
          <p className="hint">{CANCEL_HINT}</p>
        </div>
      )}
      {phase === "done" && <p>Download finished. Opening the posterior...</p>}
      <div aria-live="polite">
        {phase === "estimating" && <p role="status">Checking disk space and time...</p>}
        {(phase === "refused" || phase === "expired" || phase === "failed") && slot.message !== null && (
          <p role="alert" className="app-status app-status--unavailable">
            {slot.message}
          </p>
        )}
        {detail !== null && <p className="hint">{detail}</p>}
      </div>
      <div className="button-row">
        {idle && (
          <>
            <button type="button" className="button button--primary" disabled={!d.canBegin} onClick={d.begin}>
              {buttonLabel}
            </button>
            <button type="button" className="button" onClick={d.dismiss}>
              Not now
            </button>
          </>
        )}
        {phase === "confirm" && (
          <button ref={backRef} type="button" className="button" onClick={slot.reset}>
            Back
          </button>
        )}
      </div>
      {slot.status !== null && slot.status.library_calls.length > 0 && (
        <PythonFold code={slot.status.library_calls.join("\n")} subject="the demo download" />
      )}
    </section>
  );
}
