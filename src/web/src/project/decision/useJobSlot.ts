// One job of the decision view (query, region or volume) as a small state machine:
//   idle -> estimating -> (confirm) -> starting -> active -> done | failed | expired
// (`beginWith` skips the estimating step when the caller already holds the estimate, as the .vtu export does).
// The cost estimate comes first (AGENT.md rule 9): a run whose upper bound is within AUTO_SECONDS starts
// by itself, a longer one waits for "Run anyway". Polling is every POLL_MS with a stale guard; a job
// that is cancelled, replaced or left behind is deleted (best effort, with the JSON content type the
// server demands on every mutating request).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { components } from "../../api/generated/schema";
import { JOBS_DISABLED, JOB_FAILURE, RESULT_EXPIRED, statusMessage, type RequestKind } from "../errors";

export type JobStatus = components["schemas"]["JobStatus"];
export type JobEstimate = components["schemas"]["JobEstimate"];
export type JobBody =
  | components["schemas"]["QueryJobRequest"]
  | components["schemas"]["RegionJobRequest"]
  | components["schemas"]["VolumeJobRequest"]
  | components["schemas"]["Voronoi3dJobRequest"]
  | components["schemas"]["Voronoi3dVtuJobRequest"]
  | components["schemas"]["ModuleJobRequest"]
  | components["schemas"]["ModulePreviewJobRequest"]
  | components["schemas"]["TextQueryJobRequest"]
  | components["schemas"]["LlmTestJobRequest"]
  | components["schemas"]["PercentileJobRequest"]
  | components["schemas"]["DemoDownloadJobRequest"];
/** One refused field of a `query` or `percentile` request (a 422's `errors`). */
export type RequestFieldError = components["schemas"]["RequestFieldError"];

/** Texts of one kind of job (defaults: the decision questions). */
export interface SlotTexts {
  /** The `statusMessage` kind for refused requests (default `job`). */
  kind?: RequestKind;
  /** Failure texts by `error_code` (default `JOB_FAILURE`). */
  failures?: Record<string, string>;
  /** The text when the job is gone (default `RESULT_EXPIRED`). */
  expired?: string;
  /**
   * The text of a 404 to the estimate or the start. Default: jobs are switched off (`JOBS_DISABLED`, `disabled`
   * set). A job on a parent sets it: there a 404 means the parent is gone.
   */
  notFound?: string;
  /** Whether an estimate waits for "Run anyway" (default: `seconds_max > AUTO_SECONDS`). */
  needsConfirm?: (estimate: JobEstimate) => boolean;
  /**
   * The text of a refused estimate or start from its HTTP status and the server's constant `detail` (module runs:
   * 403 read-only or not writable, 409 disk, memory, name). `undefined` falls back to the texts above. The detail is
   * only matched against known constants, never shown.
   */
  refusal?: (status: number | null, detail: string | null) => string | undefined;
}

export const POLL_MS = 500;
/** The polling interval in use (tests shorten it). */
export const pollConfig = { ms: POLL_MS };
/** Jobs whose estimated upper bound is at most this many seconds start without asking. */
export const AUTO_SECONDS = 10;

const defaultNeedsConfirm = (e: JobEstimate): boolean => e.seconds_max > AUTO_SECONDS;

export type SlotPhase = "idle" | "estimating" | "confirm" | "starting" | "active" | "done" | "failed" | "refused" | "expired";

export interface SlotState {
  phase: SlotPhase;
  estimate: JobEstimate | null;
  status: JobStatus | null;
  /** A constant text for `failed`, `refused` and `expired`. */
  message: string | null;
  /** The server answered 404 to the estimate: jobs are switched off. */
  disabled: boolean;
  /** The `failed` phase is a cancel (by the user, or reported by the server). */
  cancelled: boolean;
  /** A refused `query` or `percentile` request (422): the server's field errors (empty otherwise). */
  fieldErrors: readonly RequestFieldError[];
}

const IDLE: SlotState = { phase: "idle", estimate: null, status: null, message: null, disabled: false, cancelled: false, fieldErrors: [] };

export interface JobSlot extends SlotState {
  /** Estimate the cost, then start (or ask first). */
  begin: (body: JobBody) => void;
  /** Start without an estimate (a cheap job such as a preview). */
  startNow: (body: JobBody) => void;
  /** Start (or ask first) with an estimate the caller already has; no estimate request. */
  beginWith: (body: JobBody, estimate: JobEstimate) => void;
  /** Start the job that waits for confirmation ("Run anyway"). */
  confirm: () => void;
  cancel: () => void;
  /** Back to idle; a job that exists is deleted. */
  reset: () => void;
}

/** The constant `detail` of an error body (callers match it against known constants; it is never shown). */
export function detailOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("detail" in error)) return null;
  const detail = (error as { detail: unknown }).detail;
  return typeof detail === "string" ? detail : null;
}

/** The field errors of a 422 body (`InvalidRequestDetail.errors`), checked item by item; [] when there are none. */
export function fieldErrorsOf(error: unknown): RequestFieldError[] {
  if (typeof error !== "object" || error === null || !("errors" in error)) return [];
  const errors = (error as { errors: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  const out: RequestFieldError[] = [];
  for (const e of errors as unknown[]) {
    if (typeof e !== "object" || e === null) continue;
    const { loc, msg, type } = e as { loc?: unknown; msg?: unknown; type?: unknown };
    if (!Array.isArray(loc) || typeof msg !== "string") continue;
    const parts = (loc as unknown[]).filter((p): p is string | number => typeof p === "string" || typeof p === "number");
    out.push({ loc: parts, msg, type: typeof type === "string" ? type : "" });
  }
  return out;
}

const TERMINAL = new Set(["done", "failed", "cancelled"]);

async function deleteJob(id: string, twice: boolean): Promise<void> {
  const call = async (): Promise<void> => {
    try {
      await api.DELETE("/api/jobs/{job_id}", { params: { path: { job_id: id } }, headers: { "Content-Type": "application/json" } });
    } catch {
      // Best effort: the server also removes jobs when the project closes.
    }
  };
  await call();
  // The first DELETE of a running job cancels it; the second one removes it and its files.
  if (twice) await call();
}

export function useJobSlot(texts: SlotTexts = {}): JobSlot & { jobId: string | null; dispose: () => void } {
  const [state, setState] = useState<SlotState>(IDLE);
  const textsRef = useRef(texts);
  textsRef.current = texts;
  const kindOf = (): RequestKind => textsRef.current.kind ?? "job";
  const failures = (): Record<string, string> => textsRef.current.failures ?? JOB_FAILURE;
  const alive = useRef(true);
  const generation = useRef(0);
  const bodyRef = useRef<JobBody | null>(null);
  const jobRef = useRef<{ id: string; terminal: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const needsConfirm = (e: JobEstimate): boolean => (textsRef.current.needsConfirm ?? defaultNeedsConfirm)(e);

  const stopPolling = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const set = useCallback((g: number, patch: Partial<SlotState>) => {
    if (alive.current && generation.current === g) setState((s) => ({ ...s, ...patch }));
  }, []);

  const refuse = useCallback(
    (g: number, failure: number | null, detail: string | null = null, fieldErrors: readonly RequestFieldError[] = []) => {
      const custom = textsRef.current.refusal?.(failure, detail);
      const notFound = textsRef.current.notFound;
      if (custom !== undefined) set(g, { phase: "refused", message: custom, fieldErrors });
      else if (failure === 404 && notFound === undefined) set(g, { phase: "refused", disabled: true, message: JOBS_DISABLED });
      else if (failure === 404 && notFound !== undefined) set(g, { phase: "refused", message: notFound });
      else set(g, { phase: "refused", message: statusMessage(kindOf(), failure), fieldErrors });
    },
    // `kindOf` reads a ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [set],
  );

  // Only a job that is still queued or running is deleted (that cancels it): a finished one is cheap, the
  // server keeps at most eight and removes them all when the project closes.
  const removeJob = useCallback(() => {
    const job = jobRef.current;
    jobRef.current = null;
    if (job !== null && !job.terminal) void deleteJob(job.id, true);
  }, []);

  const poll = useCallback(
    (id: string, g: number) => {
      void (async () => {
        let status: JobStatus | undefined;
        let failure: number | null = null;
        try {
          const r = await api.GET("/api/jobs/{job_id}", { params: { path: { job_id: id } } });
          if (r.response.ok && r.data !== undefined) status = r.data;
          else failure = r.response.ok ? null : r.response.status;
        } catch {
          failure = null;
        }
        if (!alive.current || generation.current !== g) return;
        if (status === undefined) {
          stopPolling();
          jobRef.current = null;
          if (failure === 404) set(g, { phase: "expired", message: textsRef.current.expired ?? RESULT_EXPIRED });
          else set(g, { phase: "failed", message: statusMessage(kindOf(), failure) });
          return;
        }
        if (jobRef.current !== null) jobRef.current.terminal = TERMINAL.has(status.state);
        if (status.state === "done") {
          set(g, { phase: "done", status, message: null });
        } else if (status.state === "failed" || status.state === "cancelled") {
          const code = status.error_code ?? "library_error";
          const texts = failures();
          set(g, {
            phase: "failed",
            status,
            message: texts[code] ?? texts.library_error ?? "The run failed",
            cancelled: status.state === "cancelled",
          });
        } else {
          set(g, { phase: "active", status });
          timer.current = setTimeout(() => poll(id, g), pollConfig.ms);
        }
      })();
    },
    [set, stopPolling],
  );

  const start = useCallback(
    (body: JobBody, g: number) => {
      set(g, { phase: "starting", message: null });
      void (async () => {
        let status: JobStatus | undefined;
        let failure: number | null = null;
        let detail: string | null = null;
        let fieldErrors: RequestFieldError[] = [];
        try {
          const r = await api.POST("/api/jobs", { body });
          if (r.response.ok && r.data !== undefined) status = r.data;
          else {
            failure = r.response.ok ? null : r.response.status;
            detail = detailOf(r.error);
            if (failure === 422) fieldErrors = fieldErrorsOf(r.error);
          }
        } catch {
          failure = null;
        }
        if (!alive.current || generation.current !== g) {
          // The user moved on while the request was in flight: do not leave the job behind.
          if (status !== undefined) void deleteJob(status.id, true);
          return;
        }
        if (status === undefined) {
          refuse(g, failure, detail, fieldErrors);
          return;
        }
        jobRef.current = { id: status.id, terminal: false };
        set(g, { phase: "active", status });
        poll(status.id, g);
      })();
    },
    [poll, refuse, set],
  );

  const begin = useCallback(
    (body: JobBody) => {
      stopPolling();
      removeJob();
      generation.current += 1;
      const g = generation.current;
      bodyRef.current = body;
      setState({ ...IDLE, phase: "estimating" });
      void (async () => {
        let estimate: JobEstimate | undefined;
        let failure: number | null = null;
        let detail: string | null = null;
        let fieldErrors: RequestFieldError[] = [];
        try {
          const r = await api.POST("/api/jobs/estimate", { body });
          if (r.response.ok && r.data !== undefined) estimate = r.data;
          else {
            failure = r.response.ok ? null : r.response.status;
            detail = detailOf(r.error);
            if (failure === 422) fieldErrors = fieldErrorsOf(r.error);
          }
        } catch {
          failure = null;
        }
        if (!alive.current || generation.current !== g) return;
        if (estimate === undefined) {
          refuse(g, failure, detail, fieldErrors);
          return;
        }
        set(g, { estimate });
        if (needsConfirm(estimate)) set(g, { phase: "confirm" });
        else start(body, g);
      })();
    },
    [refuse, removeJob, set, start, stopPolling],
  );

  const beginWith = useCallback(
    (body: JobBody, estimate: JobEstimate) => {
      stopPolling();
      removeJob();
      generation.current += 1;
      const g = generation.current;
      bodyRef.current = body;
      setState({ ...IDLE, estimate });
      if (needsConfirm(estimate)) set(g, { phase: "confirm" });
      else start(body, g);
    },
    [removeJob, set, start, stopPolling],
  );

  const startNow = useCallback(
    (body: JobBody) => {
      stopPolling();
      removeJob();
      generation.current += 1;
      const g = generation.current;
      bodyRef.current = body;
      setState(IDLE);
      start(body, g);
    },
    [removeJob, start, stopPolling],
  );

  const confirm = useCallback(() => {
    const body = bodyRef.current;
    if (body !== null) start(body, generation.current);
  }, [start]);

  const cancel = useCallback(() => {
    const job = jobRef.current;
    stopPolling();
    generation.current += 1;
    if (job !== null) {
      jobRef.current = null;
      void deleteJob(job.id, !job.terminal);
    }
    setState((s) => ({ ...s, phase: "failed", cancelled: true, message: failures().cancelled ?? JOB_FAILURE.cancelled ?? "Cancelled" }));
  }, [stopPolling]);

  const reset = useCallback(() => {
    stopPolling();
    generation.current += 1;
    removeJob();
    setState(IDLE);
  }, [removeJob, stopPolling]);

  const dispose = useCallback(() => {
    alive.current = false;
    stopPolling();
    generation.current += 1;
    removeJob();
  }, [removeJob, stopPolling]);

  useEffect(() => {
    alive.current = true;
    return () => dispose();
  }, [dispose]);

  return { ...state, begin, startNow, beginWith, confirm, cancel, reset, dispose, jobId: state.status?.id ?? null };
}
