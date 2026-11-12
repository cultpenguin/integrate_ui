// The left column of the Explore Region block (docs/design/explore-region.md §1–§7): the posterior with depth of the
// region's soundings, its own Statistic select and the inside-vs-outside toggle (view state, not selection), the layer
// toggles, the captions that name every library call and dataset, the plot and a table of the same numbers. Without a
// region it explains itself and offers the map's Lasso and Box (through the map's tool control). No Copy as Python
// (owner decision 2026-11-10). Reads the one selection; writes only through `setFocus` / `clearRegion` (in the plot).
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import PythonFold from "../ui/PythonFold";
import type { MapArray } from "./arrays";
import { ClassLegend } from "./ClassLegend";
import { DEFAULT_REGION_STAT, REGION_STATS, type ExploreRegion, type RegionStat } from "./exploreRegion";
import type { MapToolControl } from "./mapTool";
import { mapLineOf } from "./regionData";
import { formatCount } from "./dataRegionLayout";
import { DEFAULT_POSTERIOR_LAYERS, layerEdges, modelName, posteriorTable, type PosteriorLayers } from "./regionPosteriorLayout";
import { RegionPosteriorPlot } from "./RegionPosteriorPlot";
import { useSelection } from "./selection";
import { useExploreRegion } from "./useExploreRegion";
import { NO_REGION_SOUNDING_INVERTED, type NotInverted } from "./notInverted";
import "./viz.css";

const NARROW = "(max-width: 900px)";

/** 360 px, 280 px under 900 px (design §3). */
function usePlotHeight(): number {
  const media = (): MediaQueryList | null => (typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(NARROW) : null);
  const [narrow, setNarrow] = useState(() => media()?.matches ?? false);
  useEffect(() => {
    const query = media();
    if (query === null) return;
    const on = (): void => setNarrow(query.matches);
    query.addEventListener?.("change", on);
    return () => query.removeEventListener?.("change", on);
  }, []);
  return narrow ? 280 : 360;
}

export interface PosteriorWithDepthProps {
  map: MapArray;
  /** The POST file (project-relative). */
  path: string;
  /** The model `M{model}` the panel summarises (1-based). */
  model: number;
  /** The map's layer of this model (0-based) when the map shows it, else null. */
  mapLayer?: number | null;
  /** The map's tool control: the empty state's draw buttons switch the map's tool and focus the map. */
  toolControl?: MapToolControl | null;
  /** Test seam: the settle delay before a request. */
  delayMs?: number;
  /** The POST's soundings not inverted in this run (`notInvertedOf`); a region of only those shows a sentence, no plot. */
  notInverted?: NotInverted | null;
}

const Code = ({ children }: { children: ReactNode }) => <code className="viz-code">{children}</code>;

/** The panel title (design §5). */
export function posteriorTitle(d: ExploreRegion | null): string {
  if (d === null) return "Posterior with depth";
  const m = d.meta;
  const what = m.stat === "P" ? "class probability" : m.stat;
  return (
    `Posterior with depth of ${formatCount(m.n_selected)} ${m.n_selected === 1 ? "sounding" : "soundings"} (${modelName(d)}, ${what})` +
    (m.stats_subsampled ? `; statistics of ${formatCount(m.n_stats)}` : "") +
    (m.n_selected === 1 ? "; one sounding: no spread" : "")
  );
}

function Swatch({ kind }: { kind: "outside" | "curves" | "band" | "p50" }) {
  return <span className={`viz-swatch viz-swatch--post-${kind}`} aria-hidden="true" />;
}

function Toggle({ pressed, onToggle, children, disabled = false, title }: { pressed: boolean; onToggle: () => void; children: ReactNode; disabled?: boolean; title?: string }) {
  return (
    <button type="button" className="viz-tool viz-region-post__toggle" aria-pressed={!disabled && pressed} disabled={disabled} title={title} onClick={onToggle}>
      {children}
    </button>
  );
}

function Captions({ d, asked, stride }: { d: ExploreRegion; asked: RegionStat | null; stride: number }) {
  const m = d.meta;
  const k = m.model;
  const unc = m.unc_source;
  const lines: ReactNode[] = [];
  if (m.stat_fallback && asked !== null) lines.push(<>{`${asked} is not in this posterior file: ${m.stat} is shown.`}</>);
  if (d.kind === "continuous") {
    lines.push(
      <>
        {"Across-sounding spread of each sounding's posterior "}
        {m.stat} (<Code>integrate_posterior_stats</Code>, <Code>{`/M${k}/${m.stat}`}</Code>); it shows how the region varies, not how certain each
        sounding is
        {unc === null ? (
          <>
            {": this posterior file has no "}
            <Code>{`/M${k}/LogStd`}</Code> or <Code>{`/M${k}/Std`}</Code>, so there is no uncertainty panel.
          </>
        ) : (
          <>
            : see the uncertainty panel (<Code>{`/M${k}/${unc}`}</Code>).
          </>
        )}
      </>,
    );
  } else {
    lines.push(
      <>
        {"Mean over the soundings of each one's class probability "}
        <Code>{`/M${k}/P`}</Code> = the share of the region&apos;s accepted realizations in each class.{" "}
        {unc === null ? (
          <>
            This posterior file has no <Code>{`/M${k}/Entropy`}</Code>: there is no entropy panel.
          </>
        ) : (
          <>
            Right: the entropy of each sounding (<Code>{`/M${k}/Entropy`}</Code>), p50 and p5–p95.
          </>
        )}
      </>,
    );
  }
  lines.push(
    <>
      No exact library figure; for one sounding see <Code>integrate.plot_post_stats</Code>.
    </>,
  );
  if (m.stats_subsampled) {
    lines.push(<>{`Statistics over a random ${formatCount(m.n_stats)} of the ${formatCount(m.n_selected)} soundings (seed ${m.seed}): more than 20 million values.`}</>);
  }
  if (d.kind === "continuous" && m.n_curves > 0 && m.n_curves < m.n_stats) {
    lines.push(<>{`${formatCount(m.n_curves)} of the ${formatCount(m.n_stats)} soundings are drawn as curves (seed ${m.seed}).`}</>);
  }
  if (d.outside !== null) {
    lines.push(
      <>
        {m.outside_subsampled
          ? `Outside the region: ${formatCount(m.n_outside)} soundings; statistics over a random ${formatCount(m.n_outside_stats)} of them (seed ${m.seed}).`
          : `Outside the region: the other ${formatCount(m.n_outside)} soundings of the file.`}
      </>,
    );
  }
  if (m.z_source === "none") lines.push(<>Layer depths are unknown (no z in the PRIOR): one row per layer.</>);
  if (stride > 1) lines.push(<>{`The map shows every ${stride}th sounding; the region holds the drawn ones.`}</>);
  return (
    <div className="hint viz-region-post__caption">
      {lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {/* ADR-0016 (design §5, §6): the one-sounding call folded behind Show Python; no Copy as Python in this panel. */}
      <PythonFold code={`integrate.plot_post_stats(f_post_h5, i_plot=i, im=${k})`} subject="one sounding" className="viz-region-post__python" />
    </div>
  );
}

function Table({ d }: { d: ExploreRegion }) {
  const { head, rows } = posteriorTable(d, layerEdges(d.z, d.nLayers));
  return (
    <details className="viz-region-post__table">
      <summary>Show as table</summary>
      <table className="viz-region__bins">
        <caption>{d.kind === "continuous" ? `Posterior ${d.meta.stat} of the region with depth` : "Class shares of the region with depth"}</caption>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) =>
                j === 0 ? (
                  <th key={j} scope="row">
                    {c}
                  </th>
                ) : (
                  <td key={j}>{c}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function PosteriorWithDepth({ map, path, model, mapLayer = null, toolControl = null, delayMs, notInverted = null }: PosteriorWithDepthProps) {
  const selection = useSelection();
  const ids = useId();
  const height = usePlotHeight();
  const [stat, setStat] = useState<RegionStat>(DEFAULT_REGION_STAT);
  const [compare, setCompare] = useState(true);
  const [layers, setLayers] = useState<PosteriorLayers>(DEFAULT_POSTERIOR_LAYERS);
  const region = selection.region !== undefined && selection.region.mask.length === map.n ? selection.region : undefined;
  const api = useExploreRegion({ path, model, stat, compare, map, region, delayMs, notInverted });
  const lineOf = useMemo(() => mapLineOf(map), [map]);
  const d = api.data;
  const nSelected = api.indices?.length ?? 0;
  const hasRegion = api.indices !== null && nSelected > 0;
  const continuous = d === null || d.kind === "continuous";
  // the soundings not in the region: the file's count minus the region's (a count, not a statistic)
  const nOut = d !== null && d.outside !== null ? d.meta.n_outside : Math.max(0, map.meta.nTotal - nSelected);
  const statLabel = continuous ? stat : "class probability";

  const controls = (
    <div className="viz-region-post__controls">
      {continuous && (
        <div className="field field--row">
          <label htmlFor={`${ids}-stat`}>Statistic</label>
          <select id={`${ids}-stat`} value={stat} onChange={(e) => setStat(e.target.value as RegionStat)}>
            {REGION_STATS.map((s) => {
              const missing = api.missing.has(s);
              return (
                <option key={s} value={s} disabled={missing} title={missing ? "Not in this posterior file." : undefined}>
                  {s}
                </option>
              );
            })}
          </select>
        </div>
      )}
      <div role="group" aria-label="Region posterior layers" className="viz-region-post__layers">
        <Toggle pressed={compare} onToggle={() => setCompare((c) => !c)}>
          <Swatch kind="outside" />
          {`Outside the region (${formatCount(nOut)})`}
        </Toggle>
        {continuous && (
          <>
            <Toggle pressed={layers.curves} onToggle={() => setLayers((l) => ({ ...l, curves: !l.curves }))} disabled={d !== null && d.kind === "continuous" && d.nCurves === 0}>
              <Swatch kind="curves" />
              {`${formatCount(d !== null && d.kind === "continuous" ? d.nCurves : Math.min(200, nSelected))} soundings`}
            </Toggle>
            <Toggle
              pressed={layers.band}
              onToggle={() => setLayers((l) => ({ ...l, band: !l.band }))}
              disabled={d !== null && d.meta.n_stats === 1}
              title={d !== null && d.meta.n_stats === 1 ? "One sounding: no spread." : undefined}
            >
              <Swatch kind="band" />
              Region p5–p95 across soundings
            </Toggle>
            <span className="viz-region-post__key">
              <Swatch kind="p50" />
              Region p50
            </span>
          </>
        )}
      </div>
    </div>
  );

  let body: ReactNode;
  if (!hasRegion) {
    body = (
      <div className="viz-region-post__empty" data-testid="region-post-empty">
        <p>{`Select soundings to summarise their posterior with depth: the spread of the ${statLabel} of M${model}, how certain the inversion is, and how it compares with the rest of the file.`}</p>
        {toolControl !== null ? (
          <p className="viz-region-post__draw">
            <button type="button" className="viz-tool" aria-keyshortcuts="L" onClick={() => toolControl.setTool("lasso", { focus: true })}>
              Draw with Lasso (L)
            </button>
            <button type="button" className="viz-tool" aria-keyshortcuts="B" onClick={() => toolControl.setTool("box", { focus: true })}>
              Draw a box (B)
            </button>
          </p>
        ) : (
          <p className="hint">Use the Lasso (L) or Box (B) tool of the map, or select by value range.</p>
        )}
      </div>
    );
  } else if (api.noneInverted) {
    body = (
      <p className="viz-notice" role="status" data-testid="region-post-none-inverted">
        {NO_REGION_SOUNDING_INVERTED}
      </p>
    );
  } else {
    body = (
      <>
        {api.error !== null && (
          <p className="viz-notice" role="alert">
            {api.error}
          </p>
        )}
        {api.loading && (
          <p className="viz-region-post__loading" role="status">
            <span className="viz-spinner" aria-hidden="true" />
            {`Summarising the posterior of ${formatCount(nSelected)} ${nSelected === 1 ? "sounding" : "soundings"}…`}
          </p>
        )}
        {d === null && api.loading && <div className="viz-region-post__placeholder" style={{ height }} aria-hidden="true" />}
        {d !== null && (
          <>
            <RegionPosteriorPlot data={d} layers={layers} stale={api.stale} mapLayer={mapLayer} height={height} lineOf={lineOf} />
            {d.kind === "categorical" && <ClassLegend classes={d.classes} label={`Classes of ${modelName(d)}`} />}
            <Captions d={d} asked={api.asked} stride={map.meta.stride} />
            <Table d={d} />
          </>
        )}
      </>
    );
  }

  return (
    <div className="viz-region-post">
      <h4 className="viz-region-post__title" aria-live="polite">
        {hasRegion && !api.noneInverted ? posteriorTitle(d) : "Posterior with depth"}
      </h4>
      {controls}
      {body}
    </div>
  );
}
