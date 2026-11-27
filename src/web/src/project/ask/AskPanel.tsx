// The Ask tab's main column (docs/design/ask.md §1-§5, §7, §8): the AI model line, the question box with example
// questions, Ask and its status line, "What can I ask about?", the answer, and the folds under it. Next steps (the
// former Decision steps) come in as `children`, at the end.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useLlm } from "../../llm/LlmContext";
import LlmSettings from "../../llm/LlmSettings";
import { whereText } from "../../llm/choice";
import type { ExploreSummary, NotInverted } from "../../viz";
import { safeText } from "../format";
import { notInvertedEstimateSentence } from "../notInverted";
import { formatSeconds, type SummaryModel } from "../decision/question";
import { FailureDetail } from "../decision/JobStatusView";
import AskAnswer from "./AskAnswer";
import { classNamesMissing, exampleQuestions, modelRows } from "./examples";
import QueryDetails, { NO_INTERPRETATION } from "./QueryDetails";
import { CANCELLED_EVALUATING, CANCELLED_TRANSLATING, NOT_RUN, type AskApi } from "./useAsk";

export const PRIOR_MISSING = "The PRIOR file this posterior was made from is not in the project, so no question can be answered here.";
export const LITELLM_MISSING =
  "Questions in words need the LiteLLM package on the server (pip install litellm). You can still run a query JSON below, or build the question by hand under Next steps.";
export const NOT_ON_SERVER = "Questions in words are not available on this server.";
export const WRITE_FIRST = "Write a question first.";
export const CHOOSE_MODEL_FIRST = "Choose an AI model first (above).";
export const MAX_QUESTION = 2000;
export const PLACEHOLDER = "The AI's reading of your question appears here.";

function AskAbout({ models, open, setOpen, summaryRef }: { models: readonly SummaryModel[]; open: boolean; setOpen: (open: boolean) => void; summaryRef: RefObject<HTMLElement | null> }) {
  const rows = modelRows(models);
  return (
    <details className="ask-fold" open={open} onToggle={(e) => e.currentTarget.open !== open && setOpen(e.currentTarget.open)}>
      <summary ref={summaryRef}>What can I ask about?</summary>
      <div className="ask-fold-body">
        <p>
          You can ask for a probability ("the chance of more than 10 m clay in the top 30 m") or for a range of values ("the median thickness of sand in the
          top 30 m", answered as P5, P50 and P95). The AI model knows these models and classes of the prior:
        </p>
        <div className="table-scroll">
          <table className="data-table">
            <caption>Models in the prior of this file</caption>
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Kind</th>
                <th scope="col">Depth (layer tops)</th>
                <th scope="col">Classes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <th scope="row">{safeText(r.name, 80)}</th>
                  <td>{r.kind}</td>
                  <td>{r.depth}</td>
                  <td>{safeText(r.classes, 400)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {classNamesMissing(models) && <p className="hint">Class names are not in the PRIOR file, so ask by class number.</p>}
      </div>
    </details>
  );
}

/** The status line under Ask (§3.3, §7): the two steps in turn, the confirm box of a long run, and the failures. */
function AskStatus({
  ask,
  onStopped,
}: {
  ask: AskApi;
  onStopped: () => void;
}) {
  const ids = { detailLabel: `${useId()}-detail-label`, detail: useId() };
  const t = ask.translate;
  const e = ask.evaluate;
  // a run of the hand-built question shows its progress in Next steps, where its button is
  const showE = ask.lastRun !== "hand";
  const translating = t.phase === "estimating" || t.phase === "starting" || t.phase === "active";
  const eDetail = e.phase === "failed" && !e.cancelled && typeof e.status?.error_detail === "string" && e.status.error_detail !== "" ? e.status.error_detail : null;
  const leftOut = notInvertedEstimateSentence(e.estimate?.n_not_inverted);
  const p = e.status?.progress;
  // Rule 9: every long job shows its estimate; for a run that started by itself it is information, not a question.
  const estimated = e.estimate === null ? "" : ` · estimated ${formatSeconds(e.estimate.seconds_min)} to ${formatSeconds(e.estimate.seconds_max)}`;
  const detail = (text: string | null) => (text === null ? null : <FailureDetail detail={text} labelId={ids.detailLabel} preId={ids.detail} />);
  return (
    <div className="ask-status">
      {translating && (
        <div>
          <p role="status" aria-live="polite" className="hint">{`Understanding your question (${ask.translatingModel ?? ""})...`}</p>
          <div className="button-row">
            <progress className="job-progress" aria-label="Progress of understanding your question" />
            <button
              type="button"
              className="button"
              onClick={() => {
                t.cancel();
                onStopped();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {showE && e.phase === "estimating" && (
        <p role="status" aria-live="polite" className="hint">
          Estimating the cost...
        </p>
      )}
      {showE && (e.phase === "confirm" || e.phase === "starting" || e.phase === "active") && leftOut !== null && <p className="hint job-not-inverted">{leftOut}</p>}
      {showE && e.phase === "confirm" && e.estimate !== null && (
        <div className="app-status" role="group" aria-label="Cost estimate">
          <p>{`${e.estimate.n_soundings} soundings, ${e.estimate.n_post} realizations each: this can take ${formatSeconds(e.estimate.seconds_min)} to ${formatSeconds(e.estimate.seconds_max)}.`}</p>
          <div className="button-row">
            <button type="button" className="button button--primary" onClick={e.confirm}>
              Run anyway
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                ask.doNotRun();
                onStopped();
              }}
            >
              Do not run
            </button>
          </div>
        </div>
      )}
      {showE && (e.phase === "starting" || e.phase === "active") && (
        <div>
          <p role="status" aria-live="polite" className="hint">
            {(e.status?.state === "queued"
              ? "Waiting for a free worker..."
              : p !== undefined && !p.indeterminate
                ? `Computing the answer: ${p.done} of ${p.total} soundings`
                : "Computing the answer...") + estimated}
          </p>
          <div className="button-row">
            {p !== undefined && !p.indeterminate ? (
              <progress className="job-progress" max={p.total} value={p.done} aria-label="Progress of the answer" />
            ) : (
              <progress className="job-progress" aria-label="Progress of the answer" />
            )}
            <button
              type="button"
              className="button"
              onClick={() => {
                e.cancel();
                onStopped();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {showE && e.phase === "failed" && e.cancelled && <p className="hint">{CANCELLED_EVALUATING}</p>}
      {showE && ((e.phase === "failed" && !e.cancelled) || (e.phase === "refused" && ask.lastRun !== "json")) && e.message !== null && (
        <>
          <p role="alert" className="app-status app-status--unavailable" aria-describedby={eDetail === null ? undefined : ids.detail}>
            {e.message}
          </p>
          {detail(eDetail)}
        </>
      )}
      {ask.stopped === NOT_RUN && e.phase === "idle" && <p className="hint">{NOT_RUN}</p>}
    </div>
  );
}

/** The right pane (docs/design/ask.md §3): how the AI model understood the question, or why it could not. */
function AskInterpretation({
  ask,
  onOpenAbout,
  onChangeModel,
  runRef,
}: {
  ask: AskApi;
  onOpenAbout: () => void;
  onChangeModel: () => void;
  runRef: RefObject<HTMLButtonElement | null>;
}) {
  const ids = { heading: useId(), detailLabel: `${useId()}-detail-label`, detail: useId() };
  const t = ask.translate;
  const f = ask.translateFailure;
  const translating = t.phase === "estimating" || t.phase === "starting" || t.phase === "active";
  const tDetail = t.phase === "failed" && typeof t.status?.error_detail === "string" && t.status.error_detail !== "" ? t.status.error_detail : null;
  const detail = (text: string | null) => (text === null ? null : <FailureDetail detail={text} labelId={ids.detailLabel} preId={ids.detail} />);
  const failed = t.phase === "failed" || t.phase === "refused";
  const tr = ask.translation;
  const showReading = !translating && !failed && (tr !== null || ask.answer !== null);
  const placeholder = !translating && !failed && !showReading;
  return (
    <section className="ask-pane ask-interpretation" aria-labelledby={ids.heading}>
      <h3 id={ids.heading} className="ask-pane-title">
        How the AI understood it
      </h3>
      <div aria-live={placeholder ? undefined : "polite"} className="ask-pane-body">
        {placeholder && <p className="hint">{PLACEHOLDER}</p>}
        {translating && <p className="hint">Translating…</p>}
        {showReading &&
          (tr === null ? (
            <p>{NO_INTERPRETATION}</p>
          ) : (
            <>
              <p>
                {ask.notYourEdits ? "Describes the original question, not your edits: " : ""}
                {safeText(tr.result.interpretation, 1000)}
              </p>
              <p className="hint">{`Translated by ${safeText(tr.model, 200)}.`}</p>
            </>
          ))}
        {t.phase === "failed" && t.cancelled && <p className="hint">{CANCELLED_TRANSLATING}</p>}
        {t.phase === "failed" && !t.cancelled && f !== null && f.kind === "unsupported" && (
        <div>
          <p role="alert" className="app-status app-status--unavailable">
            {"The AI model says this question cannot be answered from this file: "}
            {safeText(f.reason, 500)}
          </p>
          <p className="hint">
            {"Try other words, or look at "}
            <button type="button" className="link-button" onClick={onOpenAbout}>
              What can I ask about?
            </button>
          </p>
        </div>
      )}
        {t.phase === "failed" && !t.cancelled && f !== null && f.kind === "invalid_answer" && (
        <>
          <p role="alert" className="app-status app-status--unavailable">
            The AI model's answer was not a query the app can run. Ask again, use other words, or write the query JSON yourself.
          </p>
          {detail(f.detail)}
        </>
      )}
        {t.phase === "failed" && !t.cancelled && f !== null && f.kind === "provider" && (
        <>
          <p role="alert" className="app-status app-status--unavailable">
            The AI model could not be reached.
          </p>
          {detail(f.detail)}
          <button type="button" className="link-button" onClick={onChangeModel}>
            Change the AI model
          </button>
        </>
      )}
        {t.phase === "failed" && !t.cancelled && f !== null && f.kind === "litellm_missing" && (
        <p role="alert" className="app-status app-status--unavailable">
          {LITELLM_MISSING}
        </p>
      )}
        {((t.phase === "failed" && !t.cancelled && f === null) || t.phase === "refused") && t.message !== null && (
        <>
          <p role="alert" className="app-status app-status--unavailable">
            {t.message}
          </p>
          {detail(tDetail)}
        </>
      )}
      </div>
      {ask.awaitingRun && (
        <div className="button-row">
          <button ref={runRef} type="button" className="button button--primary" onClick={ask.runTranslated}>
            Run this query
          </button>
        </div>
      )}
    </section>
  );
}

export default function AskPanel({
  path,
  summary,
  ask,
  notInverted,
  outline,
  marker,
  children,
}: {
  path: string;
  summary: ExploreSummary;
  ask: AskApi;
  notInverted: NotInverted | null;
  /** The coherent area of Next steps, drawn on the answer map. */
  outline: { rings: number[][][] } | null;
  marker: { x: number; y: number } | null;
  children?: ReactNode;
}) {
  const llm = useLlm();
  const ids = { box: useId(), hint: useId(), reason: useId(), heading: useId() };
  const models = summary.models;
  const examples = exampleQuestions(models);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const askRef = useRef<HTMLButtonElement>(null);
  const runJsonRef = useRef<HTMLButtonElement>(null);
  const runQueryRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const aboutRef = useRef<HTMLElement>(null);
  const [aboutOpen, setAboutOpen] = useState(false);

  const priorMissing = summary.f5_prior_found === false;
  const unavailable = llm.status === "unavailable";
  const litellmMissing = llm.info !== null && !llm.info.litellm;
  const busy =
    ask.translate.phase === "estimating" ||
    ask.translate.phase === "starting" ||
    ask.translate.phase === "active" ||
    ask.evaluate.phase === "estimating" ||
    ask.evaluate.phase === "confirm" ||
    ask.evaluate.phase === "starting" ||
    ask.evaluate.phase === "active";
  const empty = ask.text.trim() === "";
  const reason = unavailable ? NOT_ON_SERVER : litellmMissing || priorMissing ? null : empty ? WRITE_FIRST : llm.model === null && llm.status === "ready" ? CHOOSE_MODEL_FIRST : null;
  const canAsk = !busy && !unavailable && !litellmMissing && !priorMissing && !empty && llm.model !== null;

  // The translation tells whether the connection works: a provider failure is "no connection"; an answer the app cannot
  // use (unsupported, invalid) still came through the connection.
  const reportTranslation = llm.reportTranslation;
  const translatedModel = ask.translatingModel;
  const translateJob = ask.translate.status?.id ?? null;
  const translateOk = ask.translate.phase === "done" && ask.translate.status?.text_query_result != null;
  const translateKind = ask.translateFailure?.kind ?? null;
  const reportedJob = useRef<string | null>(null);
  useEffect(() => {
    if (translateJob === null || translatedModel === null || reportedJob.current === translateJob) return;
    if (translateOk || translateKind === "unsupported" || translateKind === "invalid_answer") reportTranslation(translatedModel, true);
    else if (translateKind === "provider" || translateKind === "litellm_missing") reportTranslation(translatedModel, false);
    else return;
    reportedJob.current = translateJob;
  }, [translateJob, translatedModel, translateOk, translateKind, reportTranslation]);

  const doAsk = () => {
    if (!canAsk || llm.model === null) return;
    ask.ask(llm.model, llm.keyFor(llm.model));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    doAsk();
  };

  const fillExample = (q: string) => {
    ask.setText(q);
    const box = boxRef.current;
    if (box !== null) {
      box.focus();
      // after React wrote the value
      setTimeout(() => box.setSelectionRange(q.length, q.length), 0);
    }
  };

  // After an answer: to its heading, only when the user waited (focus still on Ask, Run this JSON, the status line).
  const answerId = ask.answer?.jobId ?? null;
  const lastAnswer = useRef<string | null>(null);
  useEffect(() => {
    if (answerId === null || answerId === lastAnswer.current) return;
    lastAnswer.current = answerId;
    const active = document.activeElement;
    const waited =
      active === null ||
      active === document.body ||
      active === askRef.current ||
      active === runJsonRef.current ||
      active === runQueryRef.current ||
      (statusRef.current !== null && statusRef.current.contains(active));
    if (waited && ask.lastRun !== "hand") headingRef.current?.focus();
  }, [answerId, ask.lastRun]);

  const backToStart = () => {
    const target = ask.lastRun === "json" ? runJsonRef.current : ask.lastRun === "ask" ? askRef.current : null;
    setTimeout(() => target?.focus(), 0);
  };

  const rows = Math.min(8, Math.max(3, ask.text.split("\n").length));
  const where = llm.info !== null && llm.model !== null ? ` ${whereText(llm.info, llm.model)}` : "";

  return (
    <div className="ask">
      {priorMissing && (
        <p role="alert" className="app-status app-status--unavailable">
          {PRIOR_MISSING}
        </p>
      )}
      <LlmSettings />
      <div className="ask-split">
        <section className="ask-pane ask-left" aria-labelledby={ids.heading}>
          <div className="field ask-question">
            <label id={ids.heading} htmlFor={ids.box}>
              Your question
            </label>
            <textarea
              id={ids.box}
              ref={boxRef}
              rows={rows}
              maxLength={MAX_QUESTION}
              value={ask.text}
              placeholder={examples[0] ?? ""}
              onChange={(e) => ask.setText(e.target.value)}
              onKeyDown={onKeyDown}
              aria-describedby={ids.hint}
            />
            {examples.length > 0 && (
              <p className="ask-examples">
                {"Try: "}
                {examples.map((q, i) => (
                  <span key={q}>
                    {i > 0 && " · "}
                    <button type="button" className="link-button ask-example" onClick={() => fillExample(q)}>
                      {safeText(q, 300)}
                    </button>
                  </span>
                ))}
              </p>
            )}
            <p id={ids.hint} className="hint">{`Enter asks, Shift+Enter starts a new line.${where}`}</p>
            {litellmMissing && <p className="hint">{LITELLM_MISSING}</p>}
          </div>
          <div className="button-row">
            <button ref={askRef} type="button" className="button button--primary" disabled={!canAsk} aria-describedby={reason === null ? undefined : ids.reason} onClick={doAsk}>
              Ask
            </button>
            {reason !== null && !busy && (
              <span id={ids.reason} className="hint">
                {reason}
              </span>
            )}
          </div>
          <label className="ask-auto">
            <input type="checkbox" checked={ask.autoRun} onChange={(e) => ask.setAutoRun(e.target.checked)} />
            Run the query automatically
          </label>
        </section>
        <AskInterpretation
          ask={ask}
          runRef={runQueryRef}
          onOpenAbout={() => {
            setAboutOpen(true);
            setTimeout(() => aboutRef.current?.focus(), 0);
          }}
          onChangeModel={llm.requestOpen}
        />
      </div>
      <div ref={statusRef}>
        <AskStatus ask={ask} onStopped={backToStart} />
      </div>
      <AskAbout models={models} open={aboutOpen} setOpen={setAboutOpen} summaryRef={aboutRef} />
      {ask.notice !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {ask.notice}
        </p>
      )}
      <AskAnswer ask={ask} models={models} notInverted={notInverted} headingRef={headingRef} outline={outline} marker={marker} />
      <QueryDetails ask={ask} postPath={path} blocked={busy || priorMissing} openJsonBySelf={litellmMissing || ask.jsonNotRun} runRef={runJsonRef} />
      {children}
    </div>
  );
}
