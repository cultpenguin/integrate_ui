// The data side of the 3D tab: the build form, the debounced cost estimate, the `voronoi3d` job (a
// `useJobSlot`), the column arrays of the finished job and the view state. Every request carries an
// AbortSignal, so an answer for settings or a job the user already left is never applied. The build starts
// only on the Build click. A model built before stays visible while a new one builds (design §5).
// The view state is kept per file in this tab (a small in-memory map, not the project): coming back to a
// file fetches its last model again, if the server still has the job.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import {
  ArrayError,
  defaultVoronoi3dView,
  fetchVoronoi3d,
  isAbort,
  rebaseVoronoi3dView,
  type ExploreSummary,
  type Voronoi3dData,
  type Voronoi3dUncertaintyStat,
  type Voronoi3dViewState,
} from "../viz";
import { detailOf, useJobSlot, type JobEstimate, type JobSlot } from "./decision/useJobSlot";
import { voronoi3dRefusal } from "./notInverted";
import {
  JOBS_DISABLED,
  VORONOI3D_BROWSER_MEMORY,
  VORONOI3D_CANNOT_BUILD,
  VORONOI3D_EXPIRED,
  VORONOI3D_FAILURE,
  statusMessage,
} from "./errors";
import {
  buildUncertaintyStat,
  initialBuildForm,
  isStale,
  modelsFor3d,
  toParams,
  toRequest,
  tooLargeText,
  validateBuild,
  withModel,
  type BuildErrors,
  type BuildForm,
  type SummaryModel,
  type Voronoi3dParams,
} from "./voronoi3dForm";

export type Voronoi3dResult = components["schemas"]["Voronoi3dResult"];

/** Re-estimate this long after the last valid change. */
export const ESTIMATE_DEBOUNCE_MS = 300;

export interface Built {
  jobId: string;
  params: Voronoi3dParams;
  data: Voronoi3dData;
  /** Null when the model was restored from an earlier visit (the status is not fetched again). */
  result: Voronoi3dResult | null;
  /** The build was started from the `Uncertainty statistic` select (design §3.1 row 2), not by Build or a restore. */
  fromUncertaintySelect: boolean;
}

export interface EstimateState {
  status: "idle" | "loading" | "ok" | "error";
  /** The last estimate that arrived (kept while the next one loads). */
  data: JobEstimate | null;
  error: string | null;
}

interface Remembered {
  jobId: string;
  params: Voronoi3dParams;
  result: Voronoi3dResult | null;
  form: BuildForm;
  view: Voronoi3dViewState | null;
}

const remembered = new Map<string, Remembered>();

/** Drop the remembered models of every file (the project closed). */
export function forgetVoronoi3dBuilds(): void {
  remembered.clear();
}

export interface Voronoi3dApi {
  models: SummaryModel[];
  model: SummaryModel | undefined;
  form: BuildForm | null;
  errors: BuildErrors;
  /** The parameters of a valid form, else null. */
  params: Voronoi3dParams | null;
  setField: (patch: Partial<Omit<BuildForm, "model">>) => void;
  setModel: (index: number) => void;
  estimate: EstimateState;
  /** The server has no job routes (404). */
  jobsDisabled: boolean;
  /** The last estimate says the settings are above the server's cap. */
  overCap: boolean;
  slot: JobSlot;
  busy: boolean;
  canBuild: boolean;
  build: () => void;
  built: Built | null;
  /** The arrays of a finished job are being fetched. */
  loadingData: boolean;
  dataError: string | null;
  stale: boolean;
  view: Voronoi3dViewState | null;
  setView: (update: (v: Voronoi3dViewState) => Voronoi3dViewState) => void;
  /**
   * Design §3.1 row 2: rebuild the shown model (its parameters, not the form's) with another uncertainty statistic.
   * Runs in the build's job slot; the view is rebased when it is done.
   */
  rebuildWithUncertainty: (stat: Voronoi3dUncertaintyStat) => void;
  /** The statistic of such a rebuild while it runs (the select shows it); null otherwise, also after Cancel or failure. */
  pendingUncertaintyStat: Voronoi3dUncertaintyStat | null;
}

function arrayErrorText(error: unknown): string {
  if (error instanceof RangeError) return VORONOI3D_BROWSER_MEMORY;
  if (error instanceof ArrayError) {
    if (error.kind === "status") {
      if (error.status === 404) return VORONOI3D_EXPIRED;
      if (error.status === 409) return VORONOI3D_FAILURE.library_error ?? VORONOI3D_CANNOT_BUILD;
      return statusMessage("voronoi3d", error.status);
    }
    if (error.kind === "network") return statusMessage("voronoi3d", null);
  }
  return "The array data could not be read";
}

const BUSY = new Set(["estimating", "confirm", "starting", "active"]);

export function useVoronoi3d(path: string, summary: ExploreSummary | null): Voronoi3dApi {
  const models = useMemo(() => modelsFor3d(summary), [summary]);
  const memory = remembered.get(path);
  const [edits, setEdits] = useState<BuildForm | null>(() => memory?.form ?? null);
  const form = useMemo(() => edits ?? initialBuildForm(models), [edits, models]);
  const model = models.find((m) => m.index === form?.model) ?? models[0];
  const nTotal = summary?.n_soundings ?? 1;
  const errors = useMemo<BuildErrors>(() => (form === null ? {} : validateBuild(form, model, nTotal)), [form, model, nTotal]);
  const params = useMemo(() => (form === null ? null : toParams(form, errors)), [form, errors]);
  const paramsKey = params === null ? null : JSON.stringify(params);

  const [estimate, setEstimate] = useState<EstimateState>({ status: "idle", data: null, error: null });
  const [jobsDisabled, setJobsDisabled] = useState(false);
  const suggested = estimate.data?.voronoi3d?.suggested_stride ?? 1;
  const slot = useJobSlot({
    kind: "voronoi3d",
    expired: VORONOI3D_EXPIRED,
    failures: { ...VORONOI3D_FAILURE, too_large: tooLargeText(suggested) },
    // None of the stride's soundings was inverted in the POST's run (design inversion-rejection §8).
    refusal: voronoi3dRefusal,
  });

  const [built, setBuilt] = useState<Built | null>(null);
  const [view, setViewState] = useState<Voronoi3dViewState | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const editsRef = useRef(edits);
  editsRef.current = edits;
  const prefilled = useRef(memory !== undefined);
  const buildParams = useRef<Voronoi3dParams | null>(null);
  /** The running build was started from the `Uncertainty statistic` select (§3.1 row 2). */
  const fromSelect = useRef(false);

  const setField = useCallback(
    (patch: Partial<Omit<BuildForm, "model">>) => {
      setEdits((e) => {
        const base = e ?? initialBuildForm(models);
        if (base === null) return e;
        return { ...base, ...patch, ...(patch.stride === undefined ? {} : { strideEdited: true }) };
      });
    },
    [models],
  );

  const setModel = useCallback(
    (index: number) => {
      const next = models.find((m) => m.index === index);
      if (next === undefined) return;
      setEdits((e) => {
        const base = e ?? initialBuildForm(models);
        return base === null ? e : withModel(base, next);
      });
    },
    [models],
  );

  // ---- the debounced estimate ----
  useEffect(() => {
    if (paramsKey === null || params === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setEstimate((s) => ({ ...s, status: "loading", error: null }));
      void (async () => {
        let data: JobEstimate | undefined;
        let failure: number | null = null;
        let detail: string | null = null;
        try {
          const r = await api.POST("/api/jobs/estimate", { body: toRequest(params, path), signal: controller.signal });
          if (r.response.ok && r.data !== undefined) data = r.data;
          else {
            failure = r.response.ok ? null : r.response.status;
            detail = detailOf(r.error);
          }
        } catch (error) {
          if (controller.signal.aborted || isAbort(error)) return;
          failure = null;
        }
        if (controller.signal.aborted) return;
        if (data === undefined) {
          if (failure === 404) setJobsDisabled(true);
          setEstimate((s) => ({
            ...s,
            status: "error",
            error:
              failure === 404
                ? JOBS_DISABLED
                : failure === 409
                  ? (voronoi3dRefusal(failure, detail) ?? VORONOI3D_CANNOT_BUILD)
                  : statusMessage("voronoi3d", failure),
          }));
          return;
        }
        setEstimate({ status: "ok", data, error: null });
        // The first estimate fills in its suggested stride, until the user edits the field.
        const s = data.voronoi3d?.suggested_stride;
        if (!prefilled.current && s !== undefined) {
          prefilled.current = true;
          const current = editsRef.current;
          if (current === null || !current.strideEdited) {
            const stride = String(Math.max(1, Math.min(s, nTotal)));
            setEdits((e) => {
              const base = e ?? initialBuildForm(models);
              return base === null || base.strideEdited ? e : { ...base, stride };
            });
          }
        }
      })();
    }, ESTIMATE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `params` follows `paramsKey`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey, path]);

  const overCap = estimate.data?.voronoi3d?.over_cap === true;
  const busy = BUSY.has(slot.phase);
  const canBuild = params !== null && !overCap && !busy && !jobsDisabled;

  const [pendingUnc, setPendingUnc] = useState<Voronoi3dUncertaintyStat | null>(null);

  const build = useCallback(() => {
    if (!canBuild || params === null) return;
    // `auto`, or the shown model's statistic while the form asks for the same model (design §0); not a form field.
    const uncertainty = buildUncertaintyStat(params.model, built === null ? null : { params: built.params, meta: built.data.meta });
    buildParams.current = { ...params, uncertainty_stat: uncertainty };
    fromSelect.current = false;
    setPendingUnc(null);
    setDataError(null);
    slot.begin(toRequest(params, path, uncertainty));
  }, [built, canBuild, params, path, slot]);

  // Design §3.1 row 2: the shown model's parameters (unapplied form edits stay unapplied) and the chosen statistic.
  const rebuildWithUncertainty = useCallback(
    (stat: Voronoi3dUncertaintyStat) => {
      if (built === null || busy || jobsDisabled || stat === built.data.meta.uncertainty_stat) return;
      const p: Voronoi3dParams = { ...built.params, uncertainty_stat: stat };
      buildParams.current = p;
      fromSelect.current = true;
      setPendingUnc(stat);
      setDataError(null);
      slot.begin(toRequest(p, path, stat));
    },
    [built, busy, jobsDisabled, path, slot],
  );

  // ---- the arrays of a finished job (or of the model remembered for this file) ----
  const adopt = useCallback(
    (
      jobId: string,
      p: Voronoi3dParams,
      result: Voronoi3dResult | null,
      data: Voronoi3dData,
      rememberedView: Voronoi3dViewState | null,
      fromUncertaintySelect: boolean,
    ) => {
      // `class_id` (design §7, additive) exactly with `P`: the probability of that class
      const grid: Voronoi3dViewState["grid"] & { class_id?: number | null } = {
        im: p.model,
        key: p.stat,
        ...(p.stat === "P" && p.class_id !== null && p.class_id !== undefined ? { class_id: p.class_id } : {}),
        stride: p.stride,
        n_total: data.meta.n_soundings,
        iz_step: p.iz_step,
        z_max: p.z_max ?? null,
        r_max: p.r_max,
      };
      setBuilt({ jobId, params: p, data, result, fromUncertaintySelect });
      // The first build takes the defaults; a rebuild keeps what it can (design §5).
      setViewState((prev) => {
        const before = prev ?? rememberedView;
        if (before === null) return defaultVoronoi3dView(data, path, grid);
        const next = rebaseVoronoi3dView(before, data, path, grid);
        // Another class is another quantity: the opaque range resets to the full extent (design §5).
        const was = (before.grid as { class_id?: number | null }).class_id ?? null;
        return was === (grid.class_id ?? null) ? next : { ...next, threshold: defaultVoronoi3dView(data, path, grid).threshold };
      });
    },
    [path],
  );

  const doneId = slot.phase === "done" ? slot.status?.id : undefined;
  const doneStatus = slot.status;
  useEffect(() => {
    if (doneId === undefined) return;
    const p = doneStatus?.voronoi3d_params ?? buildParams.current;
    if (p === null || p === undefined) return;
    const result = doneStatus?.voronoi3d_result ?? null;
    const viaSelect = fromSelect.current;
    const controller = new AbortController();
    setLoadingData(true);
    setDataError(null);
    fetchVoronoi3d(doneId, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setLoadingData(false);
        adopt(doneId, p, result, data, null, viaSelect);
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error)) return;
        setLoadingData(false);
        setDataError(arrayErrorText(error));
      },
    );
    return () => controller.abort();
    // `doneStatus` follows the job id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneId, adopt]);

  // Coming back to a file: its last model, if the server still keeps the job.
  useEffect(() => {
    const m = remembered.get(path);
    if (m === undefined) return;
    const controller = new AbortController();
    setLoadingData(true);
    fetchVoronoi3d(m.jobId, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setLoadingData(false);
        adopt(m.jobId, m.params, m.result, data, m.view, false);
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error)) return;
        setLoadingData(false);
        remembered.delete(path);
        setDataError(arrayErrorText(error));
      },
    );
    return () => controller.abort();
  }, [path, adopt]);

  // Remember the model and its view for this file.
  useEffect(() => {
    if (built === null || form === null) return;
    remembered.set(path, { jobId: built.jobId, params: built.params, result: built.result, form, view });
  }, [built, form, path, view]);

  const setView = useCallback((update: (v: Voronoi3dViewState) => Voronoi3dViewState) => {
    setViewState((v) => (v === null ? v : update(v)));
  }, []);

  // The select shows a chosen statistic only while its build runs and its arrays load; after Cancel, a failure or a
  // refusal it shows the shown model's statistic again (design §3.1).
  const switching = busy || loadingData || (slot.phase === "done" && slot.status?.id !== built?.jobId && dataError === null);
  const pendingUncertaintyStat = pendingUnc !== null && switching ? pendingUnc : null;

  return {
    rebuildWithUncertainty,
    pendingUncertaintyStat,
    models,
    model,
    form,
    errors,
    params,
    setField,
    setModel,
    estimate,
    jobsDisabled,
    overCap,
    slot,
    busy,
    canBuild,
    build,
    built,
    loadingData,
    dataError,
    stale: isStale(built?.params ?? null, params),
    view,
    setView,
  };
}
