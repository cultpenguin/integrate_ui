// The region data panel of the data browser (docs/design/data-browser.md "Region data panel"): every observed curve
// of the map's lasso or box region with its envelope, noise, prior band and, for a POST file, the posterior predicted
// band. Title with counts, the legend as layer toggles, the plot, the caption with Copy as Python, and the table.
import { useEffect, useId, useMemo, useState, type Ref } from "react";
import {
  cell,
  count,
  layerStates,
  OBSERVED_P50,
  posteriorLoadingText,
  posteriorSoundings,
  regionCaption,
  regionPython,
  regionTitle,
  REGION_LOADING,
  strideHint,
  tableRows,
  type LayerState,
  type RegionLayer,
} from "./regionPanel";
import { DEFAULT_REGION_LAYERS, RegionDataPlot, type RegionLayers } from "../viz";
import type { RegionDataApi } from "./useRegionData";

const LAYERS_KEY = "integrate-ui:region-layers";
const COPIED_TEXT = "Copied.";
const NARROW = "(max-width: 900px)";

/** The toggles persist for the session (per browser tab), not per region. */
function readLayers(): RegionLayers {
  try {
    const raw = globalThis.sessionStorage?.getItem(LAYERS_KEY);
    if (raw === null || raw === undefined) return DEFAULT_REGION_LAYERS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_REGION_LAYERS;
    const out: Record<string, boolean> = { ...DEFAULT_REGION_LAYERS };
    for (const k of Object.keys(DEFAULT_REGION_LAYERS)) {
      const v = (parsed as Record<string, unknown>)[k];
      if (typeof v === "boolean") out[k] = v;
    }
    return out as unknown as RegionLayers;
  } catch {
    return DEFAULT_REGION_LAYERS;
  }
}

function writeLayers(layers: RegionLayers): void {
  try {
    globalThis.sessionStorage?.setItem(LAYERS_KEY, JSON.stringify(layers));
  } catch {
    // no storage: the toggles last as long as the page
  }
}

/** 320 px, 240 px under 900 px (the design's plot height). */
function usePlotHeight(): number {
  const media = () => (typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(NARROW) : null);
  const [narrow, setNarrow] = useState(() => media()?.matches ?? false);
  useEffect(() => {
    const query = media();
    if (query === null) return;
    const on = () => setNarrow(query.matches);
    query.addEventListener("change", on);
    return () => query.removeEventListener("change", on);
  }, []);
  return narrow ? 240 : 320;
}

export interface DataRegionPanelProps {
  readonly region: RegionDataApi;
  readonly path: string;
  readonly dataId: number;
  readonly isPost: boolean;
  /** A DATA file with a PRIOR chosen in the picker. */
  readonly priorChosen: boolean;
  /** The PRIOR chosen for a DATA file (null: none). */
  readonly prior?: string | null;
  /** The data type's `noise_model` attribute (null: missing). */
  readonly noiseModel?: string | null;
  /** The map's stride (every Nth sounding drawn). */
  readonly stride: number;
  /** LINE of a file sounding (the map's), for the plot's tooltip and the focus of a clicked curve. */
  readonly lineOf?: ((index: number) => number | null) | null;
  /** The panel frame, scrolled into view after a draw or by the jump button under the map. */
  readonly frameRef?: Ref<HTMLElement>;
  /** The panel title (`tabindex=-1`): the jump button moves keyboard focus here. */
  readonly titleRef?: Ref<HTMLHeadingElement>;
}

export default function DataRegionPanel({ region: r, path, dataId, isPost, priorChosen, prior = null, noiseModel = null, stride, lineOf = null, frameRef, titleRef }: DataRegionPanelProps) {
  const [layers, setLayers] = useState<RegionLayers>(readLayers);
  const height = usePlotHeight();
  const ids = { title: useId(), caption: useId() };
  const indices = r.indices;
  const meta = r.data?.meta;
  const postMeta = r.posterior?.meta;
  // The region's np.r_ runs cost tens of ms on a large region: once per answer, not once per focus step.
  const call = useMemo(() => {
    if (indices === null || indices.length === 0) return null;
    const input = { path, isPost, dataId, indices, prior, noiseModel, data: r.data, posterior: r.posterior };
    return { caption: regionCaption(input), python: regionPython(input) };
    // `meta` and `postMeta` stand for the answers (a new answer is a new meta object)
  }, [path, isPost, dataId, indices, meta, postMeta, prior, noiseModel]);
  if (indices === null || indices.length === 0) return null;
  const data = r.data;
  const toggle = (key: RegionLayer) =>
    setLayers((current) => {
      const next = { ...current, [key]: !current[key] } as RegionLayers;
      writeLayers(next);
      return next;
    });
  // While a new region loads, the title already counts it; the curves drawn are those of the answer.
  const title = data !== null && !r.stale ? regionTitle(data.meta.n_selected, dataId, data.nCurves) : regionTitle(indices.length, dataId, null);
  const states = data === null ? [] : layerStates(data, r.posterior, { isPost, priorChosen });
  const m = data === null ? 0 : posteriorSoundings(data.meta.n_selected, r.posterior);

  return (
    <section ref={frameRef} className="region-data" aria-labelledby={ids.title}>
      <h3 ref={titleRef} id={ids.title} className="inspection-subheading region-data__title" tabIndex={-1} aria-live="polite">
        {title}
      </h3>
      {stride > 1 && <p className="hint">{strideHint(stride)}</p>}
      {r.loading && (
        <p role="status" className="hint region-data__status">
          <span className="region-spinner" aria-hidden="true" />
          {REGION_LOADING}
        </p>
      )}
      {r.error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {r.error}
        </p>
      )}
      {data !== null && (
        <>
          <Legend states={states} layers={layers} onToggle={toggle} posteriorLoading={r.posteriorLoading} />
          <RegionDataPlot data={data} posterior={r.posterior} posteriorLoading={r.posteriorLoading} layers={layers} stale={r.stale} height={height} lineOf={lineOf ?? undefined} indices={indices} />
          {r.posteriorError !== null && (
            <p role="alert" className="app-status app-status--unavailable">
              {`Posterior predicted data: ${r.posteriorError}`}
            </p>
          )}
          <RegionCaption id={ids.caption} caption={call?.caption ?? ""} python={call?.python ?? ""} loadingText={r.posteriorLoading ? posteriorLoadingText(m) : null} />
          <RegionTable r={r} isPost={isPost} />
        </>
      )}
    </section>
  );
}

function Swatch({ layer }: { layer: RegionLayer | "observedP50" }) {
  const data = "var(--color-kind-data)";
  const text = "var(--color-text)";
  const line = (y: number, stroke: string, width: number, dash?: string, opacity = 1) => (
    <line x1={1} x2={23} y1={y} y2={y} style={{ stroke, strokeWidth: width, strokeDasharray: dash, strokeOpacity: opacity }} />
  );
  let body;
  switch (layer) {
    case "prior":
      body = <rect x={1} y={2} width={22} height={8} style={{ fill: "var(--color-kind-prior)", fillOpacity: 0.25 }} />;
      break;
    case "curves":
      body = (
        <>
          {line(4, data, 1, undefined, 0.5)}
          {line(8, data, 1, undefined, 0.5)}
        </>
      );
      break;
    case "envelope":
      body = (
        <>
          <rect x={1} y={2} width={22} height={8} style={{ fill: data, fillOpacity: 0.15 }} />
          {line(2, data, 1)}
          {line(10, data, 1)}
        </>
      );
      break;
    case "noise":
      body = (
        <g style={{ stroke: data, strokeWidth: 1 }}>
          <line x1={12} x2={12} y1={1} y2={11} />
          <line x1={9} x2={15} y1={1} y2={1} />
          <line x1={9} x2={15} y1={11} y2={11} />
        </g>
      );
      break;
    case "posterior":
      // the band's dashed edges and the dashed p50 between them
      body = (
        <>
          {line(1.5, text, 1, "4 3")}
          {line(6, text, 2, "6 3")}
          {line(10.5, text, 1, "4 3")}
        </>
      );
      break;
    case "observedP50":
      body = line(6, data, 2);
      break;
  }
  return (
    <svg className="region-legend__swatch" width={24} height={12} viewBox="0 0 24 12" aria-hidden="true" focusable="false">
      {body}
    </svg>
  );
}

function Legend({
  states,
  layers,
  onToggle,
  posteriorLoading,
}: {
  states: readonly LayerState[];
  layers: RegionLayers;
  onToggle: (key: RegionLayer) => void;
  posteriorLoading: boolean;
}) {
  return (
    <div role="group" aria-label="Region data layers" className="region-legend">
      {states.map((s) => {
        const disabled = s.reason !== null;
        const busy = posteriorLoading && s.key === "posterior" && !disabled;
        return (
          <button
            key={s.key}
            type="button"
            className="chip region-legend__toggle"
            aria-pressed={!disabled && layers[s.key]}
            disabled={disabled}
            title={s.reason ?? undefined}
            aria-busy={busy || undefined}
            onClick={() => onToggle(s.key)}
          >
            <Swatch layer={s.key} />
            {s.label}
            {busy && <span className="region-spinner" aria-hidden="true" />}
          </button>
        );
      })}
      <span className="region-legend__key">
        <Swatch layer="observedP50" />
        {OBSERVED_P50}
      </span>
    </div>
  );
}

function RegionCaption({ id, caption, python, loadingText }: { id: string; caption: string; python: string; loadingText: string | null }) {
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState<string | null>(null);
  useEffect(() => {
    setStatus("");
    setFallback(null);
  }, [python]);
  const copy = async () => {
    try {
      if (navigator.clipboard === undefined) throw new Error("no clipboard");
      await navigator.clipboard.writeText(python);
      setFallback(null);
      setStatus(COPIED_TEXT);
    } catch {
      setStatus("");
      setFallback(python);
    }
  };
  return (
    <div className="explore-caption">
      {loadingText !== null && (
        <p role="status" className="hint region-data__status">
          <span className="region-spinner" aria-hidden="true" />
          {loadingText}
        </p>
      )}
      <p id={id} className="hint explore-call">
        {caption}
      </p>
      <div className="button-row">
        <button type="button" className="button" aria-describedby={id} onClick={() => void copy()}>
          Copy as Python
        </button>
        <span role="status" aria-live="polite" className="hint">
          {status}
        </span>
      </div>
      {fallback !== null && (
        <label className="field">
          The clipboard is not available: copy the Python from here.
          <textarea readOnly rows={8} value={fallback} className="explore-fallback" />
        </label>
      )}
    </div>
  );
}

function RegionTable({ r, isPost }: { r: RegionDataApi; isPost: boolean }) {
  const [open, setOpen] = useState(false);
  const data = r.data;
  if (data === null) return null;
  return (
    <details className="region-table" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>Show as table</summary>
      {open && (
        <div className="table-scroll">
          <table className="data-table">
            <caption className="visually-hidden">{`Observed data of ${count(data.meta.n_selected)} soundings in the region, by data number`}</caption>
            <thead>
              <tr>
                <th scope="col">Data number</th>
                <th scope="col">n with a value</th>
                <th scope="col">Observed p5</th>
                <th scope="col">Observed p50</th>
                <th scope="col">Observed p95</th>
                <th scope="col">Median d_std</th>
                {isPost && <th scope="col">Posterior p50</th>}
              </tr>
            </thead>
            <tbody>
              {tableRows(data, r.posterior).map((row) => (
                <tr key={row.gate}>
                  <th scope="row">{row.gate}</th>
                  <td>{count(row.nValid)}</td>
                  <td>{cell(row.p5)}</td>
                  <td>{cell(row.p50)}</td>
                  <td>{cell(row.p95)}</td>
                  <td>{cell(row.std)}</td>
                  {isPost && <td>{cell(row.post)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
