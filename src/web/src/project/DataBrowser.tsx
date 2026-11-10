import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import {
  Colorbar,
  DATA_BROWSER_TOOLS,
  DataPlot,
  describeValue,
  getSelection,
  MapView,
  mapLineOf,
  pointOfSounding,
  setLine,
  useSelection,
  type Region,
  type RegionDrawnEvent,
} from "../viz";
import { LoadingBadge } from "../ui/loading";
import DataRegionPanel from "./DataRegionPanel";
import { safeText } from "./format";
import {
  DATA_BROWSER_MAP_PURPOSE,
  REGION_DRAW_HINT,
  REGION_EMPTY,
  REGION_JUMP_ARROW,
  REGION_PLACEHOLDER,
  regionJumpLabel,
  regionJumpText,
} from "./regionPanel";
import { jumpToPanel, revealPanel } from "./regionScroll";
import { useRegionData } from "./useRegionData";
import { NO_DATA_TEXT, initialGate, useDataBrowser, type DataBrowserApi } from "./useDataBrowser";

/** The PRIOR picker of a DATA file: the PRIOR files of the project and the chosen one (null: none). */
export interface PriorChoice {
  readonly files: readonly string[];
  readonly chosen: string | null;
  readonly onChoose: (path: string | null) => void;
}

const KEY_HINT =
  "Click a sounding on the map, then use the arrow keys: the two arrows of the flight line's direction step along it (Shift: 10 at a time), the other two jump to the nearest sounding of the neighbouring line. Page Up/Down step 100, Home and End go to the ends of the line.";

/**
 * Browse the observed data sounding by sounding: LEFT the map of all soundings with the focus, RIGHT its observed data
 * with the PRIOR's data behind and, for a POST file, the posterior's predicted data. `path` is a DATA or POST file.
 */
export default function DataBrowser({
  path,
  priors = null,
  onSettled,
}: {
  path: string;
  priors?: PriorChoice | null;
  /** Told once the summary is known: whether there is observed data with coordinates to browse. */
  onSettled?: (available: boolean) => void;
}) {
  const prior = priors?.chosen ?? null;
  const source = useMemo(() => ({ path, prior }), [path, prior]);
  const b = useDataBrowser(source);
  const ids = { type: useId(), colour: useId(), gate: useId(), line: useId(), prior: useId() };
  const data = b.summary.data;
  const type = data?.data_types.find((t) => t.id === b.dataId) ?? null;
  const settled = b.summary.status === "ok" || b.summary.status === "error";
  const available = data !== null && data.has_geometry && data.data_found;
  const isPost = data?.source === "post";
  const { region } = useSelection();
  const mapData = b.map.data;
  const lineOf = useMemo(() => (mapData === null ? null : mapLineOf(mapData)), [mapData]);
  const r = useRegionData({ path, prior, dataId: b.dataId, map: b.map.data, region, isPost, enabled: data?.data_found === true });
  useEffect(() => {
    if (settled) onSettled?.(available);
  }, [settled, available, onSettled]);
  const frameRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The region a plain (replace) lasso or box drawn on this map produced: its panel frame is scrolled into view once it
  // renders (docs/design/data-browser.md "Scroll on draw"). The map calls back before React re-renders; the store
  // already holds the new region. Edits (Shift, Alt), clears and regions from other views leave it null.
  const pendingScroll = useRef<Region | null>(null);
  const onRegionDrawn = useCallback((e: RegionDrawnEvent) => {
    pendingScroll.current = e.mode === "replace" && e.count > 0 ? (getSelection().region ?? null) : null;
  }, []);
  const regionCount = r.indices?.length ?? null;
  useEffect(() => {
    const want = pendingScroll.current;
    if (want === null) return;
    if (getSelection().region !== want) {
      pendingScroll.current = null; // superseded before it was drawn
      return;
    }
    if (region !== want) return; // this render does not show it yet
    pendingScroll.current = null;
    if (frameRef.current !== null) revealPanel(frameRef.current);
  });
  const showRegion = data !== null && data.has_geometry && b.map.data !== null && b.dataId !== null;

  return (
    <section className="data-browser" aria-label="Browse the observed data">
      <h3 className="inspection-subheading">Observed data</h3>
      {b.summary.status === "loading" && data === null && (
        <p role="status" aria-live="polite" className="app-status">
          Loading the data summary...
        </p>
      )}
      {b.summary.error !== null &&
        (b.summary.error === NO_DATA_TEXT ? (
          <p className="app-status">{`${NO_DATA_TEXT}. The library figure is below.`}</p>
        ) : (
          <p role="alert" className="app-status app-status--unavailable">
            {b.summary.error}
          </p>
        ))}
      {data !== null && data.source === "post" && !data.data_found && (
        <p className="app-status">The DATA file named in this posterior was not found in the project: there is no observed data to show.</p>
      )}
      {data !== null && data.n_bins > 0 && (
        <p className="hint">{`This posterior is merged from ${data.n_bins} flight-height intervals (f5_post_bin): the predicted data and the prior data of a sounding come from the posterior and prior of its own interval.`}</p>
      )}
      {data !== null && !data.has_geometry && <p className="app-status">This file has no coordinates (UTMX, UTMY): there is no map.</p>}
      {data !== null && (
        <div className="explore-controls">
          {priors !== null && (
            <div className="field field--row">
              <label htmlFor={ids.prior}>Prior data</label>
              <select id={ids.prior} value={priors.chosen ?? ""} onChange={(e) => priors.onChoose(e.target.value === "" ? null : e.target.value)}>
                <option value="">(none)</option>
                {priors.files.map((f) => (
                  <option key={f} value={f}>
                    {safeText(f, 120)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {data.data_types.length > 0 && (
            <div className="field field--row">
              <label htmlFor={ids.type}>Data type</label>
              <select id={ids.type} value={b.dataId ?? ""} onChange={(e) => b.setDataId(Number(e.target.value))}>
                {data.data_types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {`D${t.id} ${safeText(t.label ?? t.name ?? "", 60)} (${t.n_data} ${t.n_data === 1 ? "value" : "values"})${t.used_in_inversion === false ? ", not used in the inversion" : ""}`}
                  </option>
                ))}
              </select>
            </div>
          )}
          <ColourControls b={b} ids={ids} />
          {data.lines.length > 0 && (
            <div className="field field--row">
              <label htmlFor={ids.line}>Line</label>
              <select id={ids.line} value={b.line ?? ""} onChange={(e) => setLine(e.target.value === "" ? null : Number(e.target.value))}>
                {b.line === null && <option value="">(none)</option>}
                {data.lines.map((l) => (
                  <option key={l.id} value={l.id}>{`${l.id} (${l.count} soundings)`}</option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}
      {data !== null && priors !== null && priors.chosen !== null && type !== null && !type.prior_compatible && (
        <p className="hint">{`The chosen PRIOR has no data of ${type.n_data} values for D${type.id} (its /D${type.id_prior}): prior data are not shown.`}</p>
      )}
      {data !== null && priors !== null && priors.chosen === null && priors.files.length > 0 && (
        <p className="hint">Choose a PRIOR file above to draw its data behind the observed data.</p>
      )}
      {data !== null && data.has_geometry && (
        <div className="data-browser__views" onKeyDown={b.onKeyDown}>
          <div className="explore-view">
            {b.map.status === "loading" && b.map.data === null && (
              <p role="status" aria-live="polite" className="hint">
                Loading the map...
              </p>
            )}
            <LoadingBadge active={b.map.status === "loading" && b.map.data !== null} label="Loading the map…" />
            {b.map.error !== null && (
              <p role="alert" className="app-status app-status--unavailable">
                {b.map.error}
              </p>
            )}
            {b.map.data !== null && (
              <>
                <MapView
                  map={b.map.data}
                  arrowKeys="none"
                  followFocus
                  height={460}
                  tools={DATA_BROWSER_TOOLS}
                  toolPurpose={DATA_BROWSER_MAP_PURPOSE}
                  onRegionDrawn={onRegionDrawn}
                />
                <Colorbar meta={b.map.data.meta} />
                <FocusLine b={b} />
                {showRegion && regionCount === null && <p className="hint">{REGION_DRAW_HINT}</p>}
                {regionCount === 0 && <p className="hint">{REGION_EMPTY}</p>}
                {showRegion && regionCount !== null && regionCount > 0 && (
                  <p className="region-jump">
                    <button
                      type="button"
                      className="link-button region-jump__button"
                      aria-label={regionJumpLabel(regionCount)}
                      onClick={() => {
                        if (frameRef.current !== null) jumpToPanel(frameRef.current, titleRef.current);
                      }}
                    >
                      {`${regionJumpText(regionCount)} `}
                      <span aria-hidden="true">{REGION_JUMP_ARROW}</span>
                    </button>
                  </p>
                )}
              </>
            )}
          </div>
          <div className="explore-view">
            {b.focus === null ? (
              <p className="hint">Click a sounding on the map to see its data.</p>
            ) : (
              <DataPlot
                data={b.sounding}
                loading={b.soundingLoading}
                error={b.soundingError}
                title={b.sounding?.meta.label ?? `Sounding #${b.focus}`}
                quantity={type === null ? undefined : `D${type.id}${type.unit ? ` (${type.unit})` : ""}`}
                rangeKey={`${path}|${prior ?? ""}|${b.dataId ?? ""}|${b.line ?? ""}`}
                rangeHint={b.lineRange}
              />
            )}
            <p className="hint">{KEY_HINT}</p>
          </div>
        </div>
      )}
      {showRegion && b.map.data !== null && b.dataId !== null && (regionCount === null || regionCount === 0) && (
        <p className="hint region-placeholder">{REGION_PLACEHOLDER}</p>
      )}
      {showRegion && b.map.data !== null && b.dataId !== null && (
        <DataRegionPanel region={r} path={path} dataId={b.dataId} isPost={isPost} priorChosen={!isPost && prior !== null}
          prior={isPost ? null : prior}
          noiseModel={type?.noise_model ?? null}
          stride={b.map.data.meta.stride} lineOf={lineOf} frameRef={frameRef} titleRef={titleRef} />
      )}
    </section>
  );
}

function ColourControls({ b, ids }: { b: DataBrowserApi; ids: { colour: string; gate: string } }) {
  const data = b.summary.data;
  const type = data?.data_types.find((t) => t.id === b.dataId) ?? null;
  if (data === null || b.colour === null) return null;
  const c = b.colour;
  return (
    <>
      <div className="field field--row">
        <label htmlFor={ids.colour}>Colour the map by</label>
        <select
          id={ids.colour}
          value={c.mode === "gate" ? "__gate__" : `s:${c.scalar}`}
          onChange={(e) => {
            const v = e.target.value;
            b.setColour(v === "__gate__" ? { mode: "gate", gate: initialGate(type?.n_data ?? 1) } : { mode: "scalar", scalar: v.slice(2) });
          }}
        >
          {type !== null && <option value="__gate__">Observed data</option>}
          {data.scalars.map((s) => (
            <option key={s} value={`s:${s}`}>
              {safeText(s, 30)}
            </option>
          ))}
        </select>
      </div>
      {c.mode === "gate" && type !== null && type.n_data > 1 && (
        <div className="field field--row explore-layer">
          <label htmlFor={ids.gate}>Data number</label>
          <input
            id={ids.gate}
            type="range"
            min={0}
            max={type.n_data - 1}
            step={1}
            value={Math.min(c.gate, type.n_data - 1)}
            onChange={(e) => b.setColour({ mode: "gate", gate: Number(e.target.value) })}
            aria-valuetext={`data number ${c.gate} of ${type.n_data}`}
          />
          <span>{`#${Math.min(c.gate, type.n_data - 1)} of 0-${type.n_data - 1}`}</span>
        </div>
      )}
    </>
  );
}

/** The focus sounding: index, line, x, y, and the value the map is coloured by. */
function FocusLine({ b }: { b: DataBrowserApi }) {
  const map = b.map.data;
  if (map === null || b.focus === null) return null;
  const p = pointOfSounding(map, b.focus);
  if (p < 0) return <p className="hint">{`Focus sounding #${b.focus} is not drawn (the map shows every ${map.meta.stride}th).`}</p>;
  const fmt = (v: number | undefined | null) => (v === undefined || v === null || !Number.isFinite(v) ? "-" : String(Number(v.toPrecision(6))));
  const value = map.value[p];
  const m = b.sounding?.meta;
  const post = m !== undefined && (m.t !== null || m.chi2 !== null) ? `, T ${fmt(m.t)}, CHI2 ${fmt(m.chi2)}` : "";
  const interval =
    m?.nBins === undefined || m.nBins === null
      ? ""
      : m.bin === null || m.bin === undefined
        ? `; no flight-height interval of the ${m.nBins} holds this sounding (or its files are missing): no posterior or prior data`
        : `; flight-height interval ${m.bin + 1} of ${m.nBins}${m.binEdges ? ` (${fmt(m.binEdges[0])}-${fmt(m.binEdges[1])} m)` : ""}: its own posterior and prior`;
  return (
    <p className="explore-focus" aria-live="polite">
      {`Sounding #${b.focus}, line ${b.line ?? "-"}, x ${fmt(map.x[p])} m, y ${fmt(map.y[p])} m, ${safeText(map.meta.label, 80)}: ${value === undefined ? "-" : describeValue(map.meta, value, fmt)}${post}${interval}`}
    </p>
  );
}
