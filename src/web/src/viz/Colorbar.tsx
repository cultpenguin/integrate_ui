// Colour scale of a view: the backend LUT as a ramp plus numeric ticks (log-aware) and the label.
// Position along the bar is the same `t` the colour lookup uses, so ticks and colours agree.
import { useEffect, useRef } from "react";
import type { ColourMeta } from "./arrays";
import { ClassLegend } from "./ClassLegend";
import { lutToRgba } from "./lut";
import { NotInvertedLegend, type NotInvertedSwatch } from "./NotInvertedNote";
import { formatTick, logTicks, niceTicks, scalePosition } from "./ticks";
import "./viz.css";

export interface ColourbarProps {
  /** The colour part of the map or section meta (`label`, `clim`, `log`, `lut`). */
  meta: Pick<ColourMeta, "label" | "clim" | "log" | "lut"> &
    Partial<Pick<ColourMeta, "kind" | "classes" | "colourSource" | "colourDefinedInPrior" | "climDefined" | "cmapDefined" | "colourRule">>;
  /**
   * The legend entry `Not inverted in this run ({k})` under the scale (docs/design/inversion-rejection.md §8): the map
   * passes `{ count: notInverted.count, swatch: "ring" }`. Absent, null or a count of 0: no entry.
   */
  notInverted?: { readonly count: number; readonly swatch: NotInvertedSwatch } | null;
}

/**
 * Where the limits and colours of a model statistic come from: the PRIOR's `/M<k>` attributes (`clim`, `cmap`) or the
 * library default. Said only for the scales that follow the PRIOR (Median, Mean, ...: `colour_source` names
 * `h5_get_clim_cmap(PRIOR, '/M<k>')`, or the library default when there is no PRIOR); other scales (EV, T, Entropy, P, Std,
 * class legends) have their own fixed rules and get nothing, and so does a server that did not send the flags.
 * The model number comes from the `colour_source` text only; without it nothing is guessed.
 */
export function colourSourceText(meta: ColourbarProps["meta"]): string | null {
  const { colourDefinedInPrior: any, climDefined: lim, cmapDefined: map, colourSource: source, colourRule: rule } = meta;
  if (rule === "data_percentiles") {
    const scale = meta.log ? "log scale" : "linear scale";
    return `Limits: 1st to 99th percentile of the values shown (${formatTick(meta.clim[0])} to ${formatTick(meta.clim[1])}, ${scale}); colours viridis as plot_data_xy`;
  }
  if (rule === "prior_values" || rule === "data_range") {
    const k = /M(\d+)/.exec(source ?? "")?.[1];
    const scale = meta.log ? "log scale" : "linear scale";
    const range = `${formatTick(meta.clim[0])} to ${formatTick(meta.clim[1])}, ${scale}`;
    return rule === "prior_values"
      ? `Limits from the range of the PRIOR's${k === undefined ? "" : ` M${k}`} values (it defines none): ${range}`
      : `Limits from the values shown (no PRIOR scale available): ${range}`;
  }
  if (any === undefined || source === undefined) return null;
  const priorScale = /h5_get_clim_cmap\(PRIOR/.test(source);
  if (!priorScale && !source.startsWith("get_colormap_and_limits('default')")) return null;
  const k = /'\/M(\d+)'/.exec(source)?.[1];
  const model = k === undefined ? "PRIOR" : `PRIOR M${k}`;
  const range = `${formatTick(meta.clim[0])} to ${formatTick(meta.clim[1])}`;
  if (lim === true && map === true) return `Limits and colours from ${model}: ${range}`;
  if (lim === true) return `Limits from ${model} (${range}); colours: library default`;
  if (map === true) return `Colours from ${model}; limits: library default (${range})`;
  return `Library default (the PRIOR defines no colour limits or colours${k === undefined ? "" : ` for M${k}`}): ${range}`;
}

export function colourbarTicks(clim: readonly [number, number], log: boolean): { value: number; position: number }[] {
  const [lo, hi] = clim;
  const values = hi > lo ? (log ? logTicks(lo, hi) : niceTicks(lo, hi, 5)) : [lo];
  return values.map((value) => ({ value, position: scalePosition(value, lo, hi, log) }));
}

export function Colorbar({ meta, notInverted = null }: ColourbarProps) {
  const skipped = notInverted !== null && notInverted.count > 0 ? <NotInvertedLegend count={notInverted.count} swatch={notInverted.swatch} /> : null;
  // A categorical array has classes, not a scale: a legend with swatch, id and name.
  if (meta.kind === "categorical" && meta.classes !== null && meta.classes !== undefined) {
    return (
      <>
        <div className="viz-colourbar">
          <span className="viz-colourbar__label">{meta.label}</span>
          <ClassLegend classes={meta.classes} label={`Classes of ${meta.label}`} />
        </div>
        {skipped}
      </>
    );
  }
  return (
    <>
      <ContinuousBar meta={meta} />
      {skipped}
    </>
  );
}

function ContinuousBar({ meta }: ColourbarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [lo, hi] = meta.clim;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas === null || canvas === undefined || ctx === null || ctx === undefined) return;
    const rgba = lutToRgba(meta.lut);
    canvas.width = 256;
    canvas.height = 1;
    const image = ctx.createImageData(256, 1);
    image.data.set(rgba);
    ctx.putImageData(image, 0, 0);
  }, [meta.lut]);

  const ticks = colourbarTicks(meta.clim, meta.log);
  const source = colourSourceText(meta);
  return (
    <div className="viz-colourbar">
      <span className="viz-colourbar__label">{meta.label}</span>
      {source !== null && <span className="viz-colourbar__source">{source}</span>}
      <div className="viz-colourbar__ramp">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`Colour scale for ${meta.label}: ${formatTick(lo)} to ${formatTick(hi)}${meta.log ? ", logarithmic" : ", linear"}`}
        />
      </div>
      <ol className="viz-colourbar__ticks" aria-label="Colour scale values">
        {ticks.map((t) => (
          <li key={t.value} className="viz-colourbar__tick" style={{ left: `${t.position * 100}%` }}>
            {formatTick(t.value)}
          </li>
        ))}
      </ol>
    </div>
  );
}
