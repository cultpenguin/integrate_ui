// The control rail of the 3D tab (design §3): volume (opaque range, opacity outside, exaggeration), slices
// and camera. Every change is a view-state change only: nothing here calls the server.
import { useId } from "react";
import { sliceSliderSpec, thresholdSliderScale, type Voronoi3dCameraCommand, type Voronoi3dMeta, type Voronoi3dViewState } from "../viz";
import { AXIS_NAME, clampThreshold, groupDigits, slicePositionText, type Axis } from "./voronoi3dForm";

export interface RailProps {
  meta: Voronoi3dMeta;
  view: Voronoi3dViewState;
  label: string;
  describe: (v: number) => string;
  setView: (update: (v: Voronoi3dViewState) => Voronoi3dViewState) => void;
  onCamera: (preset: Voronoi3dCameraCommand["preset"]) => void;
}

const SLICE_LABEL: Record<Axis, string> = { x: "X slice (easting)", y: "Y slice (northing)", z: "Z slice (elevation)" };

const PRESETS: { preset: Voronoi3dCameraCommand["preset"]; label: string }[] = [
  { preset: "top", label: "Top" },
  { preset: "south", label: "From south" },
  { preset: "east", label: "From east" },
  { preset: "iso", label: "Isometric" },
];

export default function Voronoi3dRail({ meta, view, label, describe, setView, onCamera }: RailProps) {
  const ids = { volume: useId(), lo: useId(), hi: useId(), opacity: useId(), zscale: useId(), x: useId(), y: useId(), z: useId() };
  // The slider mapping is the viz layer's (log10-spaced when the library shows the values on a log scale).
  const scale = thresholdSliderScale(meta);
  const extent: [number, number] = [scale.fromSlider(0), scale.fromSlider(scale.steps)];
  const [lo, hi] = view.threshold;
  const volumeOff = !view.show_volume;
  const setThreshold = (which: 0 | 1, pos: number) =>
    setView((v) => {
      const value = scale.fromSlider(pos);
      // The handles cannot cross: each one stops at the other.
      const next: [number, number] = which === 0 ? [Math.min(value, v.threshold[1]), v.threshold[1]] : [v.threshold[0], Math.max(value, v.threshold[0])];
      return { ...v, threshold: clampThreshold(next, extent) };
    });

  return (
    <div className="view3d-rail" aria-label="3D view controls" role="group">
      <h4 className="inspection-subheading">Volume</h4>
      <label className="check">
        <input
          id={ids.volume}
          type="checkbox"
          checked={view.show_volume}
          onChange={(e) => {
            const on = e.target.checked;
            setView((v) => ({ ...v, show_volume: on }));
          }}
        />
        Show volume
      </label>
      <fieldset className="view3d-range" disabled={volumeOff}>
        <legend>{`Opaque range (${label})`}</legend>
        <div className="view3d-slider">
          <label htmlFor={ids.lo}>Lowest value drawn opaque</label>
          <input
            id={ids.lo}
            type="range"
            min={0}
            max={scale.steps}
            step={1}
            value={scale.toSlider(lo)}
            disabled={volumeOff}
            onChange={(e) => setThreshold(0, Number(e.target.value))}
            aria-valuetext={`${describe(lo)} (${label})`}
          />
          <output htmlFor={ids.lo}>{describe(lo)}</output>
        </div>
        <div className="view3d-slider">
          <label htmlFor={ids.hi}>Highest value drawn opaque</label>
          <input
            id={ids.hi}
            type="range"
            min={0}
            max={scale.steps}
            step={1}
            value={scale.toSlider(hi)}
            disabled={volumeOff}
            onChange={(e) => setThreshold(1, Number(e.target.value))}
            aria-valuetext={`${describe(hi)} (${label})`}
          />
          <output htmlFor={ids.hi}>{describe(hi)}</output>
        </div>
        <button
          type="button"
          className="button"
          disabled={volumeOff}
          onClick={() => setView((v) => ({ ...v, threshold: [extent[0], extent[1]] }))}
        >
          Full range
        </button>
      </fieldset>
      <div className="view3d-slider">
        <label htmlFor={ids.opacity}>Opacity outside the range</label>
        <input
          id={ids.opacity}
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={view.opacity_out}
          disabled={volumeOff}
          onChange={(e) => {
            const opacity = Math.round(Number(e.target.value) * 100) / 100;
            setView((v) => ({ ...v, opacity_out: opacity }));
          }}
          aria-valuetext={view.opacity_out === 0 ? "0, hidden" : `opacity ${view.opacity_out}`}
        />
        <output htmlFor={ids.opacity}>{view.opacity_out.toFixed(2)}</output>
      </div>
      <div className="view3d-slider">
        <label htmlFor={ids.zscale}>Vertical exaggeration</label>
        <input
          id={ids.zscale}
          type="range"
          min={1}
          max={50}
          step={1}
          value={view.z_scale}
          onChange={(e) => {
            const z = Number(e.target.value);
            setView((v) => ({ ...v, z_scale: z }));
          }}
          aria-valuetext={`${view.z_scale} times`}
        />
        <output htmlFor={ids.zscale}>{`${view.z_scale}×`}</output>
      </div>

      <h4 className="inspection-subheading">Slices</h4>
      {(["x", "y", "z"] as const).map((axis) => {
        const r = sliceSliderSpec(meta, axis);
        const s = view.slices[axis];
        const id = ids[axis];
        return (
          <div key={axis} className="view3d-slice">
            <label className="check">
              <input
                type="checkbox"
                checked={s.on}
                onChange={(e) => {
                  const on = e.target.checked;
                  setView((v) => ({ ...v, slices: { ...v.slices, [axis]: { ...v.slices[axis], on } } }));
                }}
              />
              {SLICE_LABEL[axis]}
            </label>
            <div className="view3d-slider">
              <label htmlFor={id}>{`${axis.toUpperCase()} slice position`}</label>
              <input
                id={id}
                type="range"
                min={r.min}
                max={r.max}
                step={r.step}
                value={s.pos}
                disabled={!s.on}
                onChange={(e) => {
                  const pos = Number(e.target.value);
                  setView((v) => ({ ...v, slices: { ...v.slices, [axis]: { ...v.slices[axis], pos } } }));
                }}
                aria-valuetext={`${AXIS_NAME[axis]} ${groupDigits(s.pos, axis === "z" ? 1 : 0).replace(/ /g, "")} metres`}
              />
              <output htmlFor={id}>{slicePositionText(axis, s.pos)}</output>
            </div>
          </div>
        );
      })}

      <h4 className="inspection-subheading">Camera</h4>
      <div className="button-row">
        {PRESETS.map((p) => (
          <button key={p.preset} type="button" className="button" onClick={() => onCamera(p.preset)}>
            {p.label}
          </button>
        ))}
        <button type="button" className="button" onClick={() => onCamera("reset")}>
          Reset camera
        </button>
      </div>
    </div>
  );
}
