// The decision view as one state machine: question -> probability map -> region -> volume -> record.
// The three jobs are `useJobSlot`s; everything derived from a finished job (the map, the mask, the
// outline) is fetched in an effect keyed on that job with an AbortController, so an answer for a job
// the user already replaced is never applied. The selection (focus, region) is the viz store only.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import type { components } from "../../api/generated/schema";
import {
  clearRegion,
  fetchJobMap,
  fetchJobMask,
  fetchJobPolygon,
  isAbort,
  setDecisionRegion,
  useSelection,
  type ExploreSummary,
  type MapArray,
} from "../../viz";
import { RESULT_EXPIRED, statusMessage } from "../errors";
import { decisionRefusal, postNameOf } from "../notInverted";
import {
  areaToM2,
  blankConstraint,
  initialForm,
  isValid,
  metricSentence,
  questionSentence,
  toMetric,
  toQuery,
  validateForm,
  type AreaUnit,
  type ConstraintForm,
  type FieldErrors,
  type QuestionForm,
} from "./question";
import { useJobSlot, type JobSlot } from "./useJobSlot";

export type DecisionRecord = components["schemas"]["DecisionRecord"];

export const MAX_REGION_INDICES = 200_000;
export const MAX_RECORDS = 20;
export const P_MIN_DEFAULT = 0.5;

export interface RegionOptions {
  /** `coherent`: find_coherent_area on the probability map; `lasso`: the region drawn on the map. */
  mode: "coherent" | "lasso";
  /** `click`: the focused sounding is the seed; `max`: the sounding of highest probability. */
  seed: "click" | "max";
  pMin: number;
  maxArea: string;
  unit: AreaUnit;
}

export interface Geometry {
  rings: number[][][];
  marker: { x: number; y: number } | null;
}

export interface SessionRecord {
  key: number;
  record: DecisionRecord;
  /** The question in the user's words (class names), as it was asked. */
  label: string;
}

export interface RecordsApi {
  records: SessionRecord[];
  add: (record: DecisionRecord, label: string) => void;
  remove: (key: number) => void;
  clearAll: () => void;
}

export function useRecords(): RecordsApi {
  const [records, setRecords] = useState<SessionRecord[]>([]);
  const next = useRef(1);
  const add = useCallback((record: DecisionRecord, label: string) => {
    setRecords((r) => [...r, { key: next.current++, record, label }].slice(-MAX_RECORDS));
  }, []);
  const remove = useCallback((key: number) => setRecords((r) => r.filter((x) => x.key !== key)), []);
  const clearAll = useCallback(() => setRecords([]), []);
  return { records, add, remove, clearAll };
}

export interface DecisionApi {
  models: ExploreSummary["models"];
  form: QuestionForm;
  errors: FieldErrors[];
  valid: boolean;
  sentence: string;
  /** Texts of the question that was asked (the form may have been edited since). */
  asked: { sentence: string; metricSentence: string } | null;
  updateConstraint: (index: number, patch: Partial<ConstraintForm>) => void;
  addConstraint: () => void;
  removeConstraint: (index: number) => void;
  /** Estimate and run the question. */
  run: () => void;
  query: JobSlot;
  pMap: MapArray | null;
  mapError: string | null;
  regionOptions: RegionOptions;
  setRegionOptions: (patch: Partial<RegionOptions>) => void;
  region: JobSlot;
  geometry: Geometry | null;
  geometryError: string | null;
  /** Why the volume cannot be run now (no finished region, no lasso), or null. */
  volumeBlocker: string | null;
  /** Why the region cannot be built now (no seed, no lasso, too many soundings), or null. */
  regionBlocker: string | null;
  runRegion: () => void;
  volume: JobSlot;
  runVolume: () => void;
  focus: number | null;
  /** The notice after a result expired, kept until the next run. */
  notice: string | null;
  startOver: () => void;
  saveRecord: (notes: string) => void;
  recordStatus: "idle" | "saving" | "saved" | "error";
  recordError: string | null;
  recordsApi: RecordsApi;
}

const MAX_AREA_ERROR = "The maximum area must be a positive number";

export function useDecision(path: string, summary: ExploreSummary | null, recordsApi: RecordsApi): DecisionApi {
  const models = useMemo(() => summary?.models ?? [], [summary]);
  const selection = useSelection();
  const [edits, setEdits] = useState<QuestionForm | null>(null);
  const form = useMemo(() => edits ?? initialForm(models), [edits, models]);
  const errors = useMemo(() => validateForm(form, models), [form, models]);
  const valid = isValid(errors);
  const sentence = useMemo(() => questionSentence(form, models), [form, models]);

  // Subset runs (design inversion-rejection §8): the 409s of a POST with no inverted sounding, or a seed outside the run.
  const refusal = useMemo(() => decisionRefusal(postNameOf(path)), [path]);
  const query = useJobSlot({ refusal });
  const region = useJobSlot({ refusal });
  const volume = useJobSlot({ refusal });
  const [asked, setAsked] = useState<{ sentence: string; metricSentence: string; form: QuestionForm } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [pMap, setPMap] = useState<MapArray | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [regionOptions, setOptions] = useState<RegionOptions>({ mode: "coherent", seed: "click", pMin: P_MIN_DEFAULT, maxArea: "", unit: "ha" });
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [geometryError, setGeometryError] = useState<string | null>(null);
  const [recordStatus, setRecordStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [recordError, setRecordError] = useState<string | null>(null);

  // ---- form edits ----
  const edit = useCallback(
    (fn: (f: QuestionForm) => QuestionForm) => setEdits((e) => fn(e ?? initialForm(models))),
    [models],
  );
  const updateConstraint = useCallback(
    (index: number, patch: Partial<ConstraintForm>) =>
      edit((f) => ({ constraints: f.constraints.map((c, i) => (i === index ? { ...c, ...patch } : c)) })),
    [edit],
  );
  const addConstraint = useCallback(
    () => edit((f) => (f.constraints.length >= 3 ? f : { constraints: [...f.constraints, blankConstraint(models[0])] })),
    [edit, models],
  );
  const removeConstraint = useCallback(
    (index: number) => edit((f) => (f.constraints.length <= 1 ? f : { constraints: f.constraints.filter((_, i) => i !== index) })),
    [edit],
  );

  // ---- a result that expired sends the user back to the question, keeping the form ----
  const startOver = useCallback(() => {
    volume.reset();
    region.reset();
    query.reset();
    setPMap(null);
    setGeometry(null);
    clearRegion();
    setAsked(null);
    setRecordStatus("idle");
  }, [query, region, volume]);

  const expired = query.phase === "expired" || region.phase === "expired" || volume.phase === "expired";
  useEffect(() => {
    if (!expired) return;
    startOver();
    setNotice(RESULT_EXPIRED);
  }, [expired, startOver]);

  // ---- step 1: run the question ----
  const run = useCallback(() => {
    if (!valid) return;
    volume.reset();
    region.reset();
    setPMap(null);
    setGeometry(null);
    clearRegion();
    setNotice(null);
    setRecordStatus("idle");
    setAsked({ sentence, metricSentence: metricSentence(form, models), form });
    query.begin({ kind: "query", path, query: toQuery(form, models) });
  }, [form, models, path, query, region, sentence, valid, volume]);

  const queryId = query.phase === "done" ? query.status?.id : undefined;
  useEffect(() => {
    if (queryId === undefined) return;
    const controller = new AbortController();
    setMapError(null);
    fetchJobMap(queryId, controller.signal).then(
      (map) => {
        if (!controller.signal.aborted) setPMap(map);
      },
      (error: unknown) => {
        if (isAbort(error) || controller.signal.aborted) return;
        setMapError(statusMessageOf(error));
      },
    );
    return () => controller.abort();
  }, [queryId]);

  // ---- step 4: the region ----
  const setRegionOptions = useCallback((patch: Partial<RegionOptions>) => setOptions((o) => ({ ...o, ...patch })), []);

  const regionBlocker = ((): string | null => {
    if (regionOptions.mode === "lasso") {
      const r = selection.region;
      if (r === undefined || r.source === "decision") return "Draw a lasso or a box on the map first: the region is the soundings inside it";
      if (r.count > MAX_REGION_INDICES) return `The region has more than ${MAX_REGION_INDICES} soundings: draw a smaller one`;
      return null;
    }
    if (regionOptions.seed === "click" && selection.focus === null) return "Click a sounding on the map to use it as the seed, or choose the highest probability";
    if (regionOptions.maxArea.trim() !== "") {
      const v = Number(regionOptions.maxArea);
      if (!Number.isFinite(v) || v <= 0 || areaToM2(v, regionOptions.unit) > 1e13) return MAX_AREA_ERROR;
    }
    return null;
  })();

  const runRegion = useCallback(() => {
    const parent = query.status?.id;
    if (parent === undefined || regionBlocker !== null || query.phase !== "done") return;
    volume.reset();
    setGeometry(null);
    setGeometryError(null);
    setRecordStatus("idle");
    if (regionOptions.mode === "lasso") {
      region.reset();
      return; // the lasso region is used as it is by the volume job
    }
    clearRegion();
    const area = regionOptions.maxArea.trim() === "" ? undefined : areaToM2(Number(regionOptions.maxArea), regionOptions.unit);
    region.begin({
      kind: "region",
      parent,
      p_min: regionOptions.pMin,
      ...(regionOptions.seed === "click" && selection.focus !== null ? { seed_index: selection.focus } : {}),
      ...(area === undefined ? {} : { max_area_m2: area }),
    });
  }, [query.phase, query.status, region, regionBlocker, regionOptions, selection.focus, volume]);

  const regionId = region.phase === "done" ? region.status?.id : undefined;
  const pMapRef = useRef(pMap);
  pMapRef.current = pMap;
  const regionResult = region.status?.region_result ?? null;
  useEffect(() => {
    if (regionId === undefined) return;
    const map = pMapRef.current;
    if (map === null) return;
    const controller = new AbortController();
    setGeometryError(null);
    Promise.all([fetchJobMask(regionId, controller.signal), fetchJobPolygon(regionId, controller.signal)]).then(
      ([mask, polygon]) => {
        if (controller.signal.aborted) return;
        setDecisionRegion(mask.mask, { stride: map.meta.stride, nTotal: map.meta.nTotal }, map.n);
        setGeometry({ rings: polygon.rings, marker: regionResult === null ? null : { x: regionResult.x_center, y: regionResult.y_center } });
      },
      (error: unknown) => {
        if (!isAbort(error) && !controller.signal.aborted) setGeometryError(statusMessageOf(error));
      },
    );
    return () => controller.abort();
    // `regionResult` follows the same job id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionId, pMap]);

  // ---- step 5: the volume ----
  const volumeBlocker = ((): string | null => {
    if (query.phase !== "done") return "Run the question first";
    if (regionOptions.mode === "lasso") return regionBlocker;
    if (region.phase !== "done") return "Build the coherent area first";
    return null;
  })();

  const runVolume = useCallback(() => {
    const first = query.status?.id;
    if (first === undefined || asked === null) return;
    const metric = toMetric(asked.form, models);
    if (metric === null) return;
    setRecordStatus("idle");
    if (regionOptions.mode === "lasso") {
      const r = selection.region;
      const map = pMapRef.current;
      if (r === undefined || map === null || r.source === "decision" || r.count > MAX_REGION_INDICES) return;
      const indices: number[] = [];
      for (let i = 0; i < r.mask.length; i++) if (r.mask[i] === 1) indices.push(i * map.meta.stride);
      volume.begin({ kind: "volume", parent: first, metric, percentiles: [5, 50, 95], region: { indices } });
      return;
    }
    const regionJob = region.status?.id;
    if (regionJob === undefined || region.phase !== "done") return;
    volume.begin({ kind: "volume", parent: regionJob, metric, percentiles: [5, 50, 95], region: { from_region_job: regionJob } });
  }, [asked, models, query.status, region.phase, region.status, regionOptions.mode, selection.region, volume]);

  // ---- step 6: the record ----
  const saveRecord = useCallback(
    (notes: string) => {
      const queryJob = query.status?.id;
      const volumeJob = volume.status?.id;
      if (queryJob === undefined || query.phase !== "done") return;
      setRecordStatus("saving");
      setRecordError(null);
      void (async () => {
        let record: DecisionRecord | undefined;
        let failure: number | null = null;
        try {
          const r = await api.POST("/api/decision/record", {
            body: {
              query_job: queryJob,
              notes: notes.slice(0, 2000),
              ...(regionOptions.mode === "coherent" && region.phase === "done" && region.status !== null ? { region_job: region.status.id } : {}),
              ...(volumeJob !== undefined && volume.phase === "done" ? { volume_job: volumeJob } : {}),
            },
          });
          if (r.response.ok && r.data !== undefined) record = r.data;
          else failure = r.response.ok ? null : r.response.status;
        } catch {
          failure = null;
        }
        if (record === undefined) {
          setRecordStatus("error");
          setRecordError(statusMessage("decision", failure));
          if (failure === 404) setNotice(RESULT_EXPIRED);
          return;
        }
        recordsApi.add(record, asked?.sentence ?? record.question_text);
        setRecordStatus("saved");
      })();
    },
    [asked, query.phase, query.status, recordsApi, region.phase, region.status, regionOptions.mode, volume.phase, volume.status],
  );

  // A new file starts clean: this hook lives in a panel keyed by the file, so only the store needs a reset
  // when the panel goes away.
  useEffect(() => () => clearRegion(), []);

  return {
    models,
    form,
    errors,
    valid,
    sentence,
    asked: asked === null ? null : { sentence: asked.sentence, metricSentence: asked.metricSentence },
    updateConstraint,
    addConstraint,
    removeConstraint,
    run,
    query,
    pMap,
    mapError,
    regionOptions,
    setRegionOptions,
    region,
    geometry,
    geometryError,
    regionBlocker,
    runRegion,
    volume,
    runVolume,
    volumeBlocker,
    focus: selection.focus,
    notice,
    startOver,
    saveRecord,
    recordStatus,
    recordError,
    recordsApi,
  };
}

function statusMessageOf(error: unknown): string {
  const status = error !== null && typeof error === "object" && "status" in error ? (error as { status: number | null }).status : null;
  return status === 404 ? RESULT_EXPIRED : statusMessage("job", status);
}
