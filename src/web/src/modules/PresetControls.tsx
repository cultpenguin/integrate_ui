// Presets of a module form (docs/design/module-form.md §4): a select (first option `—`) with `Apply` and `Reset to
// library defaults` (a select alone would apply on arrow keys in some browsers) and the source of the chosen preset.
import { useId } from "react";
import type { Preset } from "./spec";
import { presetSource } from "./texts";

interface Props {
  presets: readonly Preset[];
  /** The chosen preset id (`""`: none). */
  value: string;
  onChoose: (id: string) => void;
  onApply: () => void;
  onReset: () => void;
}

export default function PresetControls({ presets, value, onChoose, onApply, onReset }: Props) {
  const ids = { select: useId(), hint: useId() };
  const preset = presets.find((p) => p.id === value) ?? null;
  if (presets.length === 0) return null;
  return (
    <div className="field">
      <label htmlFor={ids.select}>Preset</label>
      <div className="button-row">
        <select id={ids.select} value={value} aria-describedby={preset !== null ? ids.hint : undefined} onChange={(e) => onChoose(e.target.value)}>
          <option value="">—</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button type="button" className="button" onClick={onApply}>
          Apply
        </button>
        <button type="button" className="button" onClick={onReset}>
          Reset to library defaults
        </button>
      </div>
      {preset !== null && (
        <p id={ids.hint} className="hint">
          {presetSource(preset.from, preset.n)}
        </p>
      )}
    </div>
  );
}
