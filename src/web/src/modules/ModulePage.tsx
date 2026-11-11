// A module page (docs/design/module-form.md §1, §4–§7; first user: the generic prior, prior-generic.md): the choice of
// library function (one spec each), presets, the schema-driven form, the run bar and the preview. The page stays
// mounted while its project is open, so its values, its preview and a running job survive visits to files and tabs.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import { useJobSlot, AUTO_SECONDS, type JobEstimate } from "../project/decision/useJobSlot";
import { JOBS_DISABLED, statusMessage } from "../project/errors";
import { applyValues, carryOver, evaluate, initialState, requestParts, resetToDefaults, valuesKey, type FormState } from "./formState";
import PreviewPane from "./PreviewPane";
import RunBar, { type CopyState } from "./RunBar";
import SpecForm, { shownErrors } from "./SpecForm";
import { parseSpec, type FormSpec } from "./spec";
import {
  CHOOSE_PRESET,
  COPIED_PYTHON,
  LIBRARY_DEFAULTS_RESTORED,
  NOT_WRITABLE,
  NO_FREE_NAME,
  PRESS_CTRL_C,
  READ_ONLY,
  RUN_FAILURE,
  STAGING_UNUSABLE,
  appliedPreset,
  noSuchFunction,
  presetSource,
  refusedText,
  switchedText,
} from "./texts";
import { useModuleCall, useModuleEstimate } from "./useModuleRequests";
import { usePreview } from "./usePreview";

type H5File = components["schemas"]["H5File"];
type ModuleSummary = components["schemas"]["ModuleSummary"];

export const SEED_FIELD = "seed";

/** A new random seed in the spec's range (0 .. 2^32 - 1). */
export function randomSeed(): number {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0] ?? 0;
}

type Loaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ok"; modules: ModuleSummary[]; specs: Record<string, FormSpec | null> };

/** The modules of `group` and their specs (`null`: the spec route answered 404). */
function useModuleSpecs(group: string, enabled: boolean): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void (async () => {
      try {
        const list = await api.GET("/api/modules");
        if (!live) return;
        if (!list.response.ok || list.data === undefined) {
          setLoaded({ status: "error", message: statusMessage("project", list.response.status) });
          return;
        }
        const modules = list.data.modules.filter((m) => m.group === group);
        const specs: Record<string, FormSpec | null> = {};
        await Promise.all(
          modules.map(async (m) => {
            const r = await api.GET("/api/modules/{module_id}", { params: { path: { module_id: m.id } } });
            specs[m.id] = r.response.ok && r.data !== undefined ? parseSpec(r.data) : null;
          }),
        );
        if (live) setLoaded({ status: "ok", modules, specs });
      } catch {
        if (live) setLoaded({ status: "error", message: statusMessage("project", null) });
      }
    })();
    return () => {
      live = false;
    };
  }, [group, enabled]);
  return loaded;
}

export interface ModulePageProps {
  /** The product module (`ModuleSpec.group`), e.g. `prior`. */
  group: string;
  /** The page heading, e.g. `New prior`. */
  title: string;
  /** The choice label, e.g. `Generator`. */
  choiceLabel: string;
  /** Whether the page is shown (it stays mounted while hidden). */
  open: boolean;
  files: readonly H5File[];
  /** The project can be written (`ProjectSummary.can_save`). */
  canSave: boolean;
  libraryAvailable: boolean;
  onClose: () => void;
  /** A run wrote `path` (project-relative): rescan and mark it. */
  onWritten: (path: string) => void;
  /** `Open {name}`. */
  onOpenFile: (path: string) => void;
  /** A run is queued or running (the project's Close asks first). */
  onRunActive: (active: boolean) => void;
}

export default function ModulePage({ group, title, choiceLabel, open, files, canSave, libraryAvailable, onClose, onWritten, onOpenFile, onRunActive }: ModulePageProps) {
  const idBase = useId();
  const ids = { heading: `${idBase}-heading`, choice: `${idBase}-choice`, choiceHint: `${idBase}-choice-hint`, preset: `${idBase}-preset`, presetHint: `${idBase}-preset-hint` };
  const heading = useRef<HTMLHeadingElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const loaded = useModuleSpecs(group, libraryAvailable);
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [forms, setForms] = useState<Record<string, FormState>>({});
  const [presetOf, setPresetOf] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const [summaryFocus, setSummaryFocus] = useState(0);
  const [auto, setAuto] = useState(true);
  const [seedTyped, setSeedTyped] = useState(false);
  const [editedSinceRun, setEditedSinceRun] = useState(false);
  const [copy, setCopy] = useState<CopyState>({ status: "", fallback: null });

  // Focus goes to the heading whenever the page opens (module-form §7.1).
  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  // The first module with a spec, and every form at its defaults with one random seed.
  useEffect(() => {
    if (loaded.status !== "ok" || moduleId !== null) return;
    const first = loaded.modules.find((m) => loaded.specs[m.id] != null) ?? loaded.modules[0];
    if (first === undefined) return;
    const seed = randomSeed();
    const initial: Record<string, FormState> = {};
    for (const m of loaded.modules) {
      const spec = loaded.specs[m.id];
      if (spec != null) initial[m.id] = initialState(spec, spec.fields.some((f) => f.name === SEED_FIELD) ? { [SEED_FIELD]: seed } : {});
    }
    setForms(initial);
    setModuleId(first.id);
  }, [loaded, moduleId]);

  const spec = loaded.status === "ok" && moduleId !== null ? (loaded.specs[moduleId] ?? null) : null;
  const state = moduleId !== null ? (forms[moduleId] ?? null) : null;
  const evaluation = useMemo(() => (spec !== null && state !== null ? evaluate(spec, state) : null), [spec, state]);
  const valid = evaluation !== null && evaluation.errors.length === 0;
  const parts = useMemo(() => (spec !== null && evaluation !== null && valid ? requestParts(spec, evaluation.sent) : null), [spec, evaluation, valid]);
  const key = parts !== null && moduleId !== null ? valuesKey(moduleId, parts) : null;

  // The preview's values: without the output name and the parameters the server overrides (N).
  const previewParams = useMemo(() => {
    if (parts === null || spec?.preview == null) return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parts.params)) if (!(k in spec.preview.params)) out[k] = v;
    return out;
  }, [parts, spec]);
  const previewKey = previewParams === null || moduleId === null ? null : JSON.stringify([moduleId, previewParams]);
  const preview = usePreview(moduleId, previewParams, previewKey, auto && spec?.preview != null);
  const jobsOff = preview.slot.disabled;
  const canRun = canSave && !jobsOff;

  const call = useModuleCall(moduleId, parts, key);
  const estimate = useModuleEstimate(moduleId, parts, key, preview.doneId, canRun && libraryAvailable);
  const estimateRef = useRef<JobEstimate | null>(null);
  estimateRef.current = estimate.answer?.estimate ?? null;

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

  // A finished run: tell the project once, and draw a new seed unless the user typed one (prior-generic.md §4).
  const reported = useRef<string | null>(null);
  const doneId = run.phase === "done" ? (run.status?.id ?? null) : null;
  const writtenPath = run.phase === "done" ? (run.status?.module_result?.path ?? null) : null;
  useEffect(() => {
    if (doneId === null || writtenPath === null || reported.current === doneId) return;
    reported.current = doneId;
    onWritten(writtenPath);
    if (!seedTyped) {
      const seed = randomSeed();
      setForms((all) => {
        const next: Record<string, FormState> = {};
        for (const [id, s] of Object.entries(all)) next[id] = { ...s, drafts: { ...s.drafts, [SEED_FIELD]: String(seed) } };
        return next;
      });
    }
  }, [doneId, writtenPath, onWritten, seedTyped]);

  const setState = useCallback(
    (next: FormState, field: string | null) => {
      if (moduleId === null) return;
      setForms((all) => ({ ...all, [moduleId]: next }));
      if (field !== null) {
        setEditedSinceRun(true);
        setCopy({ status: "", fallback: null });
        if (field === SEED_FIELD) setSeedTyped(true);
      }
    },
    [moduleId],
  );

  const switchModule = (id: string) => {
    if (loaded.status !== "ok" || spec === null || state === null || id === moduleId) return;
    const to = loaded.specs[id];
    if (to == null) {
      setModuleId(id);
      return;
    }
    const base = forms[id] ?? initialState(to);
    const moved = carryOver(spec, state, to, base);
    setForms((all) => ({ ...all, [id]: moved.state }));
    setModuleId(id);
    setStatus(switchedText(to.title, moved.kept, moved.restored, moved.defaults));
  };

  const serverErrors = call.fresh !== null && !call.fresh.valid ? call.fresh.errors : [];
  const refuseRun = (): boolean => {
    if (spec === null || state === null || evaluation === null) return true;
    const shown = shownErrors(spec, { ...state, submitted: true }, evaluation, serverErrors);
    if (evaluation.errors.length > 0 || shown.byField.size > 0 || shown.general.length > 0) {
      setState({ ...state, submitted: true }, null);
      setSummaryFocus((n) => n + 1);
      return true;
    }
    return false;
  };

  const runNow = () => {
    if (refuseRun() || parts === null || moduleId === null || !canRun) return;
    const est = estimate.answer?.estimate ?? null;
    if (est?.module != null && refusedText(est.module) !== null) return;
    const body = { kind: "module" as const, module: moduleId, params: parts.params, output: parts.output };
    setEditedSinceRun(false);
    setCopy({ status: "", fallback: null });
    if (est !== null) run.beginWith(body, est);
    else run.begin(body);
  };

  const copyPython = async () => {
    const runText = run.status?.module?.python ?? null;
    const useRun = runText !== null && (runActive || (run.phase === "done" && !editedSinceRun));
    let text: string | null = useRun ? runText : null;
    if (text === null) {
      if (refuseRun()) return;
      text = (await call.now())?.python ?? null;
    }
    if (text === null) {
      setCopy({ status: "The Python text is not available (backend unavailable).", fallback: null });
      return;
    }
    try {
      if (navigator.clipboard === undefined) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      setCopy({ status: COPIED_PYTHON, fallback: null });
    } catch {
      setCopy({ status: PRESS_CTRL_C, fallback: text });
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      runNow();
    }
  };

  const presets = spec?.presets ?? [];
  const presetId = moduleId !== null ? (presetOf[moduleId] ?? "") : "";
  const preset = presets.find((p) => p.id === presetId) ?? null;
  const applyPreset = () => {
    if (spec === null || state === null) return;
    if (preset === null) {
      setStatus(CHOOSE_PRESET);
      return;
    }
    const applied = applyValues(spec, state, preset.values);
    setState(applied.state, preset.id);
    setStatus(appliedPreset(preset.title, applied.changed));
  };
  const reset = () => {
    if (spec === null || state === null) return;
    setState(resetToDefaults(spec, state), "reset");
    setStatus(LIBRARY_DEFAULTS_RESTORED);
  };

  const runCallLine = run.status?.module?.call_line ?? null;
  const callLine = runActive && runCallLine !== null ? runCallLine : (call.fresh?.call_line ?? null);
  const outputInfo = {
    suggested: call.fresh?.output ?? call.last?.output ?? null,
    taken: call.fresh?.output_taken ?? false,
    free: call.fresh?.free_output ?? null,
  };
  const blockedText = canSave ? (jobsOff ? JOBS_DISABLED : null) : READ_ONLY;
  const missing = loaded.status === "ok" && moduleId !== null && loaded.specs[moduleId] === null;
  const current = loaded.status === "ok" ? loaded.modules.find((m) => m.id === moduleId) : undefined;

  return (
    <section className="module-page" aria-labelledby={ids.heading} hidden={!open}>
      <h2 id={ids.heading} ref={heading} tabIndex={-1} className="project-heading module-heading module-heading--prior">
        {title} {spec !== null && <code className="field-name">{spec.source}</code>}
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
      {libraryAvailable && loaded.status === "ok" && moduleId !== null && (
        <div className="module-columns">
          <form className="module-form" aria-labelledby={ids.heading} noValidate onSubmit={(e) => e.preventDefault()} onKeyDown={onKeyDown}>
            <div className="module-choice">
              <div className="field">
                <label htmlFor={ids.choice}>{choiceLabel}</label>
                <select id={ids.choice} className="field-mono" value={moduleId} aria-describedby={ids.choiceHint} onChange={(e) => switchModule(e.target.value)}>
                  {loaded.modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
                </select>
                <p id={ids.choiceHint} className="hint">
                  {current?.description ?? ""}
                </p>
              </div>
              {presets.length > 0 && (
                <div className="field">
                  <label htmlFor={ids.preset}>Preset</label>
                  <div className="button-row">
                    <select
                      id={ids.preset}
                      value={presetId}
                      aria-describedby={preset !== null ? ids.presetHint : undefined}
                      onChange={(e) => moduleId !== null && setPresetOf((all) => ({ ...all, [moduleId]: e.target.value }))}
                    >
                      <option value="">—</option>
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                    <button type="button" className="button" onClick={applyPreset}>
                      Apply
                    </button>
                    <button type="button" className="button" onClick={reset}>
                      Reset to library defaults
                    </button>
                  </div>
                  {preset !== null && (
                    <p id={ids.presetHint} className="hint">
                      {presetSource(preset.from, preset.n)}
                    </p>
                  )}
                </div>
              )}
              <p role="status" className="hint">
                {status}
              </p>
            </div>
            {missing && current !== undefined && <p className="app-status app-status--unavailable">{noSuchFunction(current.source)}</p>}
            {spec !== null && state !== null && evaluation !== null && (
              <>
                <SpecForm
                  key={moduleId}
                  spec={spec}
                  state={state}
                  evaluation={evaluation}
                  serverErrors={serverErrors}
                  onChange={setState}
                  idBase={idBase}
                  context={{ files, output: outputInfo }}
                  summaryFocus={summaryFocus}
                />
                <RunBar
                  slot={run}
                  canRun={canRun}
                  blockedText={blockedText}
                  estimate={estimate.answer}
                  estimating={estimate.loading && valid}
                  callLine={callLine}
                  formChanged={editedSinceRun}
                  onRun={runNow}
                  onCopy={() => void copyPython()}
                  copy={copy}
                  onOpen={onOpenFile}
                  runButton={runButton}
                />
              </>
            )}
          </form>
          {spec?.preview != null && (
            <PreviewPane slot={preview.slot} auto={auto} onAuto={setAuto} onUpdate={preview.update} stale={!valid} />
          )}
        </div>
      )}
      <button type="button" className="button module-close" onClick={onClose}>
        Close
      </button>
    </section>
  );
}

