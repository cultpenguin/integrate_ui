import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  Colorbar,
  MapView,
  notInvertedJobSentence,
  notInvertedVolumeSentence,
  RegionPanel,
  type ExploreSummary,
  type MapArray,
  type NotInverted,
} from "../../viz";
import { leftOut, useNotInverted } from "../notInverted";
import { safeText } from "../format";
import { JOBS_DISABLED } from "../errors";
import AskInWords, { useLlmSettings, type LlmSettings } from "./AskInWords";
import Comparison from "./Comparison";
import QuestionFormView, { MetricFormView } from "./QuestionFormView";
import { formatArea, formatVolume, metricFormOf, questionFormOf } from "./question";
import { useDecision, type AreaMode, type DecisionApi, type RecordsApi } from "./useDecision";
import VolumeChart from "./VolumeChart";
import JobStatusView from "./JobStatusView";
import { DECISION_MAP_PURPOSE } from "./mapPurpose";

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

/** Under a step's result, only when the job left soundings out (design inversion-rejection §8). */
function LeftOut({ text }: { text: string | null }) {
  return text === null ? null : <p className="hint decision-not-inverted">{text}</p>;
}

const AREA_CHOICES: { mode: AreaMode; label: string }[] = [
  { mode: "whole", label: "The whole survey" },
  { mode: "coherent", label: "An area where a probability is high enough (a question, then click a starting point on the map)" },
  { mode: "lasso", label: "My lasso or box (drawn on the Explore map or on the probability map)" },
];

/** The probability map with the cut-off and the coherent area grown from the clicked sounding. */
function CoherentArea({
  d,
  headingRef,
  notInverted,
}: {
  d: DecisionApi;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** The POST's soundings not inverted in this run: hollow rings on the P map, never P = 0. */
  notInverted: NotInverted | null;
}) {
  const ids = { pmin: useId(), area: useId(), areaErr: useId(), unit: useId() };
  const result = d.query.status?.result;
  const geometry = d.geometry;
  const o = d.regionOptions;
  const rr = d.region.status?.region_result;
  const growing = d.region.phase === "estimating" || d.region.phase === "starting" || d.region.phase === "active";
  return (
    <div className="decision-area">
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
          {result !== null && result !== undefined && (
            <p className="decision-summary">
              {`${d.asked === null ? "" : `${safeText(d.asked.sentence, 400)}: `}mean probability ${Number(result.mean.toPrecision(3))}, ${result.n_above_half} of ${result.n - (result.n_not_inverted ?? 0)} soundings above 0.5, highest ${Number(result.max.toPrecision(3))}.`}
            </p>
          )}
          {result !== null && result !== undefined && <LeftOut text={leftOut(result.n_not_inverted, notInvertedJobSentence)} />}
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
          <p className="hint">Click a sounding on the map: the area grows from there through neighbours whose probability is at least the minimum. It follows each new click and each change of the minimum.</p>
          <MapView map={d.pMap} toolPurpose={DECISION_MAP_PURPOSE} outline={geometry === null ? null : { rings: geometry.rings }} marker={geometry?.marker ?? null} notInverted={notInverted} />
          <Colorbar meta={d.pMap.meta} notInverted={notInverted && { count: notInverted.count, swatch: "ring" }} />
          <RegionPanel map={d.pMap} notInverted={notInverted} />
        </>
      )}
    </div>
  );
}

function AreaStep({
  d,
  pHeading,
  notInverted,
  path,
  llm,
}: {
  d: DecisionApi;
  pHeading: RefObject<HTMLHeadingElement | null>;
  notInverted: NotInverted | null;
  path: string;
  llm: LlmSettings;
}) {
  const running = d.query.phase === "estimating" || d.query.phase === "confirm" || d.query.phase === "starting" || d.query.phase === "active";
  return (
    <section className="decision-step" aria-label="Step 1: area">
      <h4 className="inspection-subheading">Step 1 (optional): the area</h4>
      <fieldset className="region-mode">
        <legend>Sum the volume over</legend>
        {AREA_CHOICES.map((c) => (
          <label key={c.mode} className="check">
            <input type="radio" name="decision-area" checked={d.area === c.mode} onChange={() => d.setArea(c.mode)} />
            {c.label}
          </label>
        ))}
      </fieldset>
      {d.area === "coherent" && (
        <>
          <AskInWords
            path={path}
            models={d.models}
            llm={llm}
            target="question"
            onForm={(result, models) => {
              const form = questionFormOf(result, models);
              if (typeof form !== "string") d.setQuestionForm(form);
              return form;
            }}
          />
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
          {d.query.phase === "done" && <CoherentArea d={d} headingRef={pHeading} notInverted={notInverted} />}
        </>
      )}
      {d.area === "lasso" && (
        <p className={d.lassoBlocker === null ? "decision-summary" : "hint"}>
          {d.lassoBlocker ?? `Your lasso or box: ${d.lassoCount ?? 0} soundings on the map.`}
        </p>
      )}
    </section>
  );
}

function VolumeStep({ d, headingRef, path, llm }: { d: DecisionApi; headingRef: RefObject<HTMLHeadingElement | null>; path: string; llm: LlmSettings }) {
  const v = d.volume.status?.volume_result;
  const busy = d.volume.phase === "estimating" || d.volume.phase === "starting" || d.volume.phase === "active" || d.volume.phase === "confirm";
  const labels = ["5th percentile (low)", "50th percentile (median)", "95th percentile (high)"];
  const asked = d.volumeAsked;
  return (
    <section className="decision-step" aria-label="Step 2: volume">
      <h4 className="inspection-subheading">Step 2: the volume</h4>
      <AskInWords
        path={path}
        models={d.models}
        llm={llm}
        target="volume"
        onForm={(result, models) => {
          const form = metricFormOf(result, models);
          if (typeof form !== "string") d.setMetricForm(form);
          return form;
        }}
      />
      <MetricFormView models={d.models} form={d.metricForm} errors={d.metricErrors} sentence={`${d.metricSentence}, summed over the ${d.areaText}`} disabled={busy} onChange={d.updateMetric} />
      {d.volumeBlocker !== null && <p className="hint">{d.volumeBlocker}</p>}
      <button type="button" className="button button--primary" disabled={d.volumeBlocker !== null || busy} onClick={d.runVolume}>
        Compute the volume
      </button>
      <JobStatusView slot={d.volume} label="volume" />
      {d.volume.phase === "done" && v !== undefined && v !== null && (
        <div className="volume-result">
          <StepHeading headingRef={headingRef}>Volume</StepHeading>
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
          <RecordStep d={d} />
        </div>
      )}
    </section>
  );
}

function RecordStep({ d }: { d: DecisionApi }) {
  const [notes, setNotes] = useState("");
  const id = useId();
  return (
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
      <p className="hint">Compare areas, materials and posterior files side by side. The comparison lives in this browser tab only.</p>
      {d.recordError !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {d.recordError}
        </p>
      )}
    </div>
  );
}

/**
 * The decision view of a POST file (owner's design 2026-11-19, after the library's raw-material example): step 1
 * (optional) the area, step 2 the volume of one material in it as a bar chart, and the comparison of the session.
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
  const d = useDecision(path, summary, recordsApi, map);
  const llm = useLlmSettings();
  // From explore/summary of the same POST (design inversion-rejection §8).
  const ni = useNotInverted(summary, path);
  const pHeading = useRef<HTMLHeadingElement>(null);
  const vHeading = useRef<HTMLHeadingElement>(null);
  useFocusWhen(pHeading, d.pMap !== null);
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

  return (
    <section className="decision" aria-label="Decision">
      <h3 className="inspection-subheading">Decision</h3>
      {d.notice !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {d.notice}
        </p>
      )}
      <AreaStep d={d} pHeading={pHeading} notInverted={ni} path={path} llm={llm} />
      <VolumeStep d={d} headingRef={vHeading} path={path} llm={llm} />
      <Comparison recordsApi={d.recordsApi} />
    </section>
  );
}
