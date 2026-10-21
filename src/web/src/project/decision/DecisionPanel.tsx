import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Colorbar, MapView, RegionPanel, type ExploreSummary } from "../../viz";
import { safeText } from "../format";
import { JOBS_DISABLED } from "../errors";
import Comparison from "./Comparison";
import QuestionFormView from "./QuestionFormView";
import { formatArea, formatSeconds, formatVolume } from "./question";
import { useDecision, type DecisionApi, type RecordsApi } from "./useDecision";
import type { JobSlot } from "./useJobSlot";

/** Moves focus to `ref` when `when` turns true (after a step finishes), so keyboard and screen reader users follow the flow. */
function useFocusWhen(ref: RefObject<HTMLElement | null>, when: boolean): void {
  const before = useRef(false);
  useEffect(() => {
    if (when && !before.current) ref.current?.focus();
    before.current = when;
  }, [ref, when]);
}

function StepHeading({ headingRef, children }: { headingRef: RefObject<HTMLHeadingElement | null>; children: ReactNode }) {
  return (
    <h4 ref={headingRef} tabIndex={-1} className="inspection-subheading">
      {children}
    </h4>
  );
}

/** The estimate, the progress bar with Cancel, and the constant failure texts of one job. */
function JobStatusView({ slot, label, rerun }: { slot: JobSlot; label: string; rerun?: string }) {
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
            {`${e.n_soundings} soundings, ${e.n_post} realizations each: this can take ${formatSeconds(e.seconds_min)} to ${formatSeconds(e.seconds_max)}.`}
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

function ProbabilityStep({ d, headingRef }: { d: DecisionApi; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const result = d.query.status?.result;
  const geometry = d.geometry;
  return (
    <section className="decision-step" aria-label="Probability map">
      <StepHeading headingRef={headingRef}>Probability map</StepHeading>
      {d.mapError !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {d.mapError}
        </p>
      )}
      {d.pMap === null && d.mapError === null && (
        <p role="status" aria-live="polite" className="hint">
          Loading the probability map...
        </p>
      )}
      {d.pMap !== null && (
        <>
          <p className="hint">Click a sounding on the map to focus it: it can be the seed of the coherent area. Lasso and Box work here as well.</p>
          <MapView map={d.pMap} outline={geometry === null ? null : { rings: geometry.rings }} marker={geometry?.marker ?? null} />
          <Colorbar meta={d.pMap.meta} />
          {result !== null && result !== undefined && (
            <p className="decision-summary">
              {`${d.asked === null ? "" : `${safeText(d.asked.sentence, 400)}: `}mean probability ${Number(result.mean.toPrecision(3))}, ${result.n_above_half} of ${result.n} soundings above 0.5, highest ${Number(result.max.toPrecision(3))}.`}
            </p>
          )}
          <RegionPanel map={d.pMap} />
        </>
      )}
    </section>
  );
}

function RegionStep({ d, headingRef }: { d: DecisionApi; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const ids = { seed: useId(), pmin: useId(), area: useId(), unit: useId() };
  const o = d.regionOptions;
  const rr = d.region.status?.region_result;
  const busy = d.region.phase === "estimating" || d.region.phase === "starting" || d.region.phase === "active" || d.region.phase === "confirm";
  return (
    <section className="decision-step" aria-label="Region">
      <StepHeading headingRef={headingRef}>Region</StepHeading>
      <fieldset className="region-mode">
        <legend>Which soundings?</legend>
        <label className="check">
          <input type="radio" name="region-mode" checked={o.mode === "coherent"} onChange={() => d.setRegionOptions({ mode: "coherent" })} />
          Coherent area around a seed (probability at least the cut-off)
        </label>
        <label className="check">
          <input type="radio" name="region-mode" checked={o.mode === "lasso"} onChange={() => d.setRegionOptions({ mode: "lasso" })} />
          My lasso or box region
        </label>
      </fieldset>

      {o.mode === "coherent" ? (
        <div className="region-controls">
          <fieldset className="region-seed">
            <legend>Seed</legend>
            <label className="check">
              <input type="radio" name="region-seed" checked={o.seed === "click"} onChange={() => d.setRegionOptions({ seed: "click" })} />
              {d.focus === null ? "The sounding I click on the map" : `The clicked sounding (#${d.focus})`}
            </label>
            <label className="check">
              <input type="radio" name="region-seed" checked={o.seed === "max"} onChange={() => d.setRegionOptions({ seed: "max" })} />
              The sounding of highest probability
            </label>
          </fieldset>
          <div className="field field--row">
            <label htmlFor={ids.pmin}>Minimum probability (cut-off)</label>
            <input
              id={ids.pmin}
              type="range"
              min={0.05}
              max={1}
              step={0.05}
              value={o.pMin}
              onChange={(e) => d.setRegionOptions({ pMin: Number(e.target.value) })}
              aria-valuetext={`${o.pMin.toFixed(2)}`}
            />
            <output htmlFor={ids.pmin}>{o.pMin.toFixed(2)}</output>
          </div>
          <div className="field field--row">
            <label htmlFor={ids.area}>Maximum area (optional)</label>
            <input id={ids.area} type="text" inputMode="decimal" value={o.maxArea} onChange={(e) => d.setRegionOptions({ maxArea: e.target.value })} placeholder="no limit" />
            <label htmlFor={ids.unit} className="visually-hidden">
              Unit of the maximum area
            </label>
            <select id={ids.unit} value={o.unit} onChange={(e) => d.setRegionOptions({ unit: e.target.value === "km2" ? "km2" : "ha" })}>
              <option value="ha">ha</option>
              <option value="km2">km²</option>
            </select>
          </div>
          {d.regionBlocker !== null && <p className="hint">{d.regionBlocker}</p>}
          <button type="button" className="button button--primary" disabled={d.regionBlocker !== null || busy} onClick={d.runRegion}>
            Find the coherent area
          </button>
          <JobStatusView slot={d.region} label="coherent area" />
          {d.geometryError !== null && (
            <p role="alert" className="app-status app-status--unavailable">
              {d.geometryError}
            </p>
          )}
          {d.region.phase === "done" && rr !== undefined && rr !== null && (
            <div className="decision-summary" role="group" aria-label="Coherent area">
              <p>
                {`Coherent area: ${rr.n} soundings, ${formatArea(rr.area_m2)}, seed sounding #${rr.seed}, cut-off ${rr.p_min}.${rr.n_edge_dropped > 0 ? ` ${rr.n_edge_dropped} soundings at the edge of the survey were left out by the library.` : ""}`}
              </p>
              {rr.n <= 1 && <p className="hint">No area reaches this probability: lower the cut-off.</p>}
            </div>
          )}
        </div>
      ) : (
        <div className="region-controls">
          {d.regionBlocker === null ? (
            <p className="decision-summary">Your lasso or box region on the map is used as it is.</p>
          ) : (
            <p className="hint">{d.regionBlocker}</p>
          )}
        </div>
      )}
    </section>
  );
}

function VolumeStep({ d, headingRef }: { d: DecisionApi; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const v = d.volume.status?.volume_result;
  const busy = d.volume.phase === "estimating" || d.volume.phase === "starting" || d.volume.phase === "active" || d.volume.phase === "confirm";
  const labels = ["5th percentile (low)", "50th percentile (median)", "95th percentile (high)"];
  return (
    <section className="decision-step" aria-label="Volume">
      <StepHeading headingRef={headingRef}>Volume</StepHeading>
      <p>
        <span className="hint">Volume of: </span>
        <strong>{`${safeText(d.asked?.metricSentence ?? "", 400)} in the region`}</strong>
      </p>
      {d.volumeBlocker !== null && d.volumeBlocker !== d.regionBlocker && <p className="hint">{d.volumeBlocker}</p>}
      <button type="button" className="button button--primary" disabled={d.volumeBlocker !== null || busy} onClick={d.runVolume}>
        Run volume
      </button>
      <JobStatusView slot={d.volume} label="volume" />
      {d.volume.phase === "done" && v !== undefined && v !== null && (
        <div className="volume-result">
          <table className="data-table">
            <caption>{`Volume of the target material in the region (${v.n_in_region} soundings, ${formatArea(v.area_m2)})`}</caption>
            <thead>
              <tr>
                <th scope="col">Estimate</th>
                <th scope="col">Volume</th>
                <th scope="col">Mean thickness</th>
              </tr>
            </thead>
            <tbody>
              {v.percentiles.map((p, i) => (
                <tr key={p}>
                  <th scope="row">{labels[i] ?? `${p}th percentile`}</th>
                  <td>{formatVolume(v.volumes_m3[i] ?? Number.NaN)}</td>
                  <td>{v.mean_thickness_m[i] === null || v.mean_thickness_m[i] === undefined ? "-" : `${Number((v.mean_thickness_m[i] as number).toPrecision(3))} m`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">
            The range is the 5th to 95th percentile of the posterior realizations. The mean thickness is the volume divided by the area.
            Soundings at the edge of the survey are excluded by the library.
            {v.n_nan > 0 ? ` ${v.n_nan} values in the region had no result and count as zero.` : ""}
          </p>
        </div>
      )}
    </section>
  );
}

function RecordStep({ d }: { d: DecisionApi }) {
  const [notes, setNotes] = useState("");
  const id = useId();
  return (
    <section className="decision-step" aria-label="Record">
      <h4 className="inspection-subheading">Record</h4>
      <div className="field">
        <label htmlFor={id}>Notes (optional)</label>
        <textarea id={id} rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <div className="button-row">
        <button type="button" className="button button--primary" disabled={d.recordStatus === "saving"} onClick={() => d.saveRecord(notes)}>
          Save to comparison
        </button>
        <span role="status" aria-live="polite" className="hint">
          {d.recordStatus === "saved" ? "Saved to the comparison below." : ""}
        </span>
      </div>
      <p className="hint">The comparison lives in this browser tab only: nothing is saved in your project or on the server.</p>
      {d.recordError !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {d.recordError}
        </p>
      )}
    </section>
  );
}

/** The decision view of a POST file: question, probability map, region, volume and comparison (R75-R80). */
export default function DecisionPanel({ path, summary, recordsApi }: { path: string; summary: ExploreSummary | null; recordsApi: RecordsApi }) {
  const d = useDecision(path, summary, recordsApi);
  const pHeading = useRef<HTMLHeadingElement>(null);
  const rHeading = useRef<HTMLHeadingElement>(null);
  const vHeading = useRef<HTMLHeadingElement>(null);
  useFocusWhen(pHeading, d.pMap !== null);
  useFocusWhen(rHeading, d.region.phase === "done");
  useFocusWhen(vHeading, d.volume.phase === "done");

  if (d.query.disabled || d.region.disabled || d.volume.disabled) {
    return (
      <section className="decision" aria-label="Decision">
        <p role="status" className="app-status">
          {JOBS_DISABLED}
        </p>
      </section>
    );
  }
  if (summary === null) {
    return (
      <section className="decision" aria-label="Decision">
        <p role="status" className="hint">
          Loading the posterior summary...
        </p>
      </section>
    );
  }
  if (d.models.length === 0) {
    return (
      <section className="decision" aria-label="Decision">
        <p className="app-status">This file has no posterior statistics for any model, so there is nothing to ask a question about.</p>
      </section>
    );
  }

  const running = d.query.phase === "estimating" || d.query.phase === "confirm" || d.query.phase === "starting" || d.query.phase === "active";
  return (
    <section className="decision" aria-label="Decision">
      <h3 className="inspection-subheading">Decision</h3>
      {d.notice !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {d.notice}
        </p>
      )}
      <section className="decision-step" aria-label="Question">
        <h4 className="inspection-subheading">Question</h4>
        <QuestionFormView
          models={d.models}
          form={d.form}
          errors={d.errors}
          sentence={d.sentence}
          disabled={running}
          onChange={d.updateConstraint}
          onAdd={d.addConstraint}
          onRemove={d.removeConstraint}
        />
        {!d.valid && <p className="hint">Fix the marked fields to run the question.</p>}
        <button type="button" className="button button--primary" disabled={!d.valid || running} onClick={d.run}>
          Run the question
        </button>
        <JobStatusView slot={d.query} label="probability" rerun="Change the question and run it again." />
      </section>

      {d.query.phase === "done" && <ProbabilityStep d={d} headingRef={pHeading} />}
      {d.query.phase === "done" && d.pMap !== null && <RegionStep d={d} headingRef={rHeading} />}
      {d.query.phase === "done" && d.pMap !== null && <VolumeStep d={d} headingRef={vHeading} />}
      {d.query.phase === "done" && d.pMap !== null && <RecordStep d={d} />}
      <Comparison recordsApi={d.recordsApi} />
    </section>
  );
}
