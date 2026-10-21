import { useId, useState, type FormEvent } from "react";
import type { components } from "../api/generated/schema";
import { safeText } from "./format";

type H5Inspection = components["schemas"]["H5Inspection"];

interface Props {
  inspection: H5Inspection | null;
  model: number | null;
  dataKey: string | null;
  sounding: number | null;
  onModel: (index: number) => void;
  onDataKey: (key: string) => void;
  onSounding: (index: number | null) => void;
}

// The library's data groups: the inspection lists datasets by path (`D1/d_obs`, `D1/d_std`, `D2/d_obs`, ...).
const DATA_DATASET = /^(D[0-9]{1,3})\/(.+)$/;

/** Data group keys in numeric order with their number of soundings (`shape[0]` of `d_obs`). */
function dataGroups(inspection: H5Inspection): { key: string; count: number | undefined }[] {
  const groups = new Map<string, number | undefined>();
  for (const dataset of inspection.datasets) {
    const match = DATA_DATASET.exec(dataset.name);
    if (match === null) continue;
    const key = match[1] as string;
    if (!groups.has(key) || match[2] === "d_obs") groups.set(key, dataset.shape[0]);
  }
  return [...groups]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => Number(a.key.slice(1)) - Number(b.key.slice(1)));
}
const WHOLE_NUMBER = /^[0-9]{1,8}$/;

function SoundingForm({
  count,
  applied,
  onSounding,
}: {
  count: number;
  applied: number | null;
  onSounding: (index: number | null) => void;
}) {
  const id = useId();
  const hintId = useId();
  const [draft, setDraft] = useState(applied === null ? "" : String(applied));
  const [error, setError] = useState<string | null>(null);

  function show(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    const value = WHOLE_NUMBER.test(text) ? Number(text) : -1;
    if (value < 0 || value >= count) {
      setError(`Enter a whole number from 0 to ${count - 1}`);
      return;
    }
    setError(null);
    onSounding(value);
  }

  function clear() {
    setDraft("");
    setError(null);
    onSounding(null);
  }

  return (
    <form className="sounding-form" onSubmit={show}>
      <div className="field field--row">
        <label htmlFor={id}>Sounding</label>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-describedby={hintId}
          aria-invalid={error !== null}
        />
        <span>{`of ${count}`}</span>
        <button type="submit" className="button">
          Show
        </button>
        {(applied !== null || draft !== "") && (
          <button type="button" className="button" onClick={clear}>
            Clear
          </button>
        )}
      </div>
      <span id={hintId} className="hint">
        {applied === null
          ? "Empty: the library's default figure. A number shows the soundings around it (a window of up to 51)."
          : `Shows the soundings around #${applied} (a window of up to 51)`}
      </span>
      {error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * The choices come from the inspection (file data, shown as text only). No choice to make (one model,
 * one data group, other file types) or no inspection yet: nothing is shown.
 */
export default function FigureOptions({ inspection, model, dataKey, sounding, onModel, onDataKey, onSounding }: Props) {
  const id = useId();
  if (inspection === null) return null;

  if (inspection.file_type === "PRIOR" && inspection.prior_models !== null && inspection.prior_models.length > 1) {
    const models = inspection.prior_models.slice(0, 99);
    return (
      <div className="field field--row">
        <label htmlFor={id}>Model</label>
        <select id={id} value={model ?? models[0]?.index ?? 1} onChange={(e) => onModel(Number(e.target.value))}>
          {models.map((m) => (
            <option key={m.index} value={m.index}>
              {`M${m.index} ${safeText(m.name, 60)}`}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (inspection.file_type === "DATA") {
    const groups = dataGroups(inspection);
    const keys = groups.map((g) => g.key);
    const key = dataKey ?? keys[0] ?? "D1";
    const count = groups.find((g) => g.key === key)?.count;
    const keySelect =
      keys.length > 1 ? (
        <div className="field field--row">
          <label htmlFor={id}>Data key</label>
          <select id={id} value={key} onChange={(e) => onDataKey(e.target.value)}>
            {keys.slice(0, 100).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </div>
      ) : null;
    const soundingForm =
      count !== undefined && Number.isInteger(count) && count >= 2 ? (
        <SoundingForm key={key} count={count} applied={sounding} onSounding={onSounding} />
      ) : null;
    if (keySelect === null && soundingForm === null) return null;
    return (
      <>
        {keySelect}
        {soundingForm}
      </>
    );
  }
  return null;
}
