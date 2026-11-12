// The "Run inversion" page (docs/design/inversion-rejection.md; ADR-0015; ADR-0006 amendment 2026-11-11): the second
// module page, built from the module-form pieces (SpecForm, formState, check, RunBar, the preview and run hooks).
// Inputs (DATA, PRIOR) drive the cross-file facts; the data types table and the soundings chooser are widgets; the
// soundings come from the shared selection (the DATA file's map is in the preview pane); the run bar adds the
// repeatability and correlation lines. The page stays mounted while its project is open, like the Prior page.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { components } from "../../api/generated/schema";
import { JOBS_DISABLED } from "../../project/errors";
import { useDataBrowser } from "../../project/useDataBrowser";
import { Colorbar, DATA_BROWSER_TOOLS, MapView, setFocus, setLine, useSelection, type Selection } from "../../viz";
import { LoadingBadge } from "../../ui/loading";
import { evaluate, fieldValue, initialState, requestParts, resetToDefaults, applyValues, valuesKey, type Evaluation, type FormState } from "../formState";
import { randomSeed, SEED_FIELD, useModuleSpecs } from "../ModulePage";
import PresetControls from "../PresetControls";
import RunBar from "../RunBar";
import SpecForm, { shownErrors, type FieldText } from "../SpecForm";
import type { FormSpec } from "../spec";
import { CHOOSE_PRESET, LIBRARY_DEFAULTS_RESTORED, READ_ONLY, appliedPreset } from "../texts";
import { useModuleCall, useModuleEstimate } from "../useModuleRequests";
import { useModuleRun } from "../useModuleRun";
import { usePreview } from "../usePreview";
import { DEFAULT_WIDGETS, type WidgetContext, type WidgetRegistry } from "../widgets";
import { ALL_SOUNDINGS, type InversionInputs, type InversionWidgetContext, type SoundingsChoice } from "./context";
import DataTypesTable from "./DataTypesTable";
import InversionPreview from "./InversionPreview";
import { DRAWN_BY_TABLE, INPUT_FIELDS, NUMPY_ONLY, effectiveState, notApplicable, soundingsOf, typesFor } from "./inversionState";
import { regionSoundings, restoreSelection, useLineSoundings } from "./soundings";
import SoundingsChooser from "./SoundingsChooser";
import {
  AUTO_OFF_SECONDS,
  CHOOSE_ANOTHER_PRIOR,
  DTYPE_HINT,
  INPUTS_LOADING,
  INVERSION_MAP_PURPOSE,
  JAX_ADVANCED_LINE,
  KL_HINT,
  MORE_OPTIONS,
  NBATCH_HINT,
  NORMALIZE_HINT,
  NO_FORWARD_HEADING,
  NO_FORWARD_NEXT,
  NO_FORWARD_SUFFIX,
  NO_MATCH_HEADING,
  PAGE_TITLE,
  REPEATABLE_LABEL,
  T_N_ABOVE_HINT,
  T_P_ACC_HINT,
  USE_NEW_PRIOR,
  USE_N_BEST_HINT,
  autoOffText,
  backendText,
  deviceText,
  fallbackText,
  fewerSameMemory,
  inversionEstimateText,
  largerUsesAll,
  ncpuNote,
  noForwardBody,
  noMatchBody,
  nrHint,
  phaseText,
  progressPerCore,
  repeatabilityText,
  repeatableHint,
  usesAll,
} from "./texts";
import { useInversionInputs, usePriorForward } from "./useInversionInputs";

type H5File = components["schemas"]["H5File"];
type JobStatus = components["schemas"]["JobStatus"];

export const MODULE_ID = "integrate_rejection";
const WIDGETS: WidgetRegistry = { ...DEFAULT_WIDGETS, data_types: DataTypesTable, soundings: SoundingsChooser };

/** Where the page was opened from: a DATA or PRIOR file view (that file is the input), or the project header. */
export interface OpenRequest {
  /** Changes with every open. */
  seq: number;
  data: string | null;
  prior: string | null;
  /** The shared selection of the DATA file view it was opened from (published again once the page's map is that file's). */
  selection: Selection | null;
}

export interface InversionPageProps {
  open: boolean;
  request: OpenRequest;
  files: readonly H5File[];
  canSave: boolean;
  libraryAvailable: boolean;
  onClose: () => void;
  onWritten: (path: string) => void;
  onOpenFile: (path: string) => void;
  onRunActive: (active: boolean) => void;
  /** The DATA file chosen in the page (the project view returns its selection to that file's view). */
  onDataFile?: (path: string | null) => void;
}

const newestFirst = (a: H5File, b: H5File): number => (b.modified ?? "").localeCompare(a.modified ?? "");
const newest = (files: readonly H5File[], role: string): string | null =>
  files.filter((f) => f.file_type === role && f.error === null).slice().sort(newestFirst)[0]?.path ?? null;
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function contains(sorted: readonly number[], v: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const m = sorted[mid] as number;
    if (m === v) return true;
    if (m < v) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

export default function InversionPage({ open, request, files, canSave, libraryAvailable, onClose, onWritten, onOpenFile, onRunActive, onDataFile }: InversionPageProps) {
  const idBase = useId();
  const ids = { heading: `${idBase}-heading`, notice: `${idBase}-notice` };
  const heading = useRef<HTMLHeadingElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const noticeHeading = useRef<HTMLHeadingElement>(null);
  const loaded = useModuleSpecs("inversion", libraryAvailable);
  const spec: FormSpec | null = loaded.status === "ok" ? (loaded.specs[MODULE_ID] ?? null) : null;
  const [state, setFormState] = useState<FormState | null>(null);
  const [status, setStatus] = useState("");
  const [presetId, setPresetId] = useState("");
  const [summaryFocus, setSummaryFocus] = useState(0);
  const [auto, setAuto] = useState(true);
  const [autoStatus, setAutoStatus] = useState("");
  const [seedTyped, setSeedTyped] = useState(false);
  const [soundings, setSoundingsChoice] = useState<SoundingsChoice>(ALL_SOUNDINGS);
  const [priorChangedByUser, setPriorChangedByUser] = useState(false);

  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  // The form at its defaults with a random seed, once the spec is there.
  useEffect(() => {
    if (spec !== null && state === null) setFormState(initialState(spec, { [SEED_FIELD]: spec.fields.some((f) => f.name === SEED_FIELD) ? randomSeed() : null }));
  }, [spec, state]);

  // The inputs: the file the page was opened from, else (when empty) the newest of each role.
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (state === null || handled.current === request.seq) return;
    handled.current = request.seq;
    const { data, prior } = request;
    if (data === null && prior === null) return;
    setFormState((s) => (s === null ? s : { ...s, drafts: { ...s.drafts, ...(data === null ? {} : { f_data_h5: data }), ...(prior === null ? {} : { f_prior_h5: prior }) } }));
  }, [state, request]);
  useEffect(() => {
    if (state === null || handled.current !== request.seq) return;
    if (text(state.drafts.f_data_h5) !== null && text(state.drafts.f_prior_h5) !== null) return;
    const data = newest(files, "DATA");
    const prior = newest(files, "PRIOR");
    setFormState((s) => {
      if (s === null) return s;
      const drafts = { ...s.drafts };
      if (text(drafts.f_data_h5) === null && data !== null) drafts.f_data_h5 = data;
      if (text(drafts.f_prior_h5) === null && prior !== null) drafts.f_prior_h5 = prior;
      return drafts.f_data_h5 === s.drafts.f_data_h5 && drafts.f_prior_h5 === s.drafts.f_prior_h5 ? s : { ...s, drafts };
    });
  }, [state, request.seq, files]);

  const dataFile = state === null ? null : text(state.drafts.f_data_h5);
  const priorFile = state === null ? null : text(state.drafts.f_prior_h5);
  useEffect(() => onDataFile?.(dataFile), [dataFile, onDataFile]);
  const facts = useInversionInputs(dataFile, priorFile, libraryAvailable);
  const fresh = facts.key === (dataFile === null ? null : `${dataFile}|${priorFile ?? ""}`);
  const inputs: InversionInputs | null = fresh && facts.status === "ok" ? facts.inputs : null;
  // The previous facts stay on screen while the next ones load (no flicker); requests wait for the fresh ones.
  const lastInputs = useRef<InversionInputs | null>(null);
  if (inputs !== null) lastInputs.current = inputs;
  const shownInputs = inputs ?? (facts.status === "loading" ? lastInputs.current : null);
  const priorForward = usePriorForward(dataFile, files.filter((f) => f.file_type === "PRIOR" && f.error === null), libraryAvailable && open);

  // New files: every usable data type in use, per-type temperatures kept for the same DATA file.
  const reconciled = useRef<{ data: string; prior: string | null } | null>(null);
  useEffect(() => {
    if (inputs === null || state === null) return;
    const was = reconciled.current;
    if (was !== null && was.data === inputs.data && was.prior === inputs.prior) return;
    reconciled.current = { data: inputs.data, prior: inputs.prior };
    const sameData = was?.data === inputs.data;
    setFormState((s) => (s === null ? s : { ...s, drafts: { ...s.drafts, ...typesFor(s, inputs, sameData) } }));
  }, [inputs, state]);

  // The DATA file's map (the data browser's own loading) and the shared selection.
  const mapSource = useMemo(() => (open && dataFile !== null ? { path: dataFile, prior: null } : null), [open, dataFile]);
  const browser = useDataBrowser(mapSource);
  const selection = useSelection();
  const map = browser.map.data;

  // Opened from a DATA file view: that view's selection comes back once the map is the same file's.
  const restored = useRef<number | null>(null);
  useEffect(() => {
    if (!open || request.selection === null || restored.current === request.seq || dataFile === null) return;
    restored.current = request.seq;
    if (dataFile === request.data) restoreSelection(request.selection);
  }, [open, request, dataFile]);

  const ndp = shownInputs?.n_soundings ?? browser.summary.data?.n_soundings ?? null;
  const regionIdx = useMemo(() => regionSoundings(map, selection.region), [map, selection.region]);
  const line = useLineSoundings(mapSource, map, browser.dataId, selection.line, soundings.mode === "line");
  const chosen = useMemo(() => soundingsOf(soundings, ndp, regionIdx, line.indices), [soundings, ndp, regionIdx, line.indices]);

  const na = useMemo(() => (state === null ? new Set<string>() : notApplicable(state, shownInputs)), [state, shownInputs]);
  const blocked = (inputs !== null && inputs.forward !== "ok") || (fresh && facts.status === "error");
  const omit = useMemo(() => {
    const out = new Set<string>([...na, ...DRAWN_BY_TABLE]);
    if (blocked && spec !== null) for (const f of spec.fields) if (!INPUT_FIELDS.includes(f.name)) out.add(f.name);
    if (blocked && inputs?.forward === "no_match") out.delete("id_use");
    return out;
  }, [na, blocked, spec, inputs]);

  const effective = useMemo(() => (spec === null || state === null ? null : effectiveState(spec, state, na, chosen.indices)), [spec, state, na, chosen.indices]);
  const evaluation: Evaluation | null = useMemo(() => {
    if (spec === null || effective === null) return null;
    const e = evaluate(spec, effective);
    if (chosen.error !== null) return { ...e, errors: [...e.errors, { field: "ip_range", message: chosen.error }] };
    return e;
  }, [spec, effective, chosen.error]);
  const ready = inputs !== null && !blocked;
  const valid = evaluation !== null && evaluation.errors.length === 0;
  const parts = useMemo(() => (spec !== null && evaluation !== null && valid && ready ? requestParts(spec, evaluation.sent) : null), [spec, evaluation, valid, ready]);
  const key = parts !== null ? valuesKey(MODULE_ID, parts) : null;

  // The preview: a new focus starts one only when it is in the chosen soundings and not a preview sounding already.
  const [lastPreview, setLastPreview] = useState<{ status: JobStatus; key: string | null } | null>(null);
  const focus = selection.focus;
  const inChosen = focus !== null && (chosen.indices === null ? ndp !== null && focus < ndp : contains(chosen.indices, focus));
  const doneSoundings = lastPreview?.status.module?.soundings ?? null;
  const doneFocus = lastPreview?.key == null ? null : ((JSON.parse(lastPreview.key) as unknown[])[2] as number | null);
  const focusPart = !inChosen || doneSoundings === null ? null : doneSoundings.includes(focus) ? doneFocus : focus;
  const previewKey = parts === null ? null : JSON.stringify([MODULE_ID, parts.params, focusPart]);
  const preview = usePreview(MODULE_ID, parts?.params ?? null, previewKey, auto && spec?.preview != null, inChosen ? focus : null);
  const previewDone = preview.slot.phase === "done" ? preview.slot.status : null;
  useEffect(() => {
    if (previewDone === null || previewDone.id === lastPreview?.status.id) return;
    setLastPreview({ status: previewDone, key: preview.startedKey });
    const s = previewDone.preview_result?.library_seconds ?? 0;
    if (s > AUTO_OFF_SECONDS && auto) {
      setAuto(false);
      setAutoStatus(autoOffText(s));
    }
  }, [previewDone, lastPreview, preview.startedKey, auto]);

  const jobsOff = preview.slot.disabled;
  const canRun = canSave && !jobsOff;
  const call = useModuleCall(MODULE_ID, parts, key);
  const estimate = useModuleEstimate(MODULE_ID, parts, key, preview.doneId, canRun && libraryAvailable && ready);
  const serverErrors = call.fresh !== null && !call.fresh.valid ? call.fresh.errors : [];

  const refuseRun = (): boolean => {
    if (spec === null || state === null || evaluation === null) return true;
    const shown = shownErrors(spec, { ...state, submitted: true }, evaluation, serverErrors);
    if (evaluation.errors.length > 0 || shown.byField.size > 0 || shown.general.length > 0 || !ready) {
      setFormState({ ...state, submitted: true });
      setSummaryFocus((n) => n + 1);
      return true;
    }
    return false;
  };

  const { run, doneId, runNow, runPython, pythonNow, edited, editedSinceRun, runActive } = useModuleRun({
    moduleId: MODULE_ID,
    parts,
    canRun,
    estimate: estimate.answer,
    callNow: call.now,
    refuse: refuseRun,
    onRunActive,
    onWritten,
  });

  // A finished run draws a new seed unless the user typed one (as the Prior page).
  const reseeded = useRef<string | null>(null);
  useEffect(() => {
    if (doneId === null || reseeded.current === doneId) return;
    reseeded.current = doneId;
    if (!seedTyped) setFormState((s) => (s === null ? s : { ...s, drafts: { ...s.drafts, [SEED_FIELD]: String(randomSeed()) } }));
  }, [doneId, seedTyped]);

  const setState = useCallback(
    (next: FormState, field: string | null) => {
      setFormState(next);
      if (field === null) return;
      edited();
      if (field === SEED_FIELD) setSeedTyped(true);
      if (field === "f_prior_h5") setPriorChangedByUser(true);
    },
    [edited],
  );
  const setSoundings = useCallback(
    (c: SoundingsChoice) => {
      setSoundingsChoice(c);
      edited();
    },
    [edited],
  );

  // The notice gets the focus only when the user changed the PRIOR (§10).
  const noticeShown = blocked && inputs !== null && (inputs.forward === "no_forward_data" || inputs.forward === "no_match");
  useEffect(() => {
    if (noticeShown && priorChangedByUser) {
      noticeHeading.current?.focus();
      setPriorChangedByUser(false);
    }
  }, [noticeShown, priorChangedByUser]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      runNow();
    }
  };

  const presets = spec?.presets ?? [];
  const preset = presets.find((p) => p.id === presetId) ?? null;
  const applyPreset = () => {
    if (spec === null || state === null) return;
    if (preset === null) {
      setStatus(CHOOSE_PRESET);
      return;
    }
    // A scalar autoT in the source turns the per-type switch off (§3.1).
    const values = "autoT" in preset.values && !("per_type_T" in preset.values) ? { ...preset.values, per_type_T: false } : preset.values;
    const applied = applyValues(spec, state, values);
    setState(applied.state, preset.id);
    const unused = shownInputs?.backend === "jax" ? NUMPY_ONLY.filter((n) => n in preset.values) : [];
    const said = appliedPreset(preset.title, applied.changed);
    setStatus(unused.length === 0 ? said : `${said.slice(0, -1)} (${unused.join(", ")} ${unused.length === 1 ? "is" : "are"} not used with jax).`);
  };
  const reset = () => {
    if (spec === null || state === null) return;
    const fresh = resetToDefaults(spec, state);
    // The files and the data types are not library defaults: they stay.
    const keep = ["f_data_h5", "f_prior_h5", "id_use", "autoT_types", "T_base_types"];
    for (const name of keep) fresh.drafts = { ...fresh.drafts, [name]: state.drafts[name] ?? null };
    setState(fresh, "reset");
    setStatus(LIBRARY_DEFAULTS_RESTORED);
  };

  // Facts for the texts.
  const backend = shownInputs?.backend ?? null;
  const field = (name: string) => spec?.fields.find((f) => f.name === name) ?? null;
  const valueOf = (name: string): unknown => {
    const f = field(name);
    return f === null || effective === null ? null : fieldValue(f, effective);
  };
  const ncpuSet = typeof valueOf("Ncpu") === "number" ? (valueOf("Ncpu") as number) : null;
  const ncpu = ncpuSet ?? shownInputs?.default_ncpu ?? 1;
  const repeatable = valueOf("repeatable") === true;
  const device = deviceText(lastPreview?.status.preview_result?.device ?? estimate.answer?.estimate?.module?.device ?? null);
  const priorN = shownInputs?.prior_n ?? null;
  const nUseValue = valueOf("N_use");
  const sentNUse = typeof call.fresh?.params.N_use === "number" ? call.fresh.params.N_use : null;
  const nUse = sentNUse ?? (typeof nUseValue === "number" && priorN !== null ? Math.min(nUseValue, priorN) : priorN);
  const usedTypes = shownInputs?.data_types.filter((t) => Array.isArray(effective?.drafts.id_use) && (effective.drafts.id_use as unknown[]).includes(t.id)) ?? [];
  const nValues = usedTypes.length === 0 ? null : usedTypes.reduce((s, t) => s + t.n_values, 0);
  const nr = typeof valueOf("nr") === "number" ? (valueOf("nr") as number) : 1000;

  const fieldText: Record<string, FieldText> = {
    f_prior_h5: files.some((f) => f.file_type === "PRIOR") ? {} : { note: USE_NEW_PRIOR },
    id_use: { label: null, hint: "" },
    ip_range: { label: null, hint: "" },
    N_use: priorN === null ? {} : { note: typeof nUseValue !== "number" ? usesAll(priorN) : nUseValue > priorN ? largerUsesAll(priorN) : nUseValue < priorN ? fewerSameMemory(priorN) : "" },
    nr: ndp === null ? {} : { hint: nrHint(ndp, nr) },
    repeatable: { label: REPEATABLE_LABEL, hint: repeatableHint(ncpuSet ?? shownInputs?.default_ncpu ?? 1) },
    Ncpu: shownInputs === null ? {} : { hint: ncpuNote(shownInputs.default_ncpu) },
    dtype: { hint: DTYPE_HINT },
    use_N_best: { hint: USE_N_BEST_HINT },
    Nbatch: { hint: NBATCH_HINT },
    T_N_above: { hint: T_N_ABOVE_HINT },
    T_P_acc_level: { hint: T_P_ACC_HINT },
    normalize_likelihood: { hint: NORMALIZE_HINT },
    computeKL: { hint: KL_HINT },
  };

  const inversionContext: InversionWidgetContext = {
    // Only facts the data types in the form were already matched with (one commit after new facts arrive).
    inputs: shownInputs !== null && reconciled.current?.data === shownInputs.data && reconciled.current.prior === shownInputs.prior ? shownInputs : null,
    dataFile,
    soundings,
    setSoundings,
    facts: {
      ndp,
      regionCount: regionIdx === null ? null : regionIdx.length,
      stride: map?.meta.stride ?? 1,
      lines: browser.summary.data?.lines ?? [],
      line: selection.line,
      chosen: chosen.indices === null ? (soundings.mode === "all" ? ndp : null) : chosen.indices.length,
      lineLoading: line.loading,
    },
    chooseLine: setLine,
    rangeInvalid: chosen.invalid,
  };
  const outputInfo = {
    suggested: call.fresh?.output ?? call.last?.output ?? null,
    taken: call.fresh?.output_taken ?? false,
    free: call.fresh?.free_output ?? null,
  };
  const context: WidgetContext = {
    files,
    output: outputInfo,
    fileLabel: (path) => (priorForward[path] === false ? `${path}${NO_FORWARD_SUFFIX}` : path),
    inversion: inversionContext,
  };

  // ADR-0016: the folded Python shows exactly what Copy as Python copies (the run's text, else the current values').
  const python = runPython ?? call.fresh?.python ?? null;
  const blockedText = canSave ? (jobsOff ? JOBS_DISABLED : null) : READ_ONLY;
  const runModule = run.status?.module ?? null;
  const notes = runActive ? (runModule?.notes ?? []) : (call.fresh?.notes ?? []);
  const repeatLine =
    backend === null || !ready
      ? null
      : repeatabilityText({
          backend,
          repeatable,
          startMethod: shownInputs?.start_method ?? "fork",
          seed: call.fresh?.seed ?? (typeof valueOf(SEED_FIELD) === "number" ? (valueOf(SEED_FIELD) as number) : null),
          ncpu,
          device,
          nbatchSet: typeof valueOf("Nbatch") === "number",
        });
  const runParallel = runModule?.backend === "numpy" && runModule.parallel === true && runModule.ncpu != null ? runModule.ncpu : null;
  const fallback = run.phase === "done" ? (run.status?.module_result?.fallback_soundings ?? 0) : 0;

  const backendLine = shownInputs === null ? null : backendText(shownInputs.backend, device, repeatable, ncpu);
  const notice =
    noticeShown && inputs !== null ? (
      <section className="inversion-notice" role="status" aria-labelledby={ids.notice}>
        <h3 id={ids.notice} ref={noticeHeading} tabIndex={-1} className="inversion-notice-heading">
          {inputs.forward === "no_match" ? NO_MATCH_HEADING : NO_FORWARD_HEADING}
        </h3>
        <p>{inputs.forward === "no_match" ? noMatchBody(inputs.prior ?? "") : noForwardBody(inputs.prior ?? "")}</p>
        {inputs.forward !== "no_match" && <p>{NO_FORWARD_NEXT}</p>}
        <button type="button" className="button" onClick={() => document.getElementById(`${idBase}-f-f_prior_h5`)?.focus()}>
          {CHOOSE_ANOTHER_PRIOR}
        </button>
      </section>
    ) : null;
  const inputsLine =
    facts.status === "loading" && shownInputs === null ? (
      <p role="status" className="hint">
        {INPUTS_LOADING}
      </p>
    ) : fresh && facts.status === "error" && facts.error !== null ? (
      <p role="alert" className="app-status app-status--unavailable">
        {facts.error}
      </p>
    ) : null;
  const afterMain = (
    <>
      {inputsLine}
      {notice}
      {!blocked && backendLine !== null && (
        <fieldset className="field-group">
          <legend>Compute</legend>
          <p className="hint field-hint inversion-backend">{backendLine}</p>
        </fieldset>
      )}
    </>
  );

  const mapNode =
    mapSource === null ? null : (
      <div className="inversion-map" onKeyDown={browser.onKeyDown}>
        {browser.map.status === "loading" && map === null && (
          <p role="status" aria-live="polite" className="hint">
            Loading the map...
          </p>
        )}
        <LoadingBadge active={browser.map.status === "loading" && map !== null} label="Loading the map…" />
        {browser.map.error !== null && (
          <p role="alert" className="app-status app-status--unavailable">
            {browser.map.error}
          </p>
        )}
        {browser.summary.data !== null && !browser.summary.data.has_geometry && <p className="hint">This file has no coordinates (UTMX, UTMY): there is no map.</p>}
        {map !== null && (
          <>
            <MapView map={map} arrowKeys="none" followFocus height={340} tools={DATA_BROWSER_TOOLS} toolPurpose={INVERSION_MAP_PURPOSE} />
            <Colorbar meta={map.meta} />
            {focus !== null && <p className="explore-focus" aria-live="polite">{`Focus: sounding #${focus}${selection.line === null ? "" : `, line ${selection.line}`}`}</p>}
          </>
        )}
      </div>
    );

  const showForm = libraryAvailable && loaded.status === "ok" && spec !== null && state !== null && evaluation !== null;
  return (
    <section className="module-page" aria-labelledby={ids.heading} hidden={!open}>
      <h2 id={ids.heading} ref={heading} tabIndex={-1} className="project-heading module-heading module-heading--post">
        {PAGE_TITLE} {spec !== null && <code className="field-name">{spec.source}</code>}
      </h2>
      {!libraryAvailable && <p className="app-status app-status--unavailable">INTEGRATE library unavailable</p>}
      {libraryAvailable && loaded.status === "loading" && (
        <p role="status" className="app-status">
          Loading the form...
        </p>
      )}
      {libraryAvailable && loaded.status === "error" && (
        <p role="alert" className="app-status app-status--unavailable">
          {loaded.message}
        </p>
      )}
      {libraryAvailable && loaded.status === "ok" && spec === null && <p className="app-status app-status--unavailable">This library version has no integrate.integrate_rejection.</p>}
      {showForm && (
        <div className="module-columns">
          <form className="module-form" aria-labelledby={ids.heading} noValidate onSubmit={(e) => e.preventDefault()} onKeyDown={onKeyDown}>
            <div className="module-choice">
              <PresetControls presets={presets} value={presetId} onChoose={setPresetId} onApply={applyPreset} onReset={reset} />
              <p role="status" className="hint">
                {status}
              </p>
            </div>
            <SpecForm
              spec={spec}
              state={state}
              evaluation={evaluation}
              serverErrors={serverErrors}
              onChange={setState}
              idBase={idBase}
              context={context}
              widgets={WIDGETS}
              summaryFocus={summaryFocus}
              omit={omit}
              fieldText={fieldText}
              advancedLabel={MORE_OPTIONS}
              afterMain={afterMain}
              advancedTop={backend === "jax" ? <p className="hint">{JAX_ADVANCED_LINE}</p> : null}
            />
            {!blocked && (
              <RunBar
                slot={run}
                canRun={canRun}
                blockedText={blockedText}
                estimate={estimate.answer}
                estimating={estimate.loading && valid && ready}
                python={python}
                callName={spec?.source ?? null}
                formChanged={editedSinceRun}
                onRun={runNow}
                onCopy={pythonNow}
                onOpen={onOpenFile}
                runButton={runButton}
                estimateLine={(e) => inversionEstimateText(e, nUse)}
                progressText={(s) => phaseText(s, nUse, nValues)}
                progressHint={runParallel === null ? null : progressPerCore(runParallel)}
                doneNote={fallback > 0 ? fallbackText(fallback) : null}
                lines={
                  <>
                    {repeatLine !== null && (
                      <p role="status" className="hint">
                        {repeatLine}
                      </p>
                    )}
                    {notes.map((n) => (
                      <p key={n} className="hint">
                        {n}
                      </p>
                    ))}
                  </>
                }
              />
            )}
          </form>
          <InversionPreview
            slot={preview.slot}
            lastDone={lastPreview?.status ?? null}
            auto={auto}
            onAuto={(a) => {
              setAuto(a);
              setAutoStatus("");
            }}
            onUpdate={preview.update}
            stale={!valid}
            autoStatus={autoStatus}
            inputs={shownInputs}
            nChosen={chosen.indices === null ? ndp : chosen.indices.length}
            focus={focus}
            onShow={(index, l) => setFocus(index, l)}
            map={mapNode}
            off={blocked || spec.preview === null}
          />
        </div>
      )}
      <button type="button" className="button module-close" onClick={onClose}>
        Close
      </button>
    </section>
  );
}
