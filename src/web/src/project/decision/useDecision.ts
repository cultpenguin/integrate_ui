// The decision view as one state machine (owner's design 2026-11-19, after the library's raw-material example
// gallery/85_rawmaterial): step 1 (optional) chooses the AREA: the whole survey, a coherent area grown from a
// clicked sounding on a probability map (question -> map -> click -> area, re-grown by itself when the seed or the
// cut-off changes), or the user's lasso; step 2 is the VOLUME question (the thickness of one material, summed over
// the area as 5th/50th/95th percentile volumes). The jobs are `useJobSlot`s; everything derived from a finished job
// (the map, the mask, the outline) is fetched in an effect keyed on that job with an AbortController, so an answer
// for a job the user already replaced is never applied. The selection (focus, region) is the viz store only.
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
import { regionIndices } from "../../viz/regionData";
import { RESULT_EXPIRED, statusMessage } from "../errors";
import { decisionRefusal, postNameOf } from "../notInverted";
import {
  areaToM2,
  blankConstraint,
  defaultAreaQuestion,
  defaultMetricForm,
  isValid,
  questionSentence,
  toMetric,
  toQuery,
  validateForm,
  volumeSentence,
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
/** A new seed or cut-off waits this long before the coherent area is grown again (a slider drag sends many). */
export const REGROW_DELAY_MS = 350;

/** Step 1: where the volume is summed. */
export type AreaMode = "whole" | "coherent" | "lasso";

export interface RegionOptions {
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
  /** What was measured where, in the user's words (file, area, material). */
  label: string;
  /** The area in words (`whole survey`, `coherent area P >= 0.5`, `lasso`). */
  area: string;
}

export interface RecordsApi {
  records: SessionRecord[];
  add: (record: DecisionRecord, label: string, area: string) => void;
  remove: (key: number) => void;
  clearAll: () => void;
}

export function useRecords(): RecordsApi {
  const [records, setRecords] = useState<SessionRecord[]>([]);
  const next = useRef(1);
  const add = useCallback((record: DecisionRecord, label: string, area: string) => {
    setRecords((r) => [...r, { key: next.current++, record, label, area }].slice(-MAX_RECORDS));
  }, []);
  const remove = useCallback((key: number) => setRecords((r) => r.filter((x) => x.key !== key)), []);
  const clearAll = useCallback(() => setRecords([]), []);
  return { records, add, remove, clearAll };
}

export interface DecisionApi {
  models: ExploreSummary["models"];
  // ---- step 1: the area ----
  area: AreaMode;
  setArea: (mode: AreaMode) => void;
  /** The area in words, for the volume sentence. */
  areaText: string;
  form: QuestionForm;
  errors: FieldErrors[];
  valid: boolean;
  sentence: string;
  /** The question that was asked (the form may have been edited since). */
  asked: { sentence: string } | null;
  updateConstraint: (index: number, patch: Partial<ConstraintForm>) => void;
  /** Replace the whole question (an LLM's answer the user then checks). */
  setQuestionForm: (form: QuestionForm) => void;
  addConstraint: () => void;
  removeConstraint: (index: number) => void;
  /** Estimate and run the probability question. */
  run: () => void;
  query: JobSlot;
  pMap: MapArray | null;
  mapError: string | null;
  regionOptions: RegionOptions;
  setRegionOptions: (patch: Partial<RegionOptions>) => void;
  region: JobSlot;
  geometry: Geometry | null;
  geometryError: string | null;
  /** Why the coherent area cannot be grown now (no seed clicked, a bad maximum area), or null. */
  regionBlocker: string | null;
  /** The maximum area is not a positive number (shown at the field), or null. */
  maxAreaError: string | null;
  /** Why the lasso cannot be used (none drawn, too large), or null. */
  lassoBlocker: string | null;
  /** Soundings in the user's lasso or box (null: none). */
  lassoCount: number | null;
  focus: number | null;
  // ---- step 2: the volume ----
  metricForm: QuestionForm;
  metricErrors: FieldErrors[];
  metricSentence: string;
  updateMetric: (patch: Partial<ConstraintForm>) => void;
  /** Replace the volume question (an LLM's answer the user then checks). */
  setMetricForm: (form: QuestionForm) => void;
  volume: JobSlot;
  runVolume: () => void;
  /** Why the volume cannot be computed now, or null. */
  volumeBlocker: string | null;
  /** What the finished volume was the volume of, and where (texts as they were when it ran). */
  volumeAsked: { sentence: string; area: string } | null;
  // ---- record ----
  /** The notice after a result expired, kept until the next run. */
  notice: string | null;
  startOver: () => void;
  saveRecord: (notes: string) => void;
  recordStatus: "idle" | "saving" | "saved" | "error";
  recordError: string | null;
  recordsApi: RecordsApi;
}

const MAX_AREA_ERROR = "The maximum area must be a positive number";

function maxAreaM2(o: RegionOptions): number | null | "bad" {
  if (o.maxArea.trim() === "") return null;
  const v = Number(o.maxArea);
  if (!Number.isFinite(v) || v <= 0 || areaToM2(v, o.unit) > 1e13) return "bad";
  return areaToM2(v, o.unit);
}

/**
 * `exploreMap`: the Explore map of the same file; a lasso drawn there (or on the probability map) is a mask over
 * its points, every `stride`th sounding.
 */
export function useDecision(path: string, summary: ExploreSummary | null, recordsApi: RecordsApi, exploreMap: MapArray | null = null): DecisionApi {
  const models = useMemo(() => summary?.models ?? [], [summary]);
  const selection = useSelection();
  const [area, setAreaState] = useState<AreaMode>("whole");

  // ---- step 1 form ----
  const [edits, setEdits] = useState<QuestionForm | null>(null);
  const form = useMemo(() => edits ?? defaultAreaQuestion(models), [edits, models]);
  const errors = useMemo(() => validateForm(form, models), [form, models]);
  const valid = isValid(errors);
  const sentence = useMemo(() => questionSentence(form, models), [form, models]);

  // ---- step 2 form ----
  const [metricEdits, setMetricEdits] = useState<QuestionForm | null>(null);
  const metricForm = useMemo(() => metricEdits ?? defaultMetricForm(models), [metricEdits, models]);
  const metricErrors = useMemo(() => validateForm(metricForm, models), [metricForm, models]);
  const metricValid = isValid(metricErrors);
  const metricText = useMemo(() => volumeSentence(metricForm, models), [metricForm, models]);

  // Subset runs (design inversion-rejection §8): the 409s of a POST with no inverted sounding, or a seed outside the run.
  const refusal = useMemo(() => decisionRefusal(postNameOf(path)), [path]);
  const query = useJobSlot({ refusal });
  const region = useJobSlot({ refusal });
  const volume = useJobSlot({ refusal });
  const [asked, setAsked] = useState<{ sentence: string } | null>(null);
  const [volumeAsked, setVolumeAsked] = useState<{ sentence: string; area: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [pMap, setPMap] = useState<MapArray | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [regionOptions, setOptions] = useState<RegionOptions>({ pMin: P_MIN_DEFAULT, maxArea: "", unit: "ha" });
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [geometryError, setGeometryError] = useState<string | null>(null);
  const [recordStatus, setRecordStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [recordError, setRecordError] = useState<string | null>(null);

  // ---- form edits ----
  const edit = useCallback(
    (fn: (f: QuestionForm) => QuestionForm) => setEdits((e) => fn(e ?? defaultAreaQuestion(models))),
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
  const updateMetric = useCallback(
    (patch: Partial<ConstraintForm>) =>
      setMetricEdits((e) => {
        const f = e ?? defaultMetricForm(models);
        return { constraints: f.constraints.map((c, i) => (i === 0 ? { ...c, ...patch } : c)) };
      }),
    [models],
  );

  // ---- a result that expired sends the user back, keeping the forms ----
  const startOver = useCallback(() => {
    volume.reset();
    region.reset();
    query.reset();
    setPMap(null);
    setGeometry(null);
    clearRegion();
    setAsked(null);
    setVolumeAsked(null);
    setRecordStatus("idle");
  }, [query, region, volume]);

  const expired = query.phase === "expired" || region.phase === "expired" || volume.phase === "expired";
  useEffect(() => {
    if (!expired) return;
    startOver();
    setNotice(RESULT_EXPIRED);
  }, [expired, startOver]);

  const setArea = useCallback(
    (mode: AreaMode) => {
      setAreaState(mode);
      volume.reset();
      setVolumeAsked(null);
      setRecordStatus("idle");
    },
    [volume],
  );

  // ---- step 1: the probability question ----
  const run = useCallback(() => {
    if (!valid) return;
    volume.reset();
    region.reset();
    setPMap(null);
    setGeometry(null);
    clearRegion();
    setNotice(null);
    setRecordStatus("idle");
    setVolumeAsked(null);
    setAsked({ sentence });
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

  // ---- step 1: the coherent area, grown again by itself when the seed (the clicked sounding) or the cut-off changes ----
  const setRegionOptions = useCallback((patch: Partial<RegionOptions>) => setOptions((o) => ({ ...o, ...patch })), []);
  const maxArea = maxAreaM2(regionOptions);

  const regionBlocker = ((): string | null => {
    if (query.phase !== "done" || pMap === null) return "Run the question first";
    if (selection.focus === null) return "Click a sounding on the map: the area grows from there";
    if (maxArea === "bad") return MAX_AREA_ERROR;
    return null;
  })();

  const parentId = query.phase === "done" ? (query.status?.id ?? null) : null;
  const seed = selection.focus;
  const lastGrown = useRef<string | null>(null);
  useEffect(() => {
    if (area !== "coherent" || parentId === null || pMap === null || seed === null || maxArea === "bad") return;
    const key = `${parentId}|${seed}|${regionOptions.pMin}|${maxArea ?? ""}`;
    if (key === lastGrown.current) return;
    const id = setTimeout(() => {
      lastGrown.current = key;
      volume.reset();
      setVolumeAsked(null);
      setGeometryError(null);
      setRecordStatus("idle");
      region.begin({
        kind: "region",
        parent: parentId,
        p_min: regionOptions.pMin,
        seed_index: seed,
        ...(maxArea === null ? {} : { max_area_m2: maxArea }),
      });
    }, REGROW_DELAY_MS);
    return () => clearTimeout(id);
    // `region` and `volume` are stable slots; the key guards against growing the same area twice
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [area, parentId, pMap, seed, regionOptions.pMin, maxArea]);
  // a new question starts a new chain of areas
  useEffect(() => {
    lastGrown.current = null;
  }, [parentId]);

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

  // ---- step 1: the user's lasso or box (drawn on the Explore map or the probability map) ----
  const lassoMap = pMap ?? exploreMap;
  const userRegion = selection.region !== undefined && selection.region.source !== "decision" ? selection.region : undefined;
  const lassoValid = userRegion !== undefined && lassoMap !== null && userRegion.mask.length === lassoMap.n;
  const lassoCount = lassoValid ? userRegion.count : null;
  const lassoBlocker = ((): string | null => {
    if (!lassoValid) return "Draw a lasso or a box on the Explore map (or on the probability map) first";
    if (userRegion.count > MAX_REGION_INDICES) return `The region has more than ${MAX_REGION_INDICES} soundings: draw a smaller one`;
    return null;
  })();

  // ---- step 2: the volume ----
  const rr = region.status?.region_result;
  const areaText = ((): string => {
    if (area === "whole") return "whole survey";
    if (area === "lasso") return lassoCount === null ? "lasso" : `lasso of ${lassoCount} soundings`;
    if (region.phase === "done" && rr !== undefined && rr !== null) return `coherent area with P >= ${rr.p_min}`;
    return "coherent area";
  })();

  const volumeBlocker = ((): string | null => {
    if (!metricValid) return "Fix the marked fields of the volume question";
    if (area === "lasso") return lassoBlocker;
    if (area === "coherent") {
      if (query.phase !== "done") return "Step 1: run the question, then click a starting point on the map";
      if (region.phase !== "done") return "Step 1: click a starting point on the probability map to get the coherent area";
    }
    return null;
  })();

  const runVolume = useCallback(() => {
    if (volumeBlocker !== null) return;
    const metric = toMetric(metricForm, models);
    if (metric === null) return;
    setRecordStatus("idle");
    setVolumeAsked({ sentence: metricText, area: areaText });
    const base = { kind: "volume" as const, metric, percentiles: [5, 50, 95] };
    if (area === "whole") {
      volume.begin({ ...base, path, region: { whole: true } });
      return;
    }
    if (area === "lasso") {
      if (userRegion === undefined || lassoMap === null) return;
      volume.begin({ ...base, path, region: { indices: Array.from(regionIndices(userRegion, lassoMap.meta.stride)) } });
      return;
    }
    const regionJob = region.status?.id;
    if (regionJob === undefined || region.phase !== "done") return;
    volume.begin({ ...base, parent: regionJob, region: { from_region_job: regionJob } });
  }, [area, areaText, lassoMap, metricForm, metricText, models, path, region.phase, region.status, userRegion, volume, volumeBlocker]);

  // ---- the record (comparison) ----
  const saveRecord = useCallback(
    (notes: string) => {
      const volumeJob = volume.status?.id;
      if (volumeJob === undefined || volume.phase !== "done" || volumeAsked === null) return;
      const coherent = area === "coherent" && region.phase === "done" && region.status !== null && query.status !== null;
      setRecordStatus("saving");
      setRecordError(null);
      void (async () => {
        let record: DecisionRecord | undefined;
        let failure: number | null = null;
        try {
          const r = await api.POST("/api/decision/record", {
            body: {
              volume_job: volumeJob,
              notes: notes.slice(0, 2000),
              ...(coherent ? { query_job: query.status?.id, region_job: region.status?.id } : {}),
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
        recordsApi.add(record, volumeAsked.sentence, volumeAsked.area);
        setRecordStatus("saved");
      })();
    },
    [area, query.status, recordsApi, region.phase, region.status, volume.phase, volume.status, volumeAsked],
  );

  // A new file starts clean: this hook lives in a panel keyed by the file, so only the store needs a reset
  // when the panel goes away.
  useEffect(() => () => clearRegion(), []);

  return {
    models,
    area,
    setArea,
    areaText,
    form,
    errors,
    valid,
    sentence,
    asked,
    updateConstraint,
    setQuestionForm: setEdits,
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
    maxAreaError: maxArea === "bad" ? MAX_AREA_ERROR : null,
    lassoBlocker,
    lassoCount,
    focus: selection.focus,
    metricForm,
    metricErrors,
    metricSentence: metricText,
    updateMetric,
    setMetricForm: setMetricEdits,
    volume,
    runVolume,
    volumeBlocker,
    volumeAsked,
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
