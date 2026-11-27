// The answer (docs/design/ask.md §4): a heading, the headline and the second line (every number from the server), the
// soundings left out, for a percentile answer the P5 | P50 | P95 switch, and the map with its colour bar and caption.
import { useId, type RefObject } from "react";
import { AnswerMap, notInvertedJobSentence, percentileColourbarTitle, type NotInverted } from "../../viz";
import { leftOut } from "../notInverted";
import { safeText } from "../format";
import type { SummaryModel } from "../decision/question";
import { ASK_MAP_PURPOSE } from "./mapPurpose";
import type { Answer, AskApi, PercentileResult } from "./useAsk";

const count = (n: number): string => n.toLocaleString("en-US");
const two = (v: number): string => v.toFixed(2);
const one = (v: number): string => v.toFixed(1);
const DEFAULT_LABELS: Record<number, string> = { 5: "P5 (low)", 50: "P50 (middle)", 95: "P95 (high)" };

export function percentileLabel(p: number): string {
  return DEFAULT_LABELS[p] ?? `P${p}`;
}

export function answerHeading(answer: Answer, previous: boolean): string {
  if (previous) return "Answer (to the previous question)";
  switch (answer.origin.kind) {
    case "edited":
      return "Answer (from your edited JSON)";
    case "loaded":
      return `Answer (from ${safeText(answer.origin.name, 120)})`;
    case "hand":
      return "Answer (from the question built by hand)";
    case "ai":
      return "Answer";
  }
}

interface Texts {
  headline: string;
  second: string | null;
  leftOut: string | null;
}

function probabilityTexts(answer: Answer): Texts {
  const r = answer.status.result;
  if (r === null || r === undefined) return { headline: "", second: null, leftOut: null };
  const inverted = r.n - (r.n_not_inverted ?? 0);
  const headline = `Mean probability ${two(r.mean)} · ${count(inverted)} soundings`;
  const second = r.max <= 0 ? "No realization at any sounding matches the question." : `${count(r.n_above_half)} soundings above 0.5, highest ${two(r.max)}.`;
  return { headline, second, leftOut: leftOut(r.n_not_inverted, notInvertedJobSentence) };
}

function percentileTexts(answer: Answer, pr: PercentileResult, p: number, models: readonly SummaryModel[]): Texts {
  const unit = pr.unit === null || pr.unit === undefined || pr.unit === "" ? "" : pr.unit;
  const withUnit = (v: string): string => (unit === "" ? v : `${v} ${unit}`);
  const inverted = pr.n - (pr.n_not_inverted ?? 0);
  const s = pr.stats.find((x) => x.percentile === p);
  const im = answer.metric?.im;
  const model = models.find((m) => m.index === im);
  const name = model === undefined ? (im === undefined ? "the value" : `M${im}`) : model.name === null || model.name === "" ? `M${model.index}` : safeText(model.name, 60);
  const what = pr.quantity === "thickness" ? `P${p} thickness` : `P${p} of ${name}`;
  const median = s?.median === null || s?.median === undefined ? "no value" : withUnit(one(s.median));
  const headline = `${what}: median ${median} · ${count(inverted)} soundings`;
  const values = pr.stats.flatMap((x) => [x.min, x.max]).filter((v): v is number => v !== null);
  const same = values.length > 0 && values.every((v) => v === values[0]);
  const isDefault = pr.percentiles.length === 3 && pr.percentiles[0] === 5 && pr.percentiles[1] === 50 && pr.percentiles[2] === 95;
  const second = same
    ? `Every sounding has the same value (${withUnit(String(values[0]))}), so the map has one colour.`
    : isDefault
      ? "At each sounding, P50 is the middle of the posterior; P5 and P95 bracket 90 % of it. The colour scale is the same for P5, P50 and P95."
      : `At each sounding, P${p} is the value that ${p} % of the posterior lies below. The colour scale is the same for every percentile.`;
  return { headline, second, leftOut: leftOut(pr.n_not_inverted, notInvertedJobSentence) };
}

export default function AskAnswer({
  ask,
  models,
  notInverted,
  headingRef,
  outline,
  marker,
}: {
  ask: AskApi;
  models: readonly SummaryModel[];
  notInverted: NotInverted | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
  outline: { rings: number[][][] } | null;
  marker: { x: number; y: number } | null;
}) {
  const name = useId();
  const answer = ask.answer;
  if (answer === null) return null;
  const pr = answer.status.percentile_result ?? null;
  const p = ask.percentile;
  const texts = answer.type === "percentile" && pr !== null && p !== null ? percentileTexts(answer, pr, p, models) : probabilityTexts(answer);
  return (
    <section className="ask-answer" aria-label="Answer">
      <h4 ref={headingRef} tabIndex={-1} className="inspection-subheading">
        {answerHeading(answer, ask.previous)}
      </h4>
      <p role="status" aria-live="polite" className="ask-headline">
        {texts.headline}
      </p>
      {texts.second !== null && <p className="hint">{texts.second}</p>}
      {texts.leftOut !== null && <p className="hint decision-not-inverted">{texts.leftOut}</p>}
      {answer.type === "percentile" && pr !== null && (
        <fieldset className="ask-switch">
          <legend>Shown on the map</legend>
          {pr.percentiles.map((value) => (
            <label key={value} className="ask-switch-option">
              <input type="radio" name={name} checked={p === value} onChange={() => ask.setPercentile(value)} />
              <span>{percentileLabel(value)}</span>
            </label>
          ))}
        </fieldset>
      )}
      {ask.mapError !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {ask.mapError}
        </p>
      )}
      {ask.map === null && ask.mapError === null && (
        <p role="status" aria-live="polite" className="hint">
          Loading the map...
        </p>
      )}
      {ask.map !== null &&
        (answer.type === "percentile" && pr !== null && p !== null ? (
          <AnswerMap
            map={ask.map}
            clim={pr.clim}
            label={percentileColourbarTitle(p, pr)}
            percentiles={pr.percentiles}
            unit={pr.unit ?? null}
            headline={texts.headline}
            notInverted={notInverted}
            toolPurpose={ASK_MAP_PURPOSE}
            outline={outline}
            marker={marker}
          />
        ) : (
          <AnswerMap map={ask.map} headline={texts.headline} notInverted={notInverted} toolPurpose={ASK_MAP_PURPOSE} outline={outline} marker={marker} />
        ))}
    </section>
  );
}
