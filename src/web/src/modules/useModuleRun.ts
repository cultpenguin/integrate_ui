// The run of a module page (docs/design/module-form.md §5): the job slot with the module run's refusals, Run (with the
// estimate the page already holds), the Python of the folded call (the backend's text, or the run's; ADR-0016), the edited-since-run
// flag and the one report of a written file. Shared by every module page (the generic prior, the inversion), so the
// run behaves the same everywhere.
import { useCallback, useEffect, useRef, useState } from "react";
import { useJobSlot, AUTO_SECONDS, type JobEstimate } from "../project/decision/useJobSlot";
import type { RequestParts } from "./formState";
import { BACKEND_UNAVAILABLE, type CopyAnswer } from "../ui/PythonFold";
import { NOT_WRITABLE, NO_FREE_NAME, READ_ONLY, RUN_FAILURE, STAGING_UNUSABLE, refusedText } from "./texts";
import type { EstimateAnswer, ModuleCallText } from "./useModuleRequests";

export interface ModuleRunOptions {
  moduleId: string | null;
  /** The request of the current values (`null` while they are not valid). */
  parts: RequestParts | null;
  /** Run is offered (the project can save and jobs are on). */
  canRun: boolean;
  estimate: EstimateAnswer | null;
  /** The backend's call text of the current values, now (`useModuleCall().now`). */
  callNow: () => Promise<ModuleCallText | null>;
  /** Show the form's errors (a refused Run); true when there are any, and then nothing starts. */
  refuse: () => boolean;
  onRunActive: (active: boolean) => void;
  /** A run wrote `path` (once per run). */
  onWritten: (path: string) => void;
}

export function useModuleRun({ moduleId, parts, canRun, estimate, callNow, refuse, onRunActive, onWritten }: ModuleRunOptions) {
  const [editedSinceRun, setEditedSinceRun] = useState(false);
  const estimateRef = useRef<JobEstimate | null>(null);
  estimateRef.current = estimate?.estimate ?? null;

  const run = useJobSlot({
    failures: RUN_FAILURE,
    needsConfirm: (e) => e.module?.confirm ?? e.seconds_max > AUTO_SECONDS,
    refusal: (code, detail) => {
      if (code === 403) return detail === "saving is disabled on this server" ? READ_ONLY : NOT_WRITABLE;
      if (code === 409) {
        const e = estimateRef.current?.module ?? null;
        if (detail === "not enough free disk space") return (e !== null && e.refused === "disk" && refusedText(e)) || "Not enough free disk space.";
        if (detail === "not enough memory for this run") return (e !== null && e.refused === "memory" && refusedText(e)) || "Not enough memory for this run.";
        if (detail === "no free file name") return NO_FREE_NAME;
        if (detail === "the staging folder cannot be used") return STAGING_UNUSABLE;
      }
      if (code === 422) return "The server refused these values.";
      return undefined;
    },
  });
  const runActive = run.phase === "estimating" || run.phase === "confirm" || run.phase === "starting" || run.phase === "active";
  useEffect(() => onRunActive(runActive), [runActive, onRunActive]);

  // A finished run is told to the project once.
  const reported = useRef<string | null>(null);
  const doneId = run.phase === "done" ? (run.status?.id ?? null) : null;
  const writtenPath = run.phase === "done" ? (run.status?.module_result?.path ?? null) : null;
  useEffect(() => {
    if (doneId === null || writtenPath === null || reported.current === doneId) return;
    reported.current = doneId;
    onWritten(writtenPath);
  }, [doneId, writtenPath, onWritten]);

  /** A user edit: the run bar says the form changed since the run started (the copy status goes with the old text). */
  const edited = useCallback(() => {
    setEditedSinceRun(true);
  }, []);

  const runNow = () => {
    if (refuse() || parts === null || moduleId === null || !canRun) return;
    const est = estimate?.estimate ?? null;
    if (est?.module != null && refusedText(est.module) !== null) return;
    const body = { kind: "module" as const, module: moduleId, params: parts.params, output: parts.output };
    setEditedSinceRun(false);
    if (est !== null) run.beginWith(body, est);
    else run.begin(body);
  };

  // The run's text while it runs, and after it as long as the form was not edited; else the current values' text.
  const runText = run.status?.module?.python ?? null;
  const runPython = runText !== null && (runActive || (run.phase === "done" && !editedSinceRun)) ? runText : null;

  /** The text Copy as Python copies now (the form's errors are shown instead when the values are not valid). */
  const pythonNow = async (): Promise<CopyAnswer> => {
    if (runPython !== null) return runPython;
    if (refuse()) return null;
    return (await callNow())?.python ?? { status: BACKEND_UNAVAILABLE };
  };

  return { run, runActive, doneId, runNow, runPython, pythonNow, edited, editedSinceRun };
}
