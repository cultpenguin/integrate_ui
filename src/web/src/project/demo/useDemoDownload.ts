// The demo download: `GET /api/demo` (is it on, where does it go) and one `demo_download` job through the shared
// job slot (estimate -> run -> poll -> cancel). One click: the offer shows the size (about 0.85 GB) before the click,
// so a successful estimate starts the job by itself; only an estimate that refuses (not enough disk) stops in the
// slot's `confirm` phase, where the offer shows the reason and only a way back (no start).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { components } from "../../api/generated/schema";
import { useJobSlot, type JobEstimate, type JobSlot } from "../decision/useJobSlot";
import { CANCELLED, DISMISSED_KEY, FAILED, demoRefusal } from "./texts";

export type DemoInfo = components["schemas"]["DemoInfo"];
export type DemoDownloadResult = components["schemas"]["DemoDownloadResult"];
export type DemoDownloadEstimate = components["schemas"]["DemoDownloadEstimate"];

export function loadDismissed(): boolean {
  try {
    return globalThis.sessionStorage.getItem(DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function saveDismissed(): void {
  try {
    globalThis.sessionStorage.setItem(DISMISSED_KEY, "1");
  } catch {
    // no storage: it only hides until the next render
  }
}

const FAILURES: Record<string, string> = {
  library_error: FAILED,
  timed_out: FAILED,
  out_of_memory: "Not enough memory for the download.",
  cancelled: CANCELLED,
};

/** The estimate refuses the download (not enough disk): it must not start, the offer shows why. */
export function refusedEstimate(estimate: JobEstimate): boolean {
  return (estimate.demo_download?.refused ?? null) !== null;
}

export interface DemoDownload {
  /** Null until `GET /api/demo` answered (or when it failed): no offer. */
  info: DemoInfo | null;
  /** The folder to send: project-relative with a project, absolute without; null when there is no default. */
  folder: string | null;
  setFolder: (value: string) => void;
  dismissed: boolean;
  dismiss: () => void;
  slot: JobSlot;
  /** The case's estimate when the slot has one. */
  estimate: DemoDownloadEstimate | null;
  /** Estimate, then start at once unless the estimate refuses. */
  begin: () => void;
  /** The folder is usable (an absolute one must not be empty). */
  canBegin: boolean;
}

export function useDemoDownload(hasProject: boolean, onDone: (result: DemoDownloadResult) => void): DemoDownload {
  const [info, setInfo] = useState<DemoInfo | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<boolean>(loadDismissed);
  const slot = useJobSlot({ kind: "job", needsConfirm: refusedEstimate, refusal: demoRefusal, failures: FAILURES });
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const r = await api.GET("/api/demo");
        if (active && r.response.ok && r.data !== undefined) setInfo(r.data);
      } catch {
        // no offer
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const folder = typed ?? (hasProject ? (info?.project_default_folder ?? null) : (info?.default_folder ?? null));
  const canBegin = folder !== null && (hasProject || folder.trim() !== "");
  const begin = slot.begin;
  const start = useCallback(() => {
    if (folder !== null) begin({ kind: "demo_download", case: "DAUGAARD", folder: folder.trim() });
  }, [folder, begin]);

  const finished = useRef<string | null>(null);
  const result = slot.status?.demo_download_result ?? null;
  const jobId = slot.jobId;
  useEffect(() => {
    if (slot.phase !== "done" || result === null || jobId === null || finished.current === jobId) return;
    finished.current = jobId;
    onDoneRef.current(result);
  }, [slot.phase, result, jobId]);

  return {
    info,
    folder,
    setFolder: setTyped,
    dismissed,
    dismiss: () => {
      saveDismissed();
      setDismissed(true);
    },
    slot,
    estimate: slot.estimate?.demo_download ?? null,
    begin: start,
    canBegin,
  };
}
