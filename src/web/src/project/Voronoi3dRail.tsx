// The control rail of the 3D tab (design §3): volume (opaque range, opacity outside, transparency from uncertainty,
// exaggeration), slices and camera. Every change is a view-state change only: nothing here calls the server, except
// the `Uncertainty statistic` select (§3.1 row 2), which asks the panel for a rebuild of the shown model.
import { useEffect, useId, useRef } from "react";
import {
  defaultUncertaintyOpacity,
  defaultUncertaintyRange,
  DEFAULT_UNCERTAINTY_STRENGTH,
  sliceSliderSpec,
  thresholdSliderScale,
  uncertaintySliderScale,
  type Voronoi3dCameraCommand,
  type Voronoi3dMeta,
  type Voronoi3dUncertaintyOpacity,
  type Voronoi3dUncertaintyStat,
  type Voronoi3dViewState,
} from "../viz";
import {
  AXIS_NAME,
  UNCERTAINTY_CHECKBOX,
  UNCERTAINTY_STAT_LABEL,
  clampThreshold,
  flatUncertaintyReason,
  groupDigits,
  noUncertaintyReason,
  noUncertaintyValuesReason,
  sigmaValueText,
  slicePositionText,
  strengthValueText,
  uncertaintyHintText,
  uncertaintyNumber,
  uncertaintyRangeLegend,
  type Axis,
} from "./voronoi3dForm";
import { safeText } from "./format";

/** The longest library message shown under the no-uncertainty reason (longer ones are cut, with a count). */
const NOTE_MAX = 400;
/** The reason of a build whose uncertainty statistic the library refused (`uncertainty_note`, §3.1). */
export const NO_UNCERTAINTY_FOR_BUILD = "No uncertainty for this build.";

/** What the rail needs for transparency from uncertainty (design §3.1). */
export interface RailUncertainty {
  /** The built model `M{k}` (the reason texts name it). */
  model: number;
  /** The built model's statistics in the file (the select is offered only when both LogStd and Std are among them). */
  stats: readonly string[];
  /** A build runs (Build or row 2): the select does not take a new choice. */
  busy: boolean;
  /** The statistic of a row-2 rebuild while it runs, else null (the select then shows the built one). */
  pending: Voronoi3dUncertaintyStat | null;
  onStat: (stat: Voronoi3dUncertaintyStat) => void;
  /** `n_unc_missing`: built cells with a value and no uncertainty. */
  nMissing: number;
  /** `Voronoi3dResult.uncertainty_note`: the library refused the uncertainty statistic (shown in the no-block state). */
  note: string | null;
  /**
   * The job id of the shown build when it was started from the `Uncertainty statistic` select, else null. When such a
   * build comes back without a block the select disappears; the focus then goes to the reason (§3.1), once per build.
   */
  focusKey: string | null;
}

export interface RailProps {
  meta: Voronoi3dMeta;
  view: Voronoi3dViewState;
  label: string;
  describe: (v: number) => string;
  setView: (update: (v: Voronoi3dViewState) => Voronoi3dViewState) => void;
  onCamera: (preset: Voronoi3dCameraCommand["preset"]) => void;
  uncertainty: RailUncertainty;
}

const SLICE_LABEL: Record<Axis, string> = { x: "X slice (easting)", y: "Y slice (northing)", z: "Z slice (elevation)" };

const PRESETS: { preset: Voronoi3dCameraCommand["preset"]; label: string }[] = [
  { preset: "top", label: "Top" },
  { preset: "south", label: "From south" },
  { preset: "east", label: "From east" },
  { preset: "iso", label: "Isometric" },
];

export default function Voronoi3dRail({ meta, view, label, describe, setView, onCamera, uncertainty }: RailProps) {
  const ids = { volume: useId(), lo: useId(), hi: useId(), opacity: useId(), zscale: useId(), x: useId(), y: useId(), z: useId() };
  // The slider mapping is the viz layer's (log10-spaced when the library shows the values on a log scale).
  const scale = thresholdSliderScale(meta);
  const extent: [number, number] = [scale.fromSlider(0), scale.fromSlider(scale.steps)];
  const [lo, hi] = view.threshold;
  const volumeOff = !view.show_volume;
  // A class probability reads `probability 0.35` (design §3); every other statistic its value and the label.
  const valueText = (v: number): string => (meta.class_id !== undefined ? `probability ${describe(v)}` : `${describe(v)} (${label})`);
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
            aria-valuetext={valueText(lo)}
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
            aria-valuetext={valueText(hi)}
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
      <UncertaintyControls meta={meta} view={view} label={label} setView={setView} u={uncertainty} />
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

// ---- transparency from uncertainty (design §3.1) -------------------------------------------------

interface UncertaintyControlsProps {
  meta: Voronoi3dMeta;
  view: Voronoi3dViewState;
  label: string;
  setView: (update: (v: Voronoi3dViewState) => Voronoi3dViewState) => void;
  u: RailUncertainty;
}

const STRENGTH_STEP = 0.05;

function UncertaintyControls({ meta, view, label, setView, u }: UncertaintyControlsProps) {
  const ids = { reason: useId(), note: useId(), stat: useId(), lo: useId(), hi: useId(), strength: useId() };
  const stat = meta.uncertainty_stat ?? null;
  const extent = meta.uncertainty_range ?? null;
  const noBlock = stat === null || extent === null || extent.length !== 2;

  // A rebuild from the select that came back without a block removed the select: the focus would fall to the body,
  // so it goes to the reason instead (§3.1). Only for that build, and only when the focus was still on the select when
  // the result arrived. That is read while rendering the result, before the commit removes the select (browsers differ
  // in whether removing a focused element fires blur, so focus events cannot tell).
  const reasonRef = useRef<HTMLParagraphElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const arrival = useRef<{ key: string; onSelect: boolean } | null>(null);
  if (noBlock && u.focusKey !== null && arrival.current?.key !== u.focusKey) {
    const el = selectRef.current;
    arrival.current = { key: u.focusKey, onSelect: el !== null && el.isConnected && document.activeElement === el };
  }
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!noBlock || u.focusKey === null || handled.current === u.focusKey) return;
    handled.current = u.focusKey;
    const wasOnSelect = arrival.current?.key === u.focusKey && arrival.current.onSelect;
    const active = document.activeElement;
    if (wasOnSelect && (active === null || active === document.body)) reasonRef.current?.focus();
  }, [noBlock, u.focusKey]);

  // No usable block: the checkbox is disabled and unticked, the rows are hidden, the reason says why.
  if (noBlock) {
    const note = u.note === null || u.note === "" ? null : `The library could not read the uncertainty: ${safeText(u.note, NOTE_MAX)}`;
    // With the library's note the file has the statistic but it could not be read: the "run integrate_posterior_stats"
    // reasons would mislead (§3.1).
    const reason =
      note !== null ? NO_UNCERTAINTY_FOR_BUILD : stat === null ? noUncertaintyReason(meta.is_discrete, u.model) : noUncertaintyValuesReason(stat);
    return (
      <div className="view3d-uncertainty">
        <label className="check">
          <input type="checkbox" checked={false} disabled aria-describedby={note === null ? ids.reason : `${ids.reason} ${ids.note}`} readOnly />
          {UNCERTAINTY_CHECKBOX}
        </label>
        <p id={ids.reason} ref={reasonRef} tabIndex={-1} className="hint view3d-uncertainty-reason">
          {reason}
        </p>
        {note !== null && (
          <p id={ids.note} className="hint view3d-uncertainty-reason">
            {note}
          </p>
        )}
      </div>
    );
  }

  const lowest = extent[0] as number;
  const highest = extent[1] as number;
  // The field belongs to this build (§7: another statistic is treated as off); a view without it starts from the defaults.
  const fallback: Voronoi3dUncertaintyOpacity = defaultUncertaintyOpacity(meta) ?? {
    on: false,
    stat,
    range: defaultUncertaintyRange(meta),
    strength: DEFAULT_UNCERTAINTY_STRENGTH,
  };
  const current = (v: Voronoi3dViewState): Voronoi3dUncertaintyOpacity =>
    v.uncertainty_opacity !== undefined && v.uncertainty_opacity.stat === stat ? v.uncertainty_opacity : fallback;
  const uo = current(view);
  const update = (patch: (o: Voronoi3dUncertaintyOpacity) => Partial<Voronoi3dUncertaintyOpacity>) =>
    setView((v) => {
      const o = current(v);
      return { ...v, uncertainty_opacity: { ...o, ...patch(o) } };
    });

  const volumeOff = !view.show_volume;
  const rowsOff = volumeOff || !uo.on;
  const continuous = stat !== "Entropy";
  const flat = continuous && lowest === highest;
  const offerSelect = continuous && u.stats.includes("LogStd") && u.stats.includes("Std");
  const scale = uncertaintySliderScale(meta);
  const range: [number, number] = uo.range ?? defaultUncertaintyRange(meta) ?? [lowest, highest];
  const setSigma = (which: 0 | 1, pos: number) =>
    update((o) => {
      const value = scale.fromSlider(pos);
      const r = o.range ?? range;
      // The handles cannot cross: each one stops at the other.
      const next: [number, number] = which === 0 ? [Math.min(value, r[1]), r[1]] : [r[0], Math.max(value, r[0])];
      return { range: next };
    });
  const rangeOff = rowsOff || flat;
  const flatDescribedBy = flat ? ids.reason : undefined;

  return (
    <div className="view3d-uncertainty">
      <label className="check">
        <input
          type="checkbox"
          checked={uo.on}
          disabled={volumeOff}
          // The flat-range reason is tied to the disabled range controls too, but Tab skips those: the checkbox (focusable
          // whenever the volume is shown) carries it as well (§3.1).
          aria-describedby={flatDescribedBy}
          onChange={(e) => {
            const on = e.target.checked;
            update(() => ({ on }));
          }}
        />
        {UNCERTAINTY_CHECKBOX}
      </label>
      {flat && (
        <p id={ids.reason} tabIndex={-1} className="hint view3d-uncertainty-reason">
          {flatUncertaintyReason(stat, lowest)}
        </p>
      )}
      <div className="view3d-uncertainty-rows">
        {offerSelect && (
          <div className="field">
            <label htmlFor={ids.stat}>Uncertainty statistic</label>
            <select
              id={ids.stat}
              value={u.pending ?? stat}
              disabled={rowsOff}
              // While a build runs the select keeps the focus but takes no new choice (§3.1: focus stays on it).
              aria-disabled={!rowsOff && u.busy ? true : undefined}
              ref={selectRef}
              onChange={(e) => {
                if (u.busy) return;
                const next = e.target.value;
                if (next === "LogStd" || next === "Std") u.onStat(next);
              }}
            >
              <option value="LogStd">{UNCERTAINTY_STAT_LABEL.LogStd}</option>
              <option value="Std">{UNCERTAINTY_STAT_LABEL.Std}</option>
            </select>
          </div>
        )}
        {continuous && !offerSelect && <p className="hint view3d-uncertainty-from">{`From ${stat}`}</p>}
        {continuous && (
          <fieldset className="view3d-range" disabled={rangeOff}>
            <legend>{uncertaintyRangeLegend(stat, label)}</legend>
            <div className="view3d-slider">
              <label htmlFor={ids.lo}>Solid below</label>
              <input
                id={ids.lo}
                type="range"
                min={0}
                max={scale.steps}
                step={1}
                value={scale.toSlider(range[0])}
                disabled={rangeOff}
                aria-describedby={flatDescribedBy}
                onChange={(e) => setSigma(0, Number(e.target.value))}
                aria-valuetext={sigmaValueText(stat, range[0])}
              />
              <output htmlFor={ids.lo}>{uncertaintyNumber(stat, range[0])}</output>
            </div>
            <div className="view3d-slider">
              <label htmlFor={ids.hi}>Faded above</label>
              <input
                id={ids.hi}
                type="range"
                min={0}
                max={scale.steps}
                step={1}
                value={scale.toSlider(range[1])}
                disabled={rangeOff}
                aria-describedby={flatDescribedBy}
                onChange={(e) => setSigma(1, Number(e.target.value))}
                aria-valuetext={sigmaValueText(stat, range[1])}
              />
              <output htmlFor={ids.hi}>{uncertaintyNumber(stat, range[1])}</output>
            </div>
            <button
              type="button"
              className="button"
              disabled={rangeOff}
              aria-describedby={flatDescribedBy}
              onClick={() => update(() => ({ range: defaultUncertaintyRange(meta) }))}
            >
              Default range
            </button>
          </fieldset>
        )}
        <div className="view3d-slider">
          <label htmlFor={ids.strength}>Strength</label>
          <input
            id={ids.strength}
            type="range"
            min={0}
            max={1}
            step={STRENGTH_STEP}
            value={uo.strength}
            disabled={rowsOff}
            onChange={(e) => {
              const s = Math.min(1, Math.max(0, Math.round(Number(e.target.value) / STRENGTH_STEP) * STRENGTH_STEP));
              update(() => ({ strength: Math.round(s * 100) / 100 }));
            }}
            aria-valuetext={strengthValueText(uo.strength)}
          />
          <output htmlFor={ids.strength}>{uo.strength.toFixed(2)}</output>
        </div>
        <p className="hint view3d-uncertainty-hint">{uncertaintyHintText(uo, uo.on ? u.nMissing : 0)}</p>
      </div>
    </div>
  );
}
