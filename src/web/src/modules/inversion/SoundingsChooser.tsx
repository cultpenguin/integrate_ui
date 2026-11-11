// Which soundings a run inverts (`x-widget: "soundings"`, docs/design/inversion-rejection.md §4, §10; ADR-0006
// amendment 2026-11-11): radios All / Region on the map / Line / Index range inside the `Soundings` group. The value
// comes from the shared selection (the region and the line of the DATA file's map), never typed as free text; only the
// index range is a form value. The page turns the choice into file sounding indices (`ip_range`).
import { useId } from "react";
import { ordinal } from "../../project/regionPanel";
import type { WidgetProps } from "../widgets";
import type { SoundingsMode } from "./context";
import { DRAW_REGION, LINE_LOADING, REGION_NEEDS_POINTER, allSoundings, regionOption, subsetHint } from "./texts";

export default function SoundingsChooser({ id, describedBy, context, touch }: WidgetProps) {
  const base = useId();
  const facts = context.inversion;
  if (facts === undefined) return null;
  const { soundings: choice, setSoundings, facts: f } = facts;
  const name = `${base}-mode`;
  const ids = { region: `${base}-region`, regionHint: `${base}-region-hint`, line: `${base}-line`, lineSelect: `${base}-line-select`, range: `${base}-range`, first: `${base}-first`, last: `${base}-last` };
  const choose = (mode: SoundingsMode) => setSoundings({ ...choice, mode });
  const blur = () => touch("ip_range");
  const hasRegion = f.regionCount !== null && f.regionCount > 0;
  const regionHint = hasRegion ? (f.stride > 1 ? `The map shows every ${ordinal(f.stride)} sounding; the region holds the drawn ones.` : null) : REGION_NEEDS_POINTER;
  const radio = (mode: SoundingsMode, radioId: string, label: string, opts: { disabled?: boolean; hint?: string } = {}) => (
    <span className="check">
      <input
        id={radioId}
        type="radio"
        name={name}
        value={mode}
        checked={choice.mode === mode}
        disabled={opts.disabled}
        aria-describedby={[opts.hint ?? null, describedBy ?? null].filter((x) => x !== null).join(" ") || undefined}
        onChange={() => choose(mode)}
        onBlur={blur}
      />
      <label htmlFor={radioId}>{label}</label>
    </span>
  );
  const lineValue = f.line !== null && f.lines.some((l) => l.id === f.line) ? String(f.line) : "";

  return (
    <div className="soundings-choice">
      {radio("all", id, allSoundings(f.ndp))}
      <div className="soundings-option">
        {radio("region", ids.region, regionOption(hasRegion ? f.regionCount : null), { disabled: !hasRegion && choice.mode !== "region", hint: regionHint === null ? undefined : ids.regionHint })}
        {regionHint !== null && (
          <p id={ids.regionHint} className="hint field-hint">
            {hasRegion ? regionHint : DRAW_REGION}
          </p>
        )}
      </div>
      {f.lines.length > 0 && (
        <div className="soundings-option soundings-option--row">
          {radio("line", ids.line, "Line")}
          <select
            id={ids.lineSelect}
            aria-label="Line of the soundings to invert"
            value={lineValue}
            onChange={(e) => {
              const v = e.target.value === "" ? null : Number(e.target.value);
              facts.chooseLine(v);
              setSoundings({ ...choice, mode: "line" });
            }}
            onBlur={blur}
          >
            {lineValue === "" && <option value="">—</option>}
            {f.lines.map((l) => (
              <option key={l.id} value={String(l.id)}>{`${l.id} (${l.count} soundings)`}</option>
            ))}
          </select>
          {choice.mode === "line" && f.lineLoading && <span className="hint">{LINE_LOADING}</span>}
        </div>
      )}
      <div className="soundings-option soundings-option--row">
        {radio("range", ids.range, "Index range")}
        <label htmlFor={ids.first} className="field-mono">
          first
        </label>
        <input
          id={ids.first}
          type="number"
          className="field-number"
          min={0}
          step={1}
          value={choice.first}
          aria-invalid={(choice.mode === "range" && facts.rangeInvalid.first) || undefined}
          aria-describedby={describedBy}
          onChange={(e) => setSoundings({ ...choice, mode: "range", first: e.target.value })}
          onBlur={blur}
        />
        <label htmlFor={ids.last} className="field-mono">
          last
        </label>
        <input
          id={ids.last}
          type="number"
          className="field-number"
          min={0}
          step={1}
          value={choice.last}
          aria-invalid={(choice.mode === "range" && facts.rangeInvalid.last) || undefined}
          aria-describedby={describedBy}
          onChange={(e) => setSoundings({ ...choice, mode: "range", last: e.target.value })}
          onBlur={blur}
        />
      </div>
      {choice.mode !== "all" && f.chosen !== null && f.ndp !== null && <p className="hint field-hint">{subsetHint(f.chosen, f.ndp)}</p>}
    </div>
  );
}
