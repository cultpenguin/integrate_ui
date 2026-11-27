// The Ask tab as one state machine (docs/design/ask.md, ADR-0018). One click on Ask runs two library steps as jobs:
// the translation (`text_query`, the library's `query_from_text`) and then, by itself, the answer (`query` for a
// probability question, `percentile` for a range of values). The Query JSON can be run again without the AI model
// ("Run this JSON"), and the hand-built question of Next steps runs through here too, so the page has one answer.
// Both steps are `useJobSlot`s; the answer's map is fetched in an effect keyed on the job (and the shown percentile)
// with an AbortController, so an answer the user already replaced is never applied.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { components } from "../../api/generated/schema";
import { fetchJobMap, isAbort, type MapArray } from "../../viz";
import { JOB_FAILURE, RESULT_EXPIRED, statusMessage } from "../errors";
import { decisionRefusal, postNameOf } from "../notInverted";
import type { QueryConstraint, QueryMetric, QuerySpec, TextQueryResult } from "../decision/question";
import { AUTO_SECONDS, useJobSlot, type JobBody, type JobSlot, type JobStatus } from "../decision/useJobSlot";
import { routeQueryJson } from "./queryJson";

export type PercentileResult = components["schemas"]["PercentileResult"];
export type QueryResult = components["schemas"]["QueryResult"];

/** Where the question of an answer came from (the heading and the interpretation note follow it). */
export type AnswerOrigin = { kind: "ai" } | { kind: "edited" } | { kind: "loaded"; name: string } | { kind: "hand" };

export interface Answer {
  jobId: string;
  type: "probability" | "percentile";
  status: JobStatus;
  origin: AnswerOrigin;
  /** What a volume sums (Next steps): the percentile metric, or the first condition of a probability question without its comparison. */
  metric: QueryMetric | null;
  /** The probability question (null for a percentile answer). */
  query: QuerySpec | null;
}

/** Why the translation did not give a query (design §7), from the job's `text_query_failure`. */
export type TranslateFailure =
  | { kind: "unsupported"; reason: string }
  | { kind: "invalid_answer"; detail: string | null }
  | { kind: "provider"; detail: string | null }
  | { kind: "litellm_missing" };

export const CANCELLED_TRANSLATING = "Cancelled.";
export const CANCELLED_EVALUATING = "Cancelled. The question's JSON is kept below.";
export const NOT_RUN = "Not run. The question's JSON is kept below.";

const TRANSLATE_FAILURES: Record<string, string> = {
  library_error: "The AI model's answer was not a query the app can run. Ask again, use other words, or write the query JSON yourself.",
  timed_out: "The AI model took too long and was stopped.",
  out_of_memory: "The translation needed more memory than this machine allows.",
  cancelled: CANCELLED_TRANSLATING,
};

const EVALUATE_FAILURES: Record<string, string> = { ...JOB_FAILURE, cancelled: CANCELLED_EVALUATING };

/** A condition without its comparison: what a volume of a probability question sums (the server's `TextQueryResult.metric` rule). */
export function metricOfConstraint(c: QueryConstraint): QueryMetric {
  const { thickness_comparison: _c, thickness_threshold: _t, negate: _n, ...rest } = c;
  void _c;
  void _t;
  void _n;
  return rest;
}

/** The percentile shown first: 50, else the one nearest to 50. */
export function defaultPercentile(percentiles: readonly number[]): number | null {
  let best: number | null = null;
  for (const p of percentiles) if (best === null || Math.abs(p - 50) < Math.abs(best - 50)) best = p;
  return best;
}

export type RunSource = "ask" | "json" | "hand";

export interface AskApi {
  text: string;
  setText: (text: string) => void;
  translate: JobSlot;
  evaluate: JobSlot;
  /** The model the running (or last) translation used. */
  translatingModel: string | null;
  /** "Run the query automatically": answer as soon as the translation gives a valid query (remembered per browser). */
  autoRun: boolean;
  setAutoRun: (on: boolean) => void;
  /** The last translation was not run yet (automatic run is off): "Run this query" starts it. */
  awaitingRun: boolean;
  runTranslated: () => void;
  /** Translate the question, then (with automatic run) answer it. */
  ask: (model: string, apiKey: string | undefined) => void;
  /** The last translation (kept while the JSON is edited). */
  translation: { result: TextQueryResult; model: string } | null;
  translateFailure: TranslateFailure | null;
  /** The Query JSON field. */
  json: string;
  setJson: (text: string) => void;
  /** The text differs from the one of the last answer, translation, load or hand run. */
  jsonEdited: boolean;
  /** The browser could not route the text (not JSON, no or both keys), or null. */
  jsonCheck: string | null;
  /** The field holds an AI answer that failed the app's check and was not run. */
  jsonNotRun: boolean;
  /** The interpretation describes the original question, not the JSON that was run or is shown. */
  notYourEdits: boolean;
  runJson: () => void;
  runHand: (query: QuerySpec) => void;
  /** A loaded file's text into the field (it does not run). */
  loadJson: (name: string, text: string) => void;
  /** What started the running (or last) evaluation. */
  lastRun: RunSource | null;
  answer: Answer | null;
  /** A new run is going on while the old answer is shown. */
  previous: boolean;
  percentile: number | null;
  setPercentile: (p: number) => void;
  map: MapArray | null;
  mapError: string | null;
  notice: string | null;
  /** `Not run...` after "Do not run" (null otherwise). */
  stopped: string | null;
  doNotRun: () => void;
  /** Drop the answer (its result expired elsewhere); the question and the JSON stay. */
  expire: () => void;
}

const AUTO_RUN_KEY = "integrate-ui.ask.autorun";

function readAutoRun(): boolean {
  try {
    return globalThis.localStorage.getItem(AUTO_RUN_KEY) !== "false";
  } catch {
    return true;
  }
}

export function useAsk(path: string): AskApi {
  const refusal = useMemo(() => decisionRefusal(postNameOf(path)), [path]);
  // The answer that follows an Ask starts without the confirm box (the estimate is shown in the progress line).
  const noConfirm = useRef(false);
  const translate = useJobSlot({ failures: TRANSLATE_FAILURES, needsConfirm: () => false, refusal });
  const evaluate = useJobSlot({ failures: EVALUATE_FAILURES, needsConfirm: (e) => (noConfirm.current ? false : e.seconds_max > AUTO_SECONDS), refusal });
  const [autoRun, setAutoRunState] = useState(readAutoRun);
  const autoRunRef = useRef(autoRun);
  autoRunRef.current = autoRun;
  const setAutoRun = useCallback((on: boolean) => {
    setAutoRunState(on);
    try {
      globalThis.localStorage.setItem(AUTO_RUN_KEY, on ? "true" : "false");
    } catch {
      // no storage: not remembered
    }
  }, []);
  const [text, setText] = useState("");
  const [translatingModel, setTranslatingModel] = useState<string | null>(null);
  const [translation, setTranslation] = useState<{ result: TextQueryResult; model: string } | null>(null);
  const [json, setJsonState] = useState("");
  const [jsonBase, setJsonBase] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ name: string; text: string } | null>(null);
  const [jsonCheck, setJsonCheck] = useState<string | null>(null);
  const [jsonNotRun, setJsonNotRun] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [percentile, setPercentile] = useState<number | null>(null);
  const [map, setMap] = useState<MapArray | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stopped, setStopped] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<RunSource | null>(null);
  const origin = useRef<AnswerOrigin>({ kind: "ai" });
  const jsonRef = useRef(json);
  jsonRef.current = json;

  const setJson = useCallback((t: string) => {
    setJsonState(t);
    setJsonCheck(null);
  }, []);

  const evaluateBegin = evaluate.begin;
  const evaluateReset = evaluate.reset;
  const translateReset = translate.reset;
  const start = useCallback(
    (body: JobBody, from: AnswerOrigin, source: RunSource) => {
      // a run without the AI model clears what the last translation said (its failure, its status)
      if (source !== "ask") translateReset();
      noConfirm.current = source === "ask";
      origin.current = from;
      setLastRun(source);
      setNotice(null);
      setStopped(null);
      setJsonCheck(null);
      evaluateBegin(body);
    },
    [evaluateBegin, translateReset],
  );

  // ---- Ask: translate, then answer ----
  const translateBegin = translate.begin;
  const ask = useCallback(
    (model: string, apiKey: string | undefined) => {
      const trimmed = text.trim();
      if (trimmed === "" || model === "") return;
      setNotice(null);
      setStopped(null);
      setJsonNotRun(false);
      setLastRun("ask");
      setTranslatingModel(model);
      evaluateReset();
      const key = apiKey?.trim() ?? "";
      translateBegin({ kind: "text_query", path, text: trimmed.slice(0, 2000), model, ...(key === "" ? {} : { api_key: key }) });
    },
    [evaluateReset, path, text, translateBegin],
  );

  const startTranslated = useCallback(
    (r: TextQueryResult) => {
      if (r.query_type === "percentile" && r.metric !== null) {
        start({ kind: "percentile", path, metric: r.metric, ...(r.percentiles == null ? {} : { percentiles: r.percentiles }) }, { kind: "ai" }, "ask");
      } else if (r.query !== null) {
        start({ kind: "query", path, query: r.query }, { kind: "ai" }, "ask");
      }
    },
    [path, start],
  );

  const tStatus = translate.status;
  const tResult = translate.phase === "done" ? (tStatus?.text_query_result ?? null) : null;
  const seenTranslation = useRef<string | null>(null);
  useEffect(() => {
    const id = tStatus?.id ?? null;
    if (tResult === null || id === null || seenTranslation.current === id) return;
    seenTranslation.current = id;
    setTranslation({ result: tResult, model: tResult.model });
    const queryText =
      tResult.query_json ??
      JSON.stringify(tResult.query_type === "percentile" ? { metric: tResult.metric, percentiles: tResult.percentiles } : tResult.query, null, 2);
    setJsonState(queryText);
    setJsonBase(queryText);
    setLoaded(null);
    setJsonNotRun(false);
    if (autoRunRef.current) startTranslated(tResult);
  }, [startTranslated, tResult, tStatus]);

  // An answer that was JSON but failed the app's check goes into the field, not run, so it can be fixed by hand.
  const failure = translate.phase === "failed" && !translate.cancelled ? (tStatus?.text_query_failure ?? null) : null;
  const seenFailure = useRef<string | null>(null);
  useEffect(() => {
    const id = tStatus?.id ?? null;
    if (failure === null || id === null || seenFailure.current === id) return;
    seenFailure.current = id;
    if (failure.kind === "invalid_answer" && typeof failure.answer_json === "string" && failure.answer_json !== "") {
      setJsonState(failure.answer_json);
      setJsonBase(failure.answer_json);
      setLoaded(null);
      setJsonNotRun(true);
    }
  }, [failure, tStatus]);

  const translateFailure = useMemo((): TranslateFailure | null => {
    if (failure === null) return null;
    const detail = typeof tStatus?.error_detail === "string" && tStatus.error_detail !== "" ? tStatus.error_detail : (failure.reason ?? null);
    switch (failure.kind) {
      case "unsupported":
        return { kind: "unsupported", reason: failure.reason ?? "" };
      case "invalid_answer":
        return { kind: "invalid_answer", detail };
      case "provider":
        return { kind: "provider", detail };
      case "litellm_missing":
        return { kind: "litellm_missing" };
    }
  }, [failure, tStatus]);

  // ---- Run this JSON (no AI call) and the hand-built question ----
  const runJson = useCallback(() => {
    const t = jsonRef.current;
    const routed = routeQueryJson(t, path);
    if (!routed.ok) {
      setJsonCheck(routed.message);
      return;
    }
    const from: AnswerOrigin =
      loaded !== null && t === loaded.text
        ? { kind: "loaded", name: loaded.name }
        : translation !== null && t === translation.result.query_json
          ? { kind: "ai" }
          : { kind: "edited" };
    setJsonNotRun(false);
    start(routed.body, from, "json");
  }, [loaded, path, start, translation]);

  const runHand = useCallback(
    (query: QuerySpec) => {
      const t = JSON.stringify(query, null, 2);
      setJsonState(t);
      setJsonBase(t);
      setLoaded(null);
      setJsonNotRun(false);
      start({ kind: "query", path, query }, { kind: "hand" }, "hand");
    },
    [path, start],
  );

  const loadJson = useCallback((name: string, t: string) => {
    setJsonState(t);
    setJsonBase(t);
    setLoaded({ name, text: t });
    setJsonCheck(null);
    setJsonNotRun(false);
  }, []);

  // ---- the answer ----
  const eStatus = evaluate.status;
  const eDone = evaluate.phase === "done" ? eStatus : null;
  const seenAnswer = useRef<string | null>(null);
  useEffect(() => {
    if (eDone === null || seenAnswer.current === eDone.id) return;
    seenAnswer.current = eDone.id;
    const type = eDone.kind === "percentile" ? "percentile" : "probability";
    const from = origin.current;
    const first = eDone.question?.constraints[0];
    const metric =
      type === "percentile"
        ? (eDone.metric ?? null)
        : from.kind === "ai" && translation?.result.metric != null
          ? translation.result.metric
          : first === undefined
            ? null
            : metricOfConstraint(first);
    setAnswer({ jobId: eDone.id, type, status: eDone, origin: from, metric, query: eDone.question ?? null });
    setPercentile(type === "percentile" ? defaultPercentile(eDone.percentile_result?.percentiles ?? eDone.percentiles ?? []) : null);
    setJsonBase(jsonRef.current);
    setMap(null);
    setMapError(null);
  }, [eDone, translation]);

  const expire = useCallback(() => {
    setAnswer(null);
    setMap(null);
    setMapError(null);
    setNotice(RESULT_EXPIRED);
  }, []);

  const expired = evaluate.phase === "expired" || translate.phase === "expired";
  useEffect(() => {
    if (expired) expire();
  }, [expired, expire]);

  // The map of the answer: the probability per sounding, or the shown percentile's column (cached per answer).
  const cache = useRef(new Map<string, MapArray>());
  const answerId = answer?.jobId ?? null;
  const answerType = answer?.type ?? null;
  useEffect(() => {
    if (answerId === null) return;
    const p = answerType === "percentile" ? percentile : null;
    if (answerType === "percentile" && p === null) return;
    const key = `${answerId}|${p ?? ""}`;
    const hit = cache.current.get(key);
    if (hit !== undefined) {
      setMap(hit);
      return;
    }
    const controller = new AbortController();
    setMapError(null);
    fetchJobMap(answerId, controller.signal, p ?? undefined).then(
      (m) => {
        if (controller.signal.aborted) return;
        if (cache.current.size > 16) cache.current.clear();
        cache.current.set(key, m);
        setMap(m);
      },
      (error: unknown) => {
        if (isAbort(error) || controller.signal.aborted) return;
        const status = error !== null && typeof error === "object" && "status" in error ? (error as { status: number | null }).status : null;
        if (status === 404) expire();
        else setMapError(statusMessage("job", status));
      },
    );
    return () => controller.abort();
  }, [answerId, answerType, percentile, expire]);

  const translationResult = translation?.result ?? null;
  const runTranslated = useCallback(() => {
    if (translationResult !== null) startTranslated(translationResult);
  }, [startTranslated, translationResult]);

  const doNotRun = useCallback(() => {
    evaluate.reset();
    setStopped(NOT_RUN);
  }, [evaluate]);

  const busy =
    translate.phase === "estimating" ||
    translate.phase === "starting" ||
    translate.phase === "active" ||
    evaluate.phase === "estimating" ||
    evaluate.phase === "confirm" ||
    evaluate.phase === "starting" ||
    evaluate.phase === "active";

  const notYourEdits =
    translation !== null &&
    (json !== (translation.result.query_json ?? json) || (answer !== null && answer.origin.kind !== "ai"));

  const awaitingRun =
    !autoRun && translation !== null && lastRun === "ask" && translate.phase === "done" && evaluate.phase === "idle" && stopped === null && !jsonNotRun;

  return {
    autoRun,
    setAutoRun,
    awaitingRun,
    runTranslated,
    text,
    setText,
    translate,
    evaluate,
    translatingModel,
    ask,
    translation,
    translateFailure,
    json,
    setJson,
    jsonEdited: jsonBase !== null && json !== jsonBase,
    jsonCheck,
    jsonNotRun,
    notYourEdits,
    runJson,
    runHand,
    loadJson,
    lastRun,
    answer,
    previous: answer !== null && busy,
    percentile,
    setPercentile,
    map,
    mapError,
    notice,
    stopped,
    doNotRun,
    expire,
  };
}
