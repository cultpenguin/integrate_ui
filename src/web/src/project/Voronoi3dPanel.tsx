// The "3D" tab of a POSTERIOR file (docs/design/view-3d.md): a build form (the `voronoi3d` job), then the
// library's Voronoi columns drawn as prisms by the viz layer, with a control rail, the colour bar, the exact
// library call, the focus and hover lines, downloads and a table of the focused column. Picking writes the one
// selection (rule 6): the 3D view and Explore follow the same focus.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  activeUncertaintyOpacity,
  cellDrawnOpacity,
  Colorbar,
  countMissingUncertainty,
  VORONOI3D_CONTEXT_LOST,
  VORONOI3D_KEY_HINT,
  VORONOI3D_TOO_MANY_FACES,
  Voronoi3dView,
  setFocus,
  useSelection,
  voronoi3dColour,
  type ClassInfo,
  type ExploreSummary,
  type MapArray,
  type Voronoi3dCameraCommand,
  type Voronoi3dData,
  type Voronoi3dHover,
  type Voronoi3dUncertaintyOpacity,
  type Voronoi3dUncertaintyStat,
  type Voronoi3dViewState,
} from "../viz";
import { api } from "../api/client";
import type { components } from "../api/generated/schema";
import JobStatusView from "./decision/JobStatusView";
import { JOBS_DISABLED, VORONOI3D_BROWSER_MEMORY, VTU_CANCELLED } from "./errors";
import { safeText } from "./format";
import PythonFold from "../ui/PythonFold";
import type { Loaded } from "./useExplore";
import { useVoronoi3d, type Built, type Voronoi3dApi } from "./useVoronoi3d";
import Voronoi3dRail from "./Voronoi3dRail";
import { useVtuExport, vtuUrl, type VtuExport } from "./useVtuExport";
import {
  CONTEXT_LOST_TEXT,
  DRAW_FAILED_TEXT,
  EMPTY_TEXT,
  STALE_TEXT,
  STAT_LABEL_3D,
  WEBGL_TEXT,
  columnUncertaintyCells,
  confirmText,
  duplicatesText,
  estimateText,
  fmt3,
  fullDepth,
  hoverUncertaintyText,
  libraryCallLines,
  megabytes,
  notInverted3dText,
  ordinal,
  overCapHint,
  slowHint,
  CLASS_ASSUMED_NOTE,
  probabilityClass,
  probabilityLabel,
  probabilityNoteParts,
  statsFor3d,
  summaryText,
  withStat,
  uncertaintyNoteParts,
  viewStateJson,
  vtuConfirmText,
  vtuFileName,
  vtuIdleText,
  type SummaryModel,
} from "./voronoi3dForm";

/** The screen-reader summary follows the view this long after the last change. */
export const SUMMARY_DELAY_MS = 300;

export interface Voronoi3dPanelProps {
  path: string;
  summary: Loaded<ExploreSummary>;
  /** The Explore map (if loaded): the LINE of a picked sounding is read from it. */
  map: MapArray | null;
}

export default function Voronoi3dPanel({ path, summary, map }: Voronoi3dPanelProps) {
  const data = summary.data;
  return (
    <section className="view3d" aria-label="3D model of the posterior">
      <h3 className="inspection-subheading">3D</h3>
      {summary.status === "loading" && (
        <p role="status" aria-live="polite" className="app-status">
          Loading the posterior summary...
        </p>
      )}
      {summary.error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {summary.error}
        </p>
      )}
      {data !== null && !data.has_geometry && (
        <p className="app-status">
          {data.models.length === 0 ? "This file has no posterior statistics and no coordinates (UTMX, UTMY)" : "This file has no coordinates (UTMX, UTMY)"}
          : there is no 3D model to build.
        </p>
      )}
      {data !== null && data.has_geometry && data.models.every((m) => statsFor3d(m).length === 0) && (
        <p className="app-status">This file has no posterior statistics of a model: there is no 3D model to build.</p>
      )}
      {data !== null && data.has_geometry && data.models.some((m) => statsFor3d(m).length > 0) && (
        <Voronoi3dContent path={path} summary={data} map={map} />
      )}
    </section>
  );
}

function Voronoi3dContent({ path, summary, map }: { path: string; summary: ExploreSummary; map: MapArray | null }) {
  const v = useVoronoi3d(path, summary);
  if (v.jobsDisabled) {
    return (
      <p role="alert" className="app-status app-status--unavailable">
        {JOBS_DISABLED}
      </p>
    );
  }
  return (
    <>
      <BuildFormView v={v} nTotal={summary.n_soundings} />
      {/* The estimate line above already says how many soundings will be left out (§8). */}
      <JobStatusView slot={v.slot} label="3D model" confirmText={confirmText} showLeftOut={false} />
      {v.stale && v.built !== null && <p className="app-status">{STALE_TEXT}</p>}
      {v.dataError !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {v.dataError}
        </p>
      )}
      {v.loadingData && v.built === null && (
        <p role="status" aria-live="polite" className="hint">
          Loading the 3D model...
        </p>
      )}
      {v.built === null && !v.loadingData && <p className="hint view3d-empty">{EMPTY_TEXT}</p>}
      {v.built !== null && v.view !== null && (
        <BuiltView
          path={path}
          built={v.built}
          view={v.view}
          setView={v.setView}
          models={v.models}
          map={map}
          busy={v.busy}
          pendingUncertaintyStat={v.pendingUncertaintyStat}
          onUncertaintyStat={v.rebuildWithUncertainty}
        />
      )}
    </>
  );
}

// ---- build form ----------------------------------------------------------------------------------

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  if (text === undefined) return null;
  return (
    <span id={id} className="field-error">
      {text}
    </span>
  );
}

function BuildFormView({ v, nTotal }: { v: Voronoi3dApi; nTotal: number }) {
  const ids = {
    model: useId(),
    stat: useId(),
    cls: useId(),
    clsErr: useId(),
    stride: useId(),
    strideErr: useId(),
    iz: useId(),
    izErr: useId(),
    zmax: useId(),
    zmaxErr: useId(),
    rmax: useId(),
    rmaxErr: useId(),
  };
  const { form, model, errors } = v;
  if (form === null || model === undefined) return null;
  const e = v.estimate.data;
  const est = e?.voronoi3d ?? null;
  const stride = Number(form.stride);
  const depth = fullDepth(model);
  const describedBy = (has: boolean, id: string) => (has ? id : undefined);
  return (
    <form
      className="view3d-form"
      aria-label="Build the 3D model"
      onSubmit={(event) => {
        event.preventDefault();
        v.build();
      }}
    >
      <div className="explore-controls">
        {v.models.length > 1 && (
          <div className="field field--row">
            <label htmlFor={ids.model}>Model</label>
            <select id={ids.model} value={form.model} onChange={(ev) => v.setModel(Number(ev.target.value))}>
              {v.models.map((m) => (
                <option key={m.index} value={m.index}>
                  {`M${m.index}${m.name === null ? "" : ` ${safeText(m.name, 60)}`}`}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field field--row">
          <label htmlFor={ids.stat}>Statistic</label>
          <select
            id={ids.stat}
            value={form.stat}
            onChange={(ev) => {
              const next = withStat(form, model, ev.target.value);
              v.setField({ stat: next.stat, classId: next.classId });
            }}
          >
            {statsFor3d(model).map((s) => (
              <option key={s} value={s}>
                {safeText(STAT_LABEL_3D[s] ?? s, 40)}
              </option>
            ))}
          </select>
        </div>
        {form.stat === "P" && (
          <div className="field field--row">
            <label htmlFor={ids.cls}>Class</label>
            <select
              id={ids.cls}
              value={form.classId ?? ""}
              onChange={(ev) => v.setField({ classId: Number(ev.target.value) })}
              aria-invalid={errors.classId !== undefined}
              aria-describedby={describedBy(errors.classId !== undefined, ids.clsErr)}
            >
              {model.class_ids.map((id, i) => (
                <option key={id} value={id}>
                  {`${id} ${safeText(model.class_names[i] ?? "", 60)}`.trim()}
                </option>
              ))}
            </select>
            <FieldError id={ids.clsErr} text={errors.classId} />
          </div>
        )}
        {form.stat === "P" && model.class_source === "assumed" && <p className="hint explore-note">{CLASS_ASSUMED_NOTE}</p>}
        <div className="field field--row">
          <label htmlFor={ids.stride}>Every n-th sounding</label>
          <input
            id={ids.stride}
            type="number"
            min={1}
            max={nTotal}
            step={1}
            className="view3d-number"
            value={form.stride}
            onChange={(ev) => v.setField({ stride: ev.target.value })}
            aria-invalid={errors.stride !== undefined}
            aria-describedby={describedBy(errors.stride !== undefined, ids.strideErr)}
          />
          <FieldError id={ids.strideErr} text={errors.stride} />
        </div>
        <div className="field field--row">
          <label htmlFor={ids.iz}>Every n-th layer</label>
          <input
            id={ids.iz}
            type="number"
            min={1}
            max={model.n_layers}
            step={1}
            className="view3d-number"
            value={form.izStep}
            onChange={(ev) => v.setField({ izStep: ev.target.value })}
            aria-invalid={errors.izStep !== undefined}
            aria-describedby={describedBy(errors.izStep !== undefined, ids.izErr)}
          />
          <FieldError id={ids.izErr} text={errors.izStep} />
        </div>
        <div className="field field--row">
          <label htmlFor={ids.zmax}>Max depth [m]</label>
          <input
            id={ids.zmax}
            type="text"
            inputMode="decimal"
            className="view3d-text"
            placeholder={depth === null ? "full depth" : `full depth (${fmt3(depth)} m)`}
            value={form.zMax}
            onChange={(ev) => v.setField({ zMax: ev.target.value })}
            aria-invalid={errors.zMax !== undefined}
            aria-describedby={describedBy(errors.zMax !== undefined, ids.zmaxErr)}
          />
          <FieldError id={ids.zmaxErr} text={errors.zMax} />
        </div>
        <div className="field field--row">
          <label htmlFor={ids.rmax}>Max cell half-width r_max [m]</label>
          <input
            id={ids.rmax}
            type="text"
            inputMode="decimal"
            className="view3d-text"
            value={form.rMax}
            onChange={(ev) => v.setField({ rMax: ev.target.value })}
            aria-invalid={errors.rMax !== undefined}
            aria-describedby={describedBy(errors.rMax !== undefined, ids.rmaxErr)}
          />
          <FieldError id={ids.rmaxErr} text={errors.rMax} />
        </div>
      </div>

      <div role="status" aria-live="polite" className="hint view3d-estimate">
        {v.estimate.status === "loading" && <span>Estimating the cost... </span>}
        {v.estimate.status !== "loading" && v.estimate.error !== null && (
          <span className="view3d-estimate-error">{v.estimate.error}</span>
        )}
        {e !== null && estimateText(e) !== null && v.estimate.error === null && <span>{estimateText(e)}</span>}
      </div>
      {est !== null && !est.over_cap && Number.isInteger(stride) && stride < est.suggested_stride && (
        <p className="hint">
          {`${slowHint(est.suggested_stride)} `}
          <button type="button" className="button" onClick={() => v.setField({ stride: String(est.suggested_stride) })}>
            {`Use every ${ordinal(est.suggested_stride)}`}
          </button>
        </p>
      )}
      {est !== null && est.over_cap && (
        <p className="app-status app-status--unavailable">{overCapHint(est.suggested_stride)}</p>
      )}
      <div className="button-row">
        <button type="submit" className="button button--primary" disabled={!v.canBuild}>
          {v.stale && v.built !== null ? "Build again" : "Build 3D model"}
        </button>
      </div>
    </form>
  );
}

// ---- the built model -----------------------------------------------------------------------------

function modelLabel(built: Built, models: readonly SummaryModel[]): string {
  const m = models.find((x) => x.index === built.params.model);
  const name = m?.name === null || m?.name === undefined ? "" : ` ${safeText(m.name, 60)}`;
  return `M${built.params.model}${name} ${safeText(built.params.stat, 40)}`;
}

function classesOf(data: Voronoi3dData, model: SummaryModel | undefined): ClassInfo[] | null {
  // The probability of a class is discrete data but a continuous 0..1 ramp: no class legend (design §0.1).
  if (data.meta.class_id !== undefined) return null;
  if (!data.meta.is_discrete || model === undefined || model.class_ids.length === 0) return null;
  return model.class_ids.map((id, i) => ({
    id,
    name: model.class_names[i] ?? String(id),
    colour: model.class_colours[i] ?? voronoi3dColour(data.meta, id),
  }));
}

function lineOf(map: MapArray | null, sounding: number): number | null {
  if (map === null || sounding % map.meta.stride !== 0) return null;
  const p = sounding / map.meta.stride;
  const line = p < map.n ? map.line[p] : undefined;
  return line !== undefined && Number.isFinite(line) ? line : null;
}

const nextFrame = (run: () => void): number =>
  typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame(run) : (setTimeout(run, 16) as unknown as number);
const cancelFrame = (id: number): void => {
  if (typeof globalThis.cancelAnimationFrame === "function") globalThis.cancelAnimationFrame(id);
  else clearTimeout(id);
};

function useAnimationFrameState<T>(initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial);
  const pending = useRef<{ v: T } | null>(null);
  const frame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelFrame(frame.current);
    },
    [],
  );
  const set = useCallback((v: T) => {
    pending.current = { v };
    if (frame.current !== null) return;
    frame.current = nextFrame(() => {
      frame.current = null;
      const p = pending.current;
      pending.current = null;
      if (p !== null) setValue(p.v);
    });
  }, []);
  return [value, set];
}

type Graphics = "ok" | "webgl" | "lost" | "memory" | "failed";

/** The view reports "webgl" for both a missing WebGL2 and a lost context; the message tells them apart. */
function graphicsFailure(reason: "webgl" | "other", message: string): Graphics {
  if (message === VORONOI3D_CONTEXT_LOST) return "lost";
  if (message === VORONOI3D_TOO_MANY_FACES) return "memory";
  return reason === "webgl" ? "webgl" : "failed";
}

/**
 * The size of the 3D view: in the page (`off`), filling the browser window (`window`), or the whole screen
 * (`screen`, the browser's Fullscreen API; falls back to `window` where the shell refuses it). Esc goes back.
 * While enlarged, `view3d-filling` on <html> lifts the `.inspection` container, which would otherwise be the
 * containing block of the fixed-position view.
 */
type FillMode = "off" | "window" | "screen";

function useFill(target: { readonly current: HTMLElement | null }) {
  const [mode, setMode] = useState<FillMode>("off");
  useEffect(() => {
    if (mode === "off") return;
    const root = document.documentElement;
    root.classList.add("view3d-filling");
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === "Escape" && mode === "window") setMode("off");
    };
    const onFullscreen = (): void => {
      if (document.fullscreenElement == null) setMode((m) => (m === "screen" ? "off" : m));
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      root.classList.remove("view3d-filling");
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, [mode]);
  // Leaving the tab's content (a new build, another file) also leaves the full screen.
  useEffect(
    () => () => {
      const el = target.current;
      if (el !== null && document.fullscreenElement === el) void document.exitFullscreen?.();
    },
    [target],
  );
  const enter = useCallback(
    (m: Exclude<FillMode, "off">): void => {
      const el = target.current;
      if (m === "screen" && el !== null && typeof el.requestFullscreen === "function") {
        setMode("screen");
        el.requestFullscreen().catch(() => setMode("window"));
        return;
      }
      setMode("window");
    },
    [target],
  );
  const exit = useCallback((): void => {
    if (document.fullscreenElement != null) void document.exitFullscreen?.();
    setMode("off");
  }, []);
  return { mode, enter, exit };
}

interface BuiltProps {
  path: string;
  built: Built;
  view: Voronoi3dViewState;
  setView: (update: (v: Voronoi3dViewState) => Voronoi3dViewState) => void;
  models: readonly SummaryModel[];
  map: MapArray | null;
  /** A build runs (Build or a change of the uncertainty statistic). */
  busy: boolean;
  pendingUncertaintyStat: Voronoi3dUncertaintyStat | null;
  onUncertaintyStat: (stat: Voronoi3dUncertaintyStat) => void;
}

function BuiltView({ path, built, view, setView, models, map, busy, pendingUncertaintyStat, onUncertaintyStat }: BuiltProps) {
  const { data } = built;
  const { meta } = data;
  const selection = useSelection();
  const focus = selection.focus;
  const model = models.find((m) => m.index === built.params.model);
  const prob = probabilityClass(meta, built.params, model);
  const probText = prob === null ? null : probabilityLabel(prob.id, safeText(prob.name, 60));
  // `M1 lithology Probability of class 2 sand` for a probability, else `M1 lithology Mode`
  const label = probText === null ? modelLabel(built, models) : `${modelLabel({ ...built, params: { ...built.params, stat: "" } }, models).trimEnd()} ${probText}`;
  const classes = useMemo(() => classesOf(data, model), [data, model]);
  const describe = useCallback(
    (v: number): string => {
      if (!Number.isFinite(v)) return "no value";
      if (!meta.is_discrete || prob !== null) return fmt3(v);
      const i = model?.class_ids.indexOf(Math.round(v)) ?? -1;
      const name = i >= 0 ? model?.class_names[i] : undefined;
      return name === undefined ? String(Math.round(v)) : `${Math.round(v)} ${safeText(name, 40)}`;
    },
    [meta.is_discrete, model, prob],
  );

  const columnOf = useMemo(() => {
    const index = new Map<number, number>();
    for (let c = 0; c < data.sounding.length; c++) index.set(data.sounding[c] as number, c);
    return index;
  }, [data.sounding]);
  const focusColumn = focus === null ? undefined : columnOf.get(focus);
  const nPrisms = useMemo(() => {
    let n = 0;
    for (let i = 0; i < data.values.length; i++) if (Number.isFinite(data.values[i])) n++;
    return n;
  }, [data.values]);
  // Transparency from uncertainty (§3.1): the option as it applies to this build (null while off), and
  // `n_unc_missing`, counted once per build.
  const uo = activeUncertaintyOpacity(data, view);
  const nUncMissing = useMemo(() => countMissingUncertainty(data), [data]);

  const [camera, setCamera] = useState<Voronoi3dCameraCommand | undefined>(undefined);
  const nonce = useRef(0);
  const onCamera = useCallback((preset: Voronoi3dCameraCommand["preset"]) => {
    nonce.current += 1;
    setCamera({ preset, nonce: nonce.current });
  }, []);
  const [graphics, setGraphics] = useState<Graphics>("ok");
  const cameraPosition = useRef<Voronoi3dViewState["camera_position"]>(view.camera_position);
  const onCameraChange = useCallback((p: NonNullable<Voronoi3dViewState["camera_position"]>) => {
    cameraPosition.current = p;
  }, []);
  const onError = useCallback((reason: "webgl" | "other", message: string) => setGraphics(graphicsFailure(reason, message)), []);

  const [hover, setHover] = useAnimationFrameState<Voronoi3dHover | null>(null);
  const [redraw, setRedraw] = useState(0);

  const onPick = useCallback(
    (sounding: number | null) => {
      if (sounding === null) return;
      setFocus(sounding, lineOf(map, sounding));
    },
    [map],
  );

  const elevationTop = (c: number, k: number): number => (meta.origin[2] ?? 0) + (data.elevation[c] ?? NaN) - (meta.z[k] ?? NaN);
  const valueAt = (c: number, k: number): number => data.values[c * meta.n_layers + k] ?? NaN;

  // ---- screen-reader summary, refreshed after a pause ----
  const focusTop = focusColumn === undefined ? null : valueAt(focusColumn, 0);
  const nDuplicate = built.result?.n_duplicate ?? 0;
  const duplicates = duplicatesText(nDuplicate);
  const text = summaryText({
    nDuplicate,
    label,
    meta,
    view,
    describe,
    focus: focus === null ? null : { sounding: focus, value: focusTop === null || !Number.isFinite(focusTop) ? null : focusTop },
    uncertainty: uo === null ? null : { uo, nMissing: nUncMissing },
  });
  const [summary, setSummary] = useState(text);
  useEffect(() => {
    const id = setTimeout(() => setSummary(text), SUMMARY_DELAY_MS);
    return () => clearTimeout(id);
  }, [text]);

  const ids = { summary: useId(), keys: useId() };
  const layoutRef = useRef<HTMLDivElement>(null);
  const fill = useFill(layoutRef);
  const filling = fill.mode !== "off";
  const colourMeta = {
    label: probText ?? label,
    colourSource: meta.colour_source,
    clim: [meta.clim[0] ?? 0, meta.clim[1] ?? 1] as [number, number],
    log: meta.log,
    lut: meta.lut,
    kind: classes === null ? ("continuous" as const) : ("categorical" as const),
    classes,
  };

  return (
    <div className="view3d-built">
      <div ref={layoutRef} className={`view3d-layout${filling ? " view3d-layout--fill" : ""}`}>
        <div className="view3d-fill-bar" role="group" aria-label="Size of the 3D view">
          {filling ? (
            <button type="button" className="button button--small" onClick={fill.exit}>
              {fill.mode === "screen" ? "Exit full screen (Esc)" : "Back to the page (Esc)"}
            </button>
          ) : (
            <>
              <button type="button" className="button button--small" onClick={() => fill.enter("window")}>
                Fill window
              </button>
              <button type="button" className="button button--small" onClick={() => fill.enter("screen")}>
                Full screen
              </button>
            </>
          )}
        </div>
        <div className="view3d-canvas">
          {graphics === "webgl" ? (
            <p role="alert" className="app-status app-status--unavailable">
              {WEBGL_TEXT}
            </p>
          ) : graphics === "memory" ? (
            <p role="alert" className="app-status app-status--unavailable">
              {VORONOI3D_BROWSER_MEMORY}
            </p>
          ) : graphics === "lost" || graphics === "failed" ? (
            <div role="alert" className="app-status app-status--unavailable">
              <p>{graphics === "lost" ? CONTEXT_LOST_TEXT : DRAW_FAILED_TEXT}</p>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setGraphics("ok");
                  setRedraw((n) => n + 1);
                }}
              >
                Redraw
              </button>
            </div>
          ) : (
            <Voronoi3dView
              key={redraw}
              data={data}
              view={view}
              focus={focus}
              onPick={onPick}
              onHover={setHover}
              camera={camera}
              onCameraChange={onCameraChange}
              onError={onError}
              ariaLabel={`3D model of ${label}`}
              ariaDescribedBy={`${ids.summary} ${ids.keys}`}
            />
          )}
        </div>
        <Voronoi3dRail
          meta={meta}
          view={view}
          label={label}
          describe={describe}
          setView={setView}
          onCamera={onCamera}
          uncertainty={{
            model: built.params.model,
            stats: model?.stats ?? [],
            busy,
            pending: pendingUncertaintyStat,
            onStat: onUncertaintyStat,
            nMissing: nUncMissing,
            note: built.result?.uncertainty_note ?? null,
            focusKey: built.fromUncertaintySelect ? built.jobId : null,
          }}
        />
        {filling && (
          <div className="view3d-fill-foot">
            <Colorbar meta={colourMeta} />
            <p className="hint">{hoverText(hover, data, label, describe, map, view, uo)}</p>
          </div>
        )}
      </div>
      <p id={ids.summary} className="viz-summary">
        {summary}
      </p>
      <p id={ids.keys} className="viz-hint">
        {VORONOI3D_KEY_HINT}
      </p>
      {!filling && <Colorbar meta={colourMeta} />}
      {/* view-3d §2 (ADR-0016): the function named, the call folded behind Show Python (no Copy as Python, §6). */}
      {/* With an uncertainty block the call text has a second call on its own line (§2): made safe line by line. */}
      <PythonFold code={libraryCallLines(meta.library_call, (line) => safeText(line, 600))} subject="the 3D build" className="view3d-call" />
      <p className="hint view3d-caption">
        {`${meta.n_columns.toLocaleString("en-US")} columns × ${meta.n_layers.toLocaleString("en-US")} layers, ${nPrisms.toLocaleString("en-US")} prisms (cells without a value are left out).`}
      </p>
      {prob !== null && <ProbabilityNote id={prob.id} name={safeText(prob.name, 60)} im={meta.model} />}
      {uo !== null && <UncertaintyNote stat={uo.stat} im={meta.model} />}
      {duplicates !== null && <p className="hint view3d-duplicates">{duplicates}</p>}
      {notInverted3dText(meta) !== null && <p className="hint view3d-not-inverted">{notInverted3dText(meta)}</p>}
      <FocusLine
        focus={focus}
        column={focusColumn}
        data={data}
        stride={built.params.stride}
        line={focus === null ? null : (selection.line ?? null)}
      />
      <p className="hint view3d-hover">{hoverText(hover, data, label, describe, map, view, uo)}</p>
      <Downloads path={path} built={built} view={view} cameraPosition={cameraPosition} />
      <details className="view3d-column">
        <summary>Values of the focused column</summary>
        {focusColumn === undefined ? (
          <p className="hint">Focus a sounding to list its values.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <caption className="visually-hidden">{`Values of ${label} at sounding #${focus ?? ""}`}</caption>
              <thead>
                <tr>
                  <th scope="col">Layer</th>
                  <th scope="col">Depth [m]</th>
                  <th scope="col">Elevation [m]</th>
                  <th scope="col">{probText ?? "Value"}</th>
                  {uo !== null && (
                    <>
                      <th scope="col">{uo.stat}</th>
                      <th scope="col">Opacity</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: meta.n_layers }, (_, k) => (
                  <tr key={k}>
                    <td>{meta.iz[k] ?? k}</td>
                    <td>{`${fmt3(meta.z[k] ?? NaN)} to ${fmt3(meta.z[k + 1] ?? NaN)}`}</td>
                    <td>{`${fmt3(elevationTop(focusColumn, k))} to ${fmt3(elevationTop(focusColumn, k + 1))}`}</td>
                    <td>{describe(valueAt(focusColumn, k))}</td>
                    {uo !== null && <UncertaintyCells data={data} view={view} uo={uo} cell={focusColumn * meta.n_layers + k} />}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  );
}

function FocusLine({
  focus,
  column,
  data,
  stride,
  line,
}: {
  focus: number | null;
  column: number | undefined;
  data: Voronoi3dData;
  stride: number;
  line: number | null;
}) {
  let text = "";
  // A sounding of the selection (`ii = arange(n)[::stride]`) without a column: a shared location or no value.
  if (focus !== null && column === undefined && focus % stride === 0) {
    text = `Focus sounding #${focus} is not in the 3D model (it shares a location with another sounding, or it has no value).`;
  } else if (focus !== null && column === undefined) {
    text = `Focus sounding #${focus} is not in the 3D model (every ${ordinal(stride)} sounding was built).`;
  } else if (focus !== null && column !== undefined) {
    const x = (data.meta.origin[0] ?? 0) + (data.xy[2 * column] ?? NaN);
    const y = (data.meta.origin[1] ?? 0) + (data.xy[2 * column + 1] ?? NaN);
    const fmt = (v: number) => (Number.isFinite(v) ? String(Math.round(v)) : "-");
    text = `Focus: sounding #${focus}, line ${line ?? "-"}, x ${fmt(x)} m, y ${fmt(y)} m.`;
  }
  return (
    <p className="explore-focus" aria-live="polite">
      {text}
    </p>
  );
}

const insideThreshold = (value: number, view: Voronoi3dViewState): boolean =>
  value >= Math.min(view.threshold[0], view.threshold[1]) && value <= Math.max(view.threshold[0], view.threshold[1]);

/** The stored uncertainty of a cell (NaN when it has none). */
const uncertaintyAt = (data: Voronoi3dData, cell: number): number => (data.uncertainty ?? null)?.[cell] ?? NaN;

function hoverText(
  h: Voronoi3dHover | null,
  data: Voronoi3dData,
  label: string,
  describe: (v: number) => string,
  map: MapArray | null,
  view: Voronoi3dViewState,
  uo: Voronoi3dUncertaintyOpacity | null,
): string {
  if (h === null) return "Point at a prism to read its value.";
  const { meta } = data;
  const k = h.layer;
  const zTop = meta.z[k] ?? NaN;
  const zBot = meta.z[k + 1] ?? NaN;
  const surface = (meta.origin[2] ?? 0) + (data.elevation[h.column] ?? NaN);
  const line = lineOf(map, h.sounding);
  const base = `${label}: ${describe(h.value)} (sounding #${h.sounding}, line ${line ?? "-"}, layer ${meta.iz[k] ?? k}: depth ${fmt3(zTop)} to ${fmt3(zBot)} m, elevation ${fmt3(surface - zTop)} to ${fmt3(surface - zBot)} m)`;
  if (uo === null) return base;
  // While §3.1 is on: the cell's uncertainty and its drawn opacity (the renderer's, else the same rule from the arrays).
  const cell = h.column * meta.n_layers + k;
  const u = h.uncertainty ?? uncertaintyAt(data, cell);
  const opacity = h.opacity ?? cellDrawnOpacity(data, view, cell);
  return base + hoverUncertaintyText(uo.stat, u, opacity, insideThreshold(h.value, view), view.opacity_out);
}

/** The caption hint of a class probability (§2): the app reads `/M{im}/P`, so this is not a library figure. */
function ProbabilityNote({ id, name, im }: { id: number; name: string; im: number }) {
  const parts = probabilityNoteParts(id, name, im);
  return (
    <p className="hint view3d-probability-note">
      {parts.before}
      <code>{parts.dataset}</code>
      {parts.after}
    </p>
  );
}

/** The caption note while transparency from uncertainty is on (§2); the dataset in the mono font. */
function UncertaintyNote({ stat, im }: { stat: Voronoi3dUncertaintyStat; im: number }) {
  const parts = uncertaintyNoteParts(stat, im);
  return (
    <p className="hint view3d-uncertainty-note">
      {parts.before}
      <code>{parts.dataset}</code>
      {parts.after}
    </p>
  );
}

/** The `{stat}` and `Opacity` cells of one layer of the column table while §3.1 is on (§4). */
function UncertaintyCells({ data, view, uo, cell }: { data: Voronoi3dData; view: Voronoi3dViewState; uo: Voronoi3dUncertaintyOpacity; cell: number }) {
  const value = data.values[cell] ?? NaN;
  const [u, opacity] = columnUncertaintyCells(uo.stat, value, uncertaintyAt(data, cell), cellDrawnOpacity(data, view, cell), insideThreshold(value, view));
  return (
    <>
      <td>{u}</td>
      <td>{opacity}</td>
    </>
  );
}

// ---- downloads -----------------------------------------------------------------------------------

function VtuLine({ path, built, vtu, lineId, onStopped }: { path: string; built: Built; vtu: VtuExport; lineId: string; onStopped: () => void }) {
  const { slot, estimate, refused } = vtu;
  const status = slot.status;
  const verified = useRef(false);
  const doneId = slot.phase === "done" ? (status?.id ?? null) : null;
  const fileName = vtuFileName(path, status?.voronoi3d_params?.stat ?? built.params.stat);
  const fileBytes = status?.vtu_result?.file_bytes ?? slot.estimate?.vtu?.file_bytes ?? null;

  const onSave = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    // The second click is the one this handler made after the check: the browser follows the link.
    if (verified.current) {
      verified.current = false;
      return;
    }
    event.preventDefault();
    const link = event.currentTarget;
    if (doneId === null) return;
    void vtu.checkSaved(doneId).then((ok) => {
      if (!ok) return;
      verified.current = true;
      link.click();
    });
  };

  return (
    <div id={lineId} className="view3d-vtu">
      {slot.phase === "idle" && refused !== null && <p className="app-status app-status--unavailable">{refused}</p>}
      {slot.phase === "idle" && refused === null && estimate.status === "loading" && (
        <p role="status" aria-live="polite" className="hint">
          Estimating the .vtu size...
        </p>
      )}
      {slot.phase === "idle" && refused === null && estimate.status === "error" && (
        <p role="alert" className="app-status app-status--unavailable">
          {estimate.error}
        </p>
      )}
      {slot.phase === "idle" && refused === null && estimate.status === "ok" && estimate.data !== null && vtuIdleText(estimate.data) !== null && (
        <p className="hint">{vtuIdleText(estimate.data)}</p>
      )}
      {slot.phase === "expired" && slot.message !== null && <p className="app-status">{slot.message}</p>}
      <JobStatusView
        slot={slot}
        label=".vtu file"
        confirmText={vtuConfirmText}
        cancelledText={VTU_CANCELLED}
        onStopped={onStopped}
        done={
          doneId === null ? null : (
            <>
              <p role="status" aria-live="polite" className="hint">
                The .vtu file is ready.
              </p>
              <div className="button-row">
                <a className="button button--primary" href={vtuUrl(doneId)} download={fileName} onClick={onSave}>
                  {`Save ${fileName}${fileBytes === null ? "" : ` (${megabytes(fileBytes)} MB)`}`}
                </a>
              </div>
              {vtu.saveError !== null && (
                <p role="alert" className="app-status app-status--unavailable">
                  {vtu.saveError}
                </p>
              )}
            </>
          )
        }
      />
    </div>
  );
}

/** The text of a refused native viewer (the server's detail is matched against its constants, never shown). */
export function nativeViewerError(status: number | null, detail: string | null): string {
  if (status === 409 && detail === "the native viewer is not installed") {
    return "The native viewer is not installed on the server: run uv sync --extra desktop, then restart integrate-ui.";
  }
  if (status === 409 && detail === "the server has no display") {
    return "The server has no display: the native viewer opens on the machine that runs integrate-ui.";
  }
  if (status === 404) return "This 3D model has expired: build it again.";
  if (status === 409) return "This 3D model cannot be opened: the file changed since it was built. Build it again.";
  return "The native viewer could not be opened.";
}

function Downloads({
  path,
  built,
  view,
  cameraPosition,
}: {
  path: string;
  built: Built;
  view: Voronoi3dViewState;
  cameraPosition: { current: Voronoi3dViewState["camera_position"] };
}) {
  const vtu = useVtuExport(built.jobId, built.result);
  const [copied, setCopied] = useState<string>("");
  const [fallback, setFallback] = useState<string | null>(null);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const downloadRef = useRef<HTMLButtonElement>(null);
  const wantFocus = useRef(false);
  const lineId = useId();
  const disabled = vtu.refused !== null || vtu.busy;

  useEffect(() => {
    if (fallback !== null) fallbackRef.current?.select();
  }, [fallback]);

  // After "Do not run" or "Cancel" of the export the focus goes back to "Download .vtu" (design §4), once the
  // button is enabled again.
  useEffect(() => {
    if (!wantFocus.current || disabled) return;
    wantFocus.current = false;
    downloadRef.current?.focus();
  }, [disabled, vtu.slot.phase]);

  const currentState = () => (cameraPosition.current === undefined ? view : { ...view, camera_position: cameraPosition.current });
  const [native, setNative] = useState<{ busy: boolean; text: string; failed: boolean }>({ busy: false, text: "", failed: false });
  // ADR-0012: the same view state as "Copy view state", drawn by the library's own plot_voronoi_3d in a pyvistaqt
  // window on the machine of the server.
  const openNative = async () => {
    setNative({ busy: true, text: "Opening the native viewer...", failed: false });
    let status: number | null = null;
    let detail: string | null = null;
    try {
      const body = JSON.parse(viewStateJson(currentState())) as components["schemas"]["Voronoi3dViewState"];
      const r = await api.POST("/api/jobs/{job_id}/native-view", { params: { path: { job_id: built.jobId } }, body });
      if (r.response.ok) {
        setNative({ busy: false, text: "Opened in a native window (it can take a few seconds to appear).", failed: false });
        return;
      }
      status = r.response.status;
      const e = r.error as { detail?: unknown } | undefined;
      detail = typeof e?.detail === "string" ? e.detail : null;
    } catch {
      status = null;
    }
    setNative({ busy: false, text: nativeViewerError(status, detail), failed: true });
  };

  const copy = async () => {
    const state = currentState();
    const text = viewStateJson(state);
    setFallback(null);
    try {
      if (navigator.clipboard === undefined) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      setCopied("Copied.");
    } catch {
      setCopied("");
      setFallback(text);
    }
  };

  return (
    <div className="view3d-downloads">
      <div className="button-row">
        <button
          ref={downloadRef}
          type="button"
          className="button"
          disabled={disabled}
          aria-describedby={vtu.refused !== null ? lineId : undefined}
          onClick={vtu.request}
        >
          Download .vtu
        </button>
        <button type="button" className="button" onClick={() => void copy()}>
          Copy view state
        </button>
        <button type="button" className="button" disabled={native.busy} onClick={() => void openNative()}>
          Open in native viewer
        </button>
        <span role="status" aria-live="polite" className="hint">
          {copied}
        </span>
      </div>
      {native.text !== "" && (
        <p role={native.failed ? "alert" : "status"} className={native.failed ? "app-status app-status--unavailable" : "hint"}>
          {native.text}
        </p>
      )}
      <VtuLine
        path={path}
        built={built}
        vtu={vtu}
        lineId={lineId}
        onStopped={() => {
          wantFocus.current = true;
        }}
      />
      {fallback !== null && (
        <label className="field">
          The clipboard is not available: copy the view state from here.
          <textarea ref={fallbackRef} readOnly rows={8} value={fallback} className="view3d-fallback" />
        </label>
      )}
    </div>
  );
}
