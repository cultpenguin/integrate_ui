// The preview pane of a module page (docs/design/module-form.md §6, prior-generic.md §3): Auto / Update, the library
// figure of the latest preview with its exact calls, a model selector by the models' names and the facts line.
import { useEffect, useId, useState, type ReactNode } from "react";
import type { components } from "../api/generated/schema";
import type { JobStatus, JobSlot } from "../project/decision/useJobSlot";
import { FailureDetail } from "../project/decision/JobStatusView";
import { LoadingBadge } from "../ui/loading";
import PythonFold, { libraryFunctions } from "../ui/PythonFold";
import { formatNumber } from "./check";
import { usePreviewFigure } from "./usePreview";
import { PREVIEW_STALE, PREVIEW_UPDATING } from "./texts";

type PriorModelFact = components["schemas"]["PriorModelFact"];

export const UPDATING_DELAY_MS = 300;

/** Below this width the page is one column and the preview a collapsible (module-form §1; app.css uses the same query). */
export const NARROW_QUERY = "(max-width: 900px)";

/** Whether the page is one column (`NARROW_QUERY`). */
export function useNarrow(): boolean {
  const media = (): MediaQueryList | null => (typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(NARROW_QUERY) : null);
  const [narrow, setNarrow] = useState(() => media()?.matches ?? false);
  useEffect(() => {
    const query = media();
    if (query === null) return;
    const on = (): void => setNarrow(query.matches);
    on();
    query.addEventListener?.("change", on);
    return () => query.removeEventListener?.("change", on);
  }, []);
  return narrow;
}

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
  const ids = { auto: useId(), model: useId(), detail: useId(), detailLabel: `${useId()}-label`, title: useId() };
  const narrow = useNarrow();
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

  const body = (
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
          <PreviewCalls calls={[lastDone.module?.call_line, figure.call]} />
          <p className="hint">{`Preview: ${formatNumber(n ?? 1000)} realizations, not the run.`}</p>
        </div>
      )}
    </div>
  );
  return <PreviewFrame narrow={narrow} titleId={ids.title}>{body}</PreviewFrame>;
}

/**
 * The exact calls of a preview, folded (ADR-0016, module-form §6): `Library calls: {generator}, {figure}` and the texts
 * behind `Show Python`; no Copy as Python (the run bar has it).
 */
export function PreviewCalls({ calls }: { calls: readonly (string | null | undefined)[] }) {
  const texts = calls.filter((c): c is string => typeof c === "string" && c !== "");
  if (texts.length === 0) return null;
  return <PythonFold code={texts.join("\n")} name={libraryFunctions(texts)} subject="the preview" />;
}

/** One column (below 900 px): a `<details>` "Preview", open by default; else a section with a heading (no Tab stop). */
function PreviewFrame({ narrow, titleId, children }: { narrow: boolean; titleId: string; children: ReactNode }) {
  if (narrow)
    return (
      <details className="module-preview" open>
        <summary className="module-preview-title">Preview</summary>
        {children}
      </details>
    );
  return (
    <section className="module-preview" aria-labelledby={titleId}>
      <h3 id={titleId} className="module-preview-title">
        Preview
      </h3>
      {children}
    </section>
  );
}
