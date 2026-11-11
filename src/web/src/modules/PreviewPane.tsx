// The preview pane of a module page (docs/design/module-form.md §6, prior-generic.md §3): Auto / Update, the library
// figure of the latest preview with its exact calls, a model selector by the models' names and the facts line.
import { useEffect, useId, useState } from "react";
import type { components } from "../api/generated/schema";
import type { JobStatus, JobSlot } from "../project/decision/useJobSlot";
import { FailureDetail } from "../project/decision/JobStatusView";
import { LoadingBadge } from "../ui/loading";
import { formatNumber } from "./check";
import { usePreviewFigure } from "./usePreview";
import { PREVIEW_STALE, PREVIEW_UPDATING } from "./texts";

type PriorModelFact = components["schemas"]["PriorModelFact"];

export const UPDATING_DELAY_MS = 300;

const modelLabel = (m: PriorModelFact): string => `/${m.key}${m.name === null ? "" : ` ${m.name}`}`;

/** `/M1 Resistivity: 91 values per model (z 0–90 m) · /M3 Number of layers: 1 value`. */
export function factsLine(models: readonly PriorModelFact[]): string {
  return models
    .map((m) => {
      const count = m.values === 1 ? "1 value" : `${formatNumber(m.values)} values per model`;
      const range = m.values > 1 && m.x_min !== null && m.x_max !== null ? ` (z ${formatNumber(m.x_min)}–${formatNumber(m.x_max)} m)` : "";
      const varies = m.width_varies ? " (width varies with the sample)" : "";
      return `${modelLabel(m)}: ${count}${range}${varies}`;
    })
    .join(" · ");
}

interface Props {
  slot: JobSlot;
  auto: boolean;
  onAuto: (auto: boolean) => void;
  onUpdate: () => void;
  /** The form has errors: no preview, the last figure is dimmed. */
  stale: boolean;
}

export default function PreviewPane({ slot, auto, onAuto, onUpdate, stale }: Props) {
  const ids = { auto: useId(), model: useId(), detail: useId(), detailLabel: `${useId()}-label` };
  const [lastDone, setLastDone] = useState<JobStatus | null>(null);
  const [modelName, setModelName] = useState<string | null>(null);
  useEffect(() => {
    if (slot.phase === "done" && slot.status !== null) setLastDone(slot.status);
  }, [slot.phase, slot.status]);
  const models = lastDone?.preview_result?.models ?? [];
  // The selector keeps the model by name: its index depends on the values (`save_sparse`).
  const chosen = models.find((m) => modelLabel(m) === modelName) ?? models.find((m) => m.index === 1) ?? models[0] ?? null;
  const figure = usePreviewFigure(lastDone?.id ?? null, chosen?.index ?? null);
  const updating = slot.phase === "starting" || slot.phase === "active" || figure.status === "loading";
  const failed = slot.phase === "failed" && !slot.cancelled;
  const detail = failed && typeof slot.status?.error_detail === "string" && slot.status.error_detail.trim() !== "" ? slot.status.error_detail : null;
  const n = lastDone?.preview_result?.n ?? lastDone?.module?.n ?? null;

  return (
    <details className="module-preview" open>
      <summary className="module-preview-title">Preview</summary>
      <div className="module-preview-body" aria-busy={updating}>
        <div className="button-row">
          <span className="check">
            <input id={ids.auto} type="checkbox" checked={auto} onChange={(e) => onAuto(e.target.checked)} />
            <label htmlFor={ids.auto}>Auto</label>
          </span>
          <button type="button" className="button" onClick={onUpdate}>
            Update
          </button>
        </div>
        {(slot.phase === "refused" || failed) && slot.message !== null && (
          <p role="alert" className="app-status app-status--unavailable">
            {slot.message}
          </p>
        )}
        {detail !== null && <FailureDetail detail={detail} labelId={ids.detailLabel} preId={ids.detail} />}
        {figure.status === "error" && figure.error !== null && (
          <p role="alert" className="app-status app-status--unavailable">
            {figure.error}
          </p>
        )}
        {models.length > 0 && (
          <div className="field field--row">
            <label htmlFor={ids.model}>Model</label>
            <select id={ids.model} value={chosen === null ? "" : modelLabel(chosen)} onChange={(e) => setModelName(e.target.value)}>
              {models.map((m) => (
                <option key={m.key} value={modelLabel(m)}>
                  {modelLabel(m)}
                </option>
              ))}
            </select>
          </div>
        )}
        {models.length > 0 && <p className="hint module-preview-facts">{factsLine(models)}</p>}
        <div className="figure-frame">
          {figure.url !== null && (
            <img
              className={`figure-image${stale ? " figure-image--stale" : ""}`}
              src={figure.url}
              alt={`Preview: the library figure of ${chosen === null ? "the prior" : modelLabel(chosen)}`}
            />
          )}
          <LoadingBadge active={updating} label={PREVIEW_UPDATING} ms={UPDATING_DELAY_MS} />
        </div>
        {stale && figure.url !== null && <p className="hint">{PREVIEW_STALE}</p>}
        {figure.url !== null && lastDone !== null && (
          <div className="module-caption">
            {lastDone.module?.call_line !== undefined && <code className="call-line">{lastDone.module.call_line}</code>}
            {figure.call !== null && <code className="call-line">{figure.call}</code>}
            <p className="hint">{`Preview: ${formatNumber(n ?? 1000)} realizations, not the run.`}</p>
          </div>
        )}
      </div>
    </details>
  );
}
