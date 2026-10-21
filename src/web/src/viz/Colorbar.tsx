// Colour scale of a view: the backend LUT as a ramp plus numeric ticks (log-aware) and the label.
// Position along the bar is the same `t` the colour lookup uses, so ticks and colours agree.
import { useEffect, useRef } from "react";
import type { ColourMeta } from "./arrays";
import { ClassLegend } from "./ClassLegend";
import { lutToRgba } from "./lut";
import { formatTick, logTicks, niceTicks, scalePosition } from "./ticks";
import "./viz.css";

export interface ColourbarProps {
  /** The colour part of the map or section meta (`label`, `clim`, `log`, `lut`). */
  meta: Pick<ColourMeta, "label" | "clim" | "log" | "lut"> & Partial<Pick<ColourMeta, "kind" | "classes">>;
}

export function colourbarTicks(clim: readonly [number, number], log: boolean): { value: number; position: number }[] {
  const [lo, hi] = clim;
  const values = hi > lo ? (log ? logTicks(lo, hi) : niceTicks(lo, hi, 5)) : [lo];
  return values.map((value) => ({ value, position: scalePosition(value, lo, hi, log) }));
}

export function Colorbar({ meta }: ColourbarProps) {
  // A categorical array has classes, not a scale: a legend with swatch, id and name.
  if (meta.kind === "categorical" && meta.classes !== null && meta.classes !== undefined) {
    return (
      <div className="viz-colourbar">
        <span className="viz-colourbar__label">{meta.label}</span>
        <ClassLegend classes={meta.classes} label={`Classes of ${meta.label}`} />
      </div>
    );
  }
  return <ContinuousBar meta={meta} />;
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
  return (
    <div className="viz-colourbar">
      <span className="viz-colourbar__label">{meta.label}</span>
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
