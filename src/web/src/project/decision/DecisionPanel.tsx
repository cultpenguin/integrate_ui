// The Ask tab of a POST file (ADR-0018, docs/design/ask.md; the module id stays `decision`). The question box and its
// answer (`AskPanel`) come first; the former Decision steps follow, folded, as Next steps that start from the answer:
// restrict to an area, estimate the volume, comparison and export, and the hand-built question.
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { notInvertedJobSentence, notInvertedVolumeSentence, RegionPanel, type ExploreSummary, type MapArray } from "../../viz";
import { leftOut, useNotInverted } from "../notInverted";
import { safeText } from "../format";
import { JOBS_DISABLED } from "../errors";
import AskPanel from "../ask/AskPanel";
import { usePersistentFold } from "../ask/folds";
import { CANCELLED_EVALUATING, useAsk, type AskApi } from "../ask/useAsk";
import Comparison from "./Comparison";
import QuestionFormView, { MetricFormView } from "./QuestionFormView";
import { formatArea, formatVolume } from "./question";
import { NEEDS_PROBABILITY, useDecision, type AreaMode, type DecisionApi, type RecordsApi } from "./useDecision";
import VolumeChart from "./VolumeChart";
import JobStatusView from "./JobStatusView";

export const NEXT_STEPS = "Next steps: an area, the volume, a comparison, or edit the question by hand";

/** Moves focus to `ref` when `when` turns true (after a step finishes), so keyboard and screen reader users follow the flow. */
function useFocusWhen(ref: RefObject<HTMLElement | null>, when: boolean): void {
  const before = useRef(false);
  useEffect(() => {
    if (when && !before.current) ref.current?.focus();
    before.current = when;
  }, [ref, when]);
}

/** Under a step's result, only when the job left soundings out (design inversion-rejection §8). */
function LeftOut({ text }: { text: string | null }) {
  return text === null ? null : <p className="hint decision-not-inverted">{text}</p>;
}

const AREA_CHOICES: { mode: AreaMode; label: string }[] = [
  { mode: "whole", label: "The whole survey" },
  { mode: "coherent", label: "An area where the probability is high enough (click a starting point on the answer map)" },
  { mode: "lasso", label: "My lasso or box (drawn on the Explore map or on the answer map)" },
];

/** The cut-off, the maximum area and the coherent area grown from the sounding clicked on the answer map. */
function CoherentArea({ d }: { d: DecisionApi }) {
  const ids = { pmin: useId(), area: useId(), areaErr: useId(), unit: useId() };
  const o = d.regionOptions;
  const rr = d.region.status?.region_result;
  const growing = d.region.phase === "estimating" || d.region.phase === "starting" || d.region.phase === "active";
  return (
    <div className="decision-area">
      <div className="region-controls">
        <div className="field field--row">
          <label htmlFor={ids.pmin}>Minimum probability</label>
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
          <label htmlFor={ids.area}>Maximum area (optional)</label>
          <input
            id={ids.area}
            type="text"
            inputMode="decimal"
            value={o.maxArea}
            onChange={(e) => d.setRegionOptions({ maxArea: e.target.value })}
            placeholder="no limit"
            aria-invalid={d.maxAreaError !== null}
            aria-describedby={d.maxAreaError === null ? undefined : ids.areaErr}
          />
          <label htmlFor={ids.unit} className="visually-hidden">
            Unit of the maximum area
          </label>
          <select id={ids.unit} value={o.unit} onChange={(e) => d.setRegionOptions({ unit: e.target.value === "km2" ? "km2" : "ha" })}>
            <option value="ha">ha</option>
            <option value="km2">km²</option>
          </select>
          {d.maxAreaError !== null && (
            <span id={ids.areaErr} role="alert" className="field-error">
              {d.maxAreaError}
            </span>
          )}
        </div>
        <p role="status" aria-live="polite" className="decision-summary">
          {growing
            ? "Growing the coherent area..."
            : d.region.phase === "done" && rr !== undefined && rr !== null
              ? `Coherent area: ${rr.n} soundings, ${formatArea(rr.area_m2)}, from sounding #${rr.seed}, probability at least ${rr.p_min}.${rr.n_edge_dropped > 0 ? ` ${rr.n_edge_dropped} soundings at the edge of the survey were left out by the library.` : ""}${rr.n <= 1 ? " No neighbour reaches this probability: lower it or click elsewhere." : ""}`
              : d.regionBlocker === d.maxAreaError
                ? ""
                : (d.regionBlocker ?? "")}
        </p>
        {d.region.phase !== "done" && !growing && <JobStatusView slot={d.region} label="coherent area" />}
        {d.region.phase === "done" && rr !== undefined && rr !== null && <LeftOut text={leftOut(rr.n_not_inverted, notInvertedJobSentence)} />}
        {d.geometryError !== null && (
          <p role="alert" className="app-status app-status--unavailable">
            {d.geometryError}
          </p>
        )}
      </div>
      <p className="hint">Click a sounding on the answer map above: the area grows from there through neighbours whose probability is at least the minimum.</p>
    </div>
  );
}

function AreaPart({ d, notInverted }: { d: DecisionApi; notInverted: Parameters<typeof RegionPanel>[0]["notInverted"] }) {
  return (
    <section className="decision-step" aria-label="Restrict to an area">
      <h4 className="inspection-subheading">Restrict to an area</h4>
      <fieldset className="region-mode">
        <legend>Sum the volume over</legend>
        {AREA_CHOICES.map((c) => (
          <label key={c.mode} className="check">
            <input type="radio" name="decision-area" checked={d.area === c.mode} disabled={c.mode === "coherent" && !d.canGrow} onChange={() => d.setArea(c.mode)} />
            {c.label}
          </label>
        ))}
        {!d.canGrow && <p className="hint">{NEEDS_PROBABILITY}</p>}
      </fieldset>
      {d.area === "coherent" && d.canGrow && <CoherentArea d={d} />}
      {d.area === "coherent" && d.pMap !== null && <RegionPanel map={d.pMap} notInverted={notInverted} />}
      {d.area === "lasso" && (
        <p className={d.lassoBlocker === null ? "decision-summary" : "hint"}>{d.lassoBlocker ?? `Your lasso or box: ${d.lassoCount ?? 0} soundings on the map.`}</p>
      )}
    </section>
  );
}

function VolumePart({ d, headingRef }: { d: DecisionApi; headingRef: RefObject<HTMLHeadingElement | null> }) {
  const [changing, setChanging] = useState(false);
  const v = d.volume.status?.volume_result;
  const busy = d.volume.phase === "estimating" || d.volume.phase === "starting" || d.volume.phase === "active" || d.volume.phase === "confirm";
  const labels = ["5th percentile (low)", "50th percentile (median)", "95th percentile (high)"];
  const asked = d.volumeAsked;
  const sentence = `${d.metricSentence}, summed over the ${d.areaText}`;
  return (
    <section className="decision-step" aria-label="Estimate the volume">
      <h4 className="inspection-subheading">Estimate the volume</h4>
      {changing ? (
        <MetricFormView
          models={d.models}
          form={d.metricForm}
          errors={d.metricErrors}
          sentence={sentence}
          disabled={busy}
          onChange={(patch) => d.updateMetric(patch)}
        />
      ) : (
        <p className="decision-summary">{sentence}</p>
      )}
      {!changing && (
        <div className="button-row">
          <button type="button" className="button" onClick={() => setChanging(true)}>
            Change what is summed
          </button>
        </div>
      )}
      {d.volumeBlocker !== null && <p className="hint">{d.volumeBlocker}</p>}
      <button type="button" className="button button--primary" disabled={d.volumeBlocker !== null || busy} onClick={d.runVolume}>
        Compute the volume
      </button>
      <JobStatusView slot={d.volume} label="volume" />
      {d.volume.phase === "done" && v !== undefined && v !== null && (
        <div className="volume-result">
          <h4 ref={headingRef} tabIndex={-1} className="inspection-subheading">
            Volume
          </h4>
          {asked !== null && (
            <p>
              <span className="hint">Volume of the </span>
              <strong>{`${safeText(asked.sentence, 400)}, ${asked.area}`}</strong>
            </p>
          )}
          <VolumeChart
            label={`Volume, ${v.n_in_region} soundings: median ${formatVolume(v.volumes_m3[1] ?? Number.NaN)}, 5th to 95th percentile ${formatVolume(v.volumes_m3[0] ?? Number.NaN)} to ${formatVolume(v.volumes_m3[2] ?? Number.NaN)}`}
            bars={[{ key: "current", label: "This result", title: asked?.sentence ?? "Volume", p5: v.volumes_m3[0] ?? Number.NaN, p50: v.volumes_m3[1] ?? Number.NaN, p95: v.volumes_m3[2] ?? Number.NaN, current: true }]}
          />
          <table className="data-table">
            <caption>{`Volume in the area (${v.n_in_region} soundings, ${formatArea(v.area_m2)})`}</caption>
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
            The range is the 5th to 95th percentile of the posterior realizations, summed sounding by sounding over the area. The mean thickness is the
            volume divided by the area. Soundings at the edge of the survey are excluded by the library.
            {v.n_nan > 0 ? ` ${v.n_nan} values in the area had no result and count as zero.` : ""}
          </p>
          <LeftOut text={leftOut(v.n_not_inverted, notInvertedVolumeSentence)} />
        </div>
      )}
    </section>
  );
}

function RecordPart({ d }: { d: DecisionApi }) {
  const [notes, setNotes] = useState("");
  const id = useId();
  const ready = d.volume.phase === "done" && d.volume.status?.volume_result != null;
  return (
    <section className="decision-step" aria-label="Comparison and export">
      <h4 className="inspection-subheading">Comparison and export</h4>
      {ready ? (
        <div className="decision-record" role="group" aria-label="Add to the comparison">
          <div className="field">
            <label htmlFor={id}>Notes (optional)</label>
            <textarea id={id} rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="button-row">
            <button type="button" className="button" disabled={d.recordStatus === "saving" || d.recordStatus === "saved"} onClick={() => d.saveRecord(notes)}>
              Add to the comparison
            </button>
            <span role="status" aria-live="polite" className="hint">
              {d.recordStatus === "saved" ? "Added to the comparison below." : ""}
            </span>
          </div>
          {d.recordError !== null && (
            <p role="alert" className="app-status app-status--unavailable">
              {d.recordError}
            </p>
          )}
        </div>
      ) : (
        <p className="hint">Compute a volume first, then add it to the comparison.</p>
      )}
      <p className="hint">Compare areas, materials and posterior files side by side. The comparison lives in this browser tab only.</p>
      <Comparison recordsApi={d.recordsApi} />
    </section>
  );
}

function HandPart({ d, ask }: { d: DecisionApi; ask: AskApi }) {
  const e = ask.evaluate;
  const running = e.phase === "estimating" || e.phase === "confirm" || e.phase === "starting" || e.phase === "active" || ask.translate.phase === "active";
  return (
    <section className="decision-step" aria-label="Edit the question by hand">
      <h4 className="inspection-subheading">Edit the question by hand</h4>
      <p className="hint">Build a probability question without the AI model. Its answer replaces the answer above. Percentile questions have no form yet: edit the Query JSON instead.</p>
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
      {ask.lastRun === "hand" && <JobStatusView slot={e} label="probability" rerun="Change the question and run it again." cancelledText={CANCELLED_EVALUATING} done={null} />}
    </section>
  );
}

function NextSteps({ d, ask, notInverted, vHeading }: { d: DecisionApi; ask: AskApi; notInverted: Parameters<typeof RegionPanel>[0]["notInverted"]; vHeading: RefObject<HTMLHeadingElement | null> }) {
  const [open, setOpen] = usePersistentFold("next");
  return (
    <details className="ask-fold ask-next" open={open} onToggle={(e) => e.currentTarget.open !== open && setOpen(e.currentTarget.open)}>
      <summary>{NEXT_STEPS}</summary>
      <div className="ask-fold-body">
        <AreaPart d={d} notInverted={notInverted} />
        <VolumePart d={d} headingRef={vHeading} />
        <RecordPart d={d} />
        <HandPart d={d} ask={ask} />
      </div>
    </details>
  );
}

/**
 * The Ask tab of a POST file: a question in words, a probabilistic answer, and Next steps from that answer (ADR-0018).
 */
export default function DecisionPanel({
  path,
  summary,
  recordsApi,
  map = null,
}: {
  path: string;
  summary: ExploreSummary | null;
  recordsApi: RecordsApi;
  /** The Explore map of the same file: a lasso drawn there is a mask over its points. */
  map?: MapArray | null;
}) {
  const ask = useAsk(path);
  const d = useDecision(path, summary, recordsApi, map, { answer: ask.answer, map: ask.map, runHand: ask.runHand, expire: ask.expire });
  // From explore/summary of the same POST (design inversion-rejection §8).
  const ni = useNotInverted(summary, path);
  const vHeading = useRef<HTMLHeadingElement>(null);
  useFocusWhen(vHeading, d.volume.phase === "done");

  // A percentile answer cannot grow a coherent area: back to the whole survey.
  const { area, canGrow, setArea } = d;
  useEffect(() => {
    if (area === "coherent" && !canGrow) setArea("whole");
  }, [area, canGrow, setArea]);

  if (ask.translate.disabled || ask.evaluate.disabled || d.region.disabled || d.volume.disabled) {
    return (
      <section className="decision" aria-label="Ask">
        <p role="status" className="app-status">
          {JOBS_DISABLED}
        </p>
      </section>
    );
  }
  if (summary === null) {
    return (
      <section className="decision" aria-label="Ask">
        <p role="status" className="hint">
          Loading the posterior summary...
        </p>
      </section>
    );
  }
  if (d.models.length === 0) {
    return (
      <section className="decision" aria-label="Ask">
        <p className="app-status">This file has no posterior statistics for any model, so there is nothing to ask a question about.</p>
      </section>
    );
  }

  const coherent = d.area === "coherent" && d.geometry !== null;
  return (
    <section className="decision" aria-label="Ask">
      <h3 className="inspection-subheading">Ask</h3>
      {d.notice !== null && ask.notice === null && (
        <p role="alert" className="app-status app-status--unavailable">
          {d.notice}
        </p>
      )}
      <AskPanel path={path} summary={summary} ask={ask} notInverted={ni} outline={coherent ? { rings: d.geometry?.rings ?? [] } : null} marker={coherent ? (d.geometry?.marker ?? null) : null}>
        <NextSteps d={d} ask={ask} notInverted={ni} vHeading={vHeading} />
      </AskPanel>
    </section>
  );
}
