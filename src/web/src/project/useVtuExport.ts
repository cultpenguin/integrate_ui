// The .vtu export of a finished 3D build (docs/design/view-3d.md §6 "The .vtu export"): a `voronoi3d_vtu` job on
// the build. The size estimate is requested once per finished build, as soon as it is there; "Download .vtu" then
// starts the job at once, asks first when it is large (`vtuNeedsConfirm`), or waits for an estimate still on its
// way. The job is a `useJobSlot` (polling, cancel, failure texts, the library message). The finished file is
// offered as a plain link, which the browser streams to disk (the API is same-origin with no auth header, so a
// link carries everything a request needs).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { components, paths } from "../api/generated/schema";
import { isAbort } from "../viz";
import { useJobSlot, type JobEstimate, type JobSlot } from "./decision/useJobSlot";
import { VORONOI3D_EXPIRED, VTU_EXPIRED, VTU_FAILURE, statusMessage, vtuRefusedText } from "./errors";
import { vtuNeedsConfirm } from "./voronoi3dForm";

type Voronoi3dResult = components["schemas"]["Voronoi3dResult"];

/** The download route of a done export; `satisfies` breaks the build if the contract drops it. */
const VTU_ROUTE = "/api/jobs/{job_id}/vtu" satisfies keyof paths;

export function vtuUrl(jobId: string): string {
  return VTU_ROUTE.replace("{job_id}", encodeURIComponent(jobId));
}

export interface VtuEstimateState {
  status: "loading" | "ok" | "error";
  data: JobEstimate | null;
  error: string | null;
}

export interface VtuExport {
  slot: JobSlot;
  estimate: VtuEstimateState;
  /** The refusal text when the build has more wedges than the server's cap, else null. */
  refused: string | null;
  /** "Download .vtu": start, ask first, or wait for the estimate. */
  request: () => void;
  /** The job is starting, running or waits for "Run anyway". */
  busy: boolean;
  /** A problem found when the finished file was about to be saved (expired, or the build changed). */
  saveError: string | null;
  /** Check that the finished file is still there before the browser follows the link. */
  checkSaved: (jobId: string) => Promise<boolean>;
}

const BUSY = new Set(["confirm", "starting", "active"]);

export function useVtuExport(parent: string, result: Voronoi3dResult | null): VtuExport {
  const slot = useJobSlot({
    kind: "vtu",
    failures: VTU_FAILURE,
    expired: VTU_EXPIRED,
    notFound: VORONOI3D_EXPIRED,
    needsConfirm: vtuNeedsConfirm,
  });
  const [estimate, setEstimate] = useState<VtuEstimateState>({ status: "loading", data: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const slotRef = useRef(slot);
  slotRef.current = slot;

  // A rebuild: back to idle with the new estimate. An export that runs is left to finish (it belongs to the
  // build it started from); a finished one of the old build is no longer offered.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const s = slotRef.current;
    if (s.phase !== "starting" && s.phase !== "active") s.reset();
    setSaveError(null);
  }, [parent]);

  // ---- the estimate, once per build (again only after a failed one, on the next click) ----
  useEffect(() => {
    const controller = new AbortController();
    setEstimate({ status: "loading", data: null, error: null });
    void (async () => {
      let data: JobEstimate | undefined;
      let failure: number | null = null;
      try {
        const r = await api.POST("/api/jobs/estimate", { body: { kind: "voronoi3d_vtu", parent }, signal: controller.signal });
        if (r.response.ok && r.data !== undefined) data = r.data;
        else failure = r.response.ok ? null : r.response.status;
      } catch (error) {
        if (controller.signal.aborted || isAbort(error)) return;
        failure = null;
      }
      if (controller.signal.aborted) return;
      if (data === undefined) {
        setPending(false);
        setEstimate({ status: "error", data: null, error: failure === 404 ? VORONOI3D_EXPIRED : statusMessage("vtu", failure) });
        return;
      }
      setEstimate({ status: "ok", data, error: null });
    })();
    return () => controller.abort();
  }, [parent, attempt]);

  const v = estimate.data?.vtu;
  const nWedges = v?.n_wedges ?? result?.n_wedges;
  const maxWedges = v?.max_wedges ?? result?.max_vtu_wedges;
  const over = v !== null && v !== undefined ? v.over_cap : result !== null && result.n_wedges > result.max_vtu_wedges;
  const refused = over && nWedges !== undefined && maxWedges !== undefined ? vtuRefusedText(nWedges, maxWedges) : null;

  const go = useCallback(
    (e: JobEstimate) => {
      if (e.vtu?.over_cap === true) return;
      setSaveError(null);
      slotRef.current.beginWith({ kind: "voronoi3d_vtu", parent }, e);
    },
    [parent],
  );

  // A click that waited for the estimate continues once it is there.
  useEffect(() => {
    if (!pending || estimate.status !== "ok" || estimate.data === null) return;
    setPending(false);
    go(estimate.data);
  }, [pending, estimate, go]);

  const busy = BUSY.has(slot.phase);

  const request = useCallback(() => {
    if (refused !== null || busy) return;
    if (estimate.status === "ok" && estimate.data !== null) go(estimate.data);
    else {
      setPending(true);
      if (estimate.status === "error") setAttempt((n) => n + 1);
    }
  }, [busy, estimate, go, refused]);

  const checkSaved = useCallback(async (jobId: string): Promise<boolean> => {
    setSaveError(null);
    let status: number | null = null;
    try {
      // Only the status line is wanted: the body (the file) is not read, and the stream is closed at once.
      const r = await api.GET("/api/jobs/{job_id}/vtu", { params: { path: { job_id: jobId } }, parseAs: "stream" });
      status = r.response.status;
      void r.response.body?.cancel().catch(() => undefined);
    } catch {
      status = null;
    }
    if (status !== null && status >= 200 && status < 300) return true;
    setSaveError(status === 404 ? VTU_EXPIRED : statusMessage("vtu", status));
    return false;
  }, []);

  return { slot, estimate, refused, request, busy, saveError, checkSaved };
}
