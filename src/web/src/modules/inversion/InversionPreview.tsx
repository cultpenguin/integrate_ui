// The preview pane of the inversion page (docs/design/inversion-rejection.md §4, §5, §10): the DATA file's map (the
// data browser's map, drawn by the page), Auto / Update, a table of the preview soundings (Tier 2: numbers read from the
// preview POST, no new science; each row sets the shared focus) and the two library figures of the focused preview
// sounding (Tier 1, two tabs): `Data fit` = plot_data_prior_post and `Posterior model` = plot_post_stats.
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import type { JobSlot, JobStatus } from "../../project/decision/useJobSlot";
import { FailureDetail } from "../../project/decision/JobStatusView";
import { LoadingBadge } from "../../ui/loading";
import { formatNumber } from "../check";
import { UPDATING_DELAY_MS, useNarrow } from "../PreviewPane";
import { PREVIEW_STALE, PREVIEW_UPDATING } from "../texts";
import { usePreviewFigureQuery } from "../usePreview";
import type { InversionInputs } from "./context";
import { CD_NOTE, COLUMN_HINTS, fallbackText, previewCaption } from "./texts";

type Tab = "data_fit" | "post_stats";

/** A number of the table: 4 significant digits, `-` when missing. */
export function cell(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  return formatNumber(Number(v.toPrecision(4)));
}

interface Props {
  slot: JobSlot;
  /** The last done preview (it stays while a new one runs). */
  lastDone: JobStatus | null;
  auto: boolean;
  onAuto: (auto: boolean) => void;
  onUpdate: () => void;
  /** The form has errors: no preview, the last figure is dimmed. */
  stale: boolean;
  /** `Auto preview turned off: ...` (role=status). */
  autoStatus: string;
  inputs: InversionInputs | null;
  /** Soundings of the chosen subset (all of the DATA file when no subset). */
  nChosen: number | null;
  focus: number | null;
  onShow: (index: number, line: number | null) => void;
  /** The map of the DATA file (drawn by the page). */
  map: ReactNode;
  /** Run and preview are off (a PRIOR without usable forward data): only the map. */
  off: boolean;
}

export default function InversionPreview({ slot, lastDone, auto, onAuto, onUpdate, stale, autoStatus, inputs, nChosen, focus, onShow, map, off }: Props) {
  const ids = { auto: useId(), title: useId(), tabs: useId(), dataId: useId(), model: useId(), detail: useId(), detailLabel: `${useId()}-label`, caption: useId() };
  const narrow = useNarrow();
  const [tab, setTab] = useState<Tab>("data_fit");
  const [dataId, setDataId] = useState<number | null>(null);
  const [model, setModel] = useState<number | null>(null);
  const result = lastDone?.preview_result ?? null;
  const rows = result?.soundings ?? [];
  const idUse = result?.id_use ?? [];
  const models = result?.post_models ?? [];
  const shown = rows.find((r) => r.index === focus) ?? rows[0] ?? null;
  const chosenData = dataId !== null && idUse.includes(dataId) ? dataId : (idUse[0] ?? null);
  const chosenModel = model !== null && models.includes(model) ? model : (models[0] ?? null);
  const query =
    shown === null
      ? null
      : tab === "data_fit"
        ? { figure: "data_fit" as const, sounding: shown.index, ...(chosenData === null ? {} : { data_id: chosenData }) }
        : { figure: "post_stats" as const, sounding: shown.index, ...(chosenModel === null ? {} : { model: chosenModel }) };
  const figure = usePreviewFigureQuery(off ? null : (lastDone?.id ?? null), query);
  const updating = slot.phase === "starting" || slot.phase === "active" || figure.status === "loading";
  const failed = slot.phase === "failed" && !slot.cancelled;
  const detail = failed && typeof slot.status?.error_detail === "string" && slot.status.error_detail.trim() !== "" ? slot.status.error_detail : null;
  const nr = typeof lastDone?.module?.params.nr === "number" ? lastDone.module.params.nr : null;
  const cdUsed = inputs !== null && inputs.data_types.some((t) => idUse.includes(t.id) && (t.noise === "Cd_per_sounding" || t.noise === "Cd_shared"));
  const fallback = result?.fallback_soundings ?? 0;
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next: Tab = e.key === "Home" ? "data_fit" : e.key === "End" ? "post_stats" : tab === "data_fit" ? "post_stats" : "data_fit";
    setTab(next);
    document.getElementById(`${ids.tabs}-${next}`)?.focus();
  };

  const body = (
    <div className="module-preview-body" aria-busy={updating}>
      {map}
      {!off && (
        <>
          <div className="button-row">
            <span className="check">
              <input id={ids.auto} type="checkbox" checked={auto} onChange={(e) => onAuto(e.target.checked)} />
              <label htmlFor={ids.auto}>Auto</label>
            </span>
            <button type="button" className="button" onClick={onUpdate}>
              Update
            </button>
          </div>
          <p role="status" className="hint">
            {autoStatus}
          </p>
          {(slot.phase === "refused" || failed) && slot.message !== null && (
            <p role="alert" className="app-status app-status--unavailable">
              {slot.message}
            </p>
          )}
          {detail !== null && <FailureDetail detail={detail} labelId={ids.detailLabel} preId={ids.detail} />}
          {rows.length > 0 && (
            <div className={`table-scroll${stale ? " figure-image--stale" : ""}`}>
              <table className="data-table inversion-preview-table" aria-describedby={ids.caption}>
                <caption>Preview soundings</caption>
                <thead>
                  <tr>
                    <th scope="col">sounding</th>
                    <th scope="col">LINE</th>
                    <th scope="col" title={COLUMN_HINTS.T}>
                      T
                    </th>
                    <th scope="col" title={COLUMN_HINTS.EV}>
                      EV
                    </th>
                    <th scope="col" title={COLUMN_HINTS.CHI2}>
                      CHI2
                    </th>
                    <th scope="col" title={COLUMN_HINTS.N_UNIQUE}>
                      {nr === null ? "N_UNIQUE" : `N_UNIQUE of ${formatNumber(nr)}`}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.index} className={shown?.index === r.index ? "inversion-preview-row--shown" : undefined}>
                      <th scope="row">
                        <button
                          type="button"
                          className="link-button"
                          aria-label={`Show sounding ${r.index}`}
                          aria-pressed={shown?.index === r.index}
                          onClick={() => onShow(r.index, r.line)}
                        >
                          {r.index}
                        </button>
                      </th>
                      <td>{r.line === null ? "-" : formatNumber(r.line)}</td>
                      <td>{cell(r.T)}</td>
                      <td>{cell(r.EV)}</td>
                      <td>{cell(r.CHI2)}</td>
                      <td>{r.N_UNIQUE === null ? "-" : formatNumber(r.N_UNIQUE)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p id={ids.caption} className="hint">
                {`T: ${COLUMN_HINTS.T}. CHI2: ${COLUMN_HINTS.CHI2}.`}
              </p>
            </div>
          )}
          {shown !== null && (
            <>
              <div className="tablist" role="tablist" aria-label="Figures of the preview sounding">
                {(["data_fit", "post_stats"] as const).map((t) => (
                  <button
                    key={t}
                    id={`${ids.tabs}-${t}`}
                    type="button"
                    role="tab"
                    className="tab"
                    aria-selected={tab === t}
                    aria-controls={`${ids.tabs}-panel`}
                    tabIndex={tab === t ? 0 : -1}
                    onClick={() => setTab(t)}
                    onKeyDown={onTabKey}
                  >
                    {t === "data_fit" ? "Data fit" : "Posterior model"}
                  </button>
                ))}
              </div>
              <div id={`${ids.tabs}-panel`} role="tabpanel" className="tabpanel" aria-labelledby={`${ids.tabs}-${tab}`}>
                {tab === "data_fit" && idUse.length > 1 && (
                  <div className="field field--row">
                    <label htmlFor={ids.dataId}>Data type</label>
                    <select id={ids.dataId} value={chosenData ?? ""} onChange={(e) => setDataId(Number(e.target.value))}>
                      {idUse.map((d) => (
                        <option key={d} value={d}>{`/D${d}`}</option>
                      ))}
                    </select>
                  </div>
                )}
                {tab === "post_stats" && models.length > 0 && (
                  <div className="field field--row">
                    <label htmlFor={ids.model}>Model</label>
                    <select id={ids.model} value={chosenModel ?? ""} onChange={(e) => setModel(Number(e.target.value))}>
                      {models.map((m) => (
                        <option key={m} value={m}>{`/M${m}`}</option>
                      ))}
                    </select>
                  </div>
                )}
                {figure.status === "error" && figure.error !== null && (
                  <p role="alert" className="app-status app-status--unavailable">
                    {figure.error}
                  </p>
                )}
                <div className="figure-frame">
                  {figure.url !== null && (
                    <img
                      className={`figure-image${stale ? " figure-image--stale" : ""}`}
                      src={figure.url}
                      alt={`Preview: the library figure ${tab === "data_fit" ? "of the data fit" : "of the posterior model"} of sounding ${shown.index}`}
                    />
                  )}
                  <LoadingBadge active={updating} label={PREVIEW_UPDATING} ms={UPDATING_DELAY_MS} />
                </div>
                {stale && figure.url !== null && <p className="hint">{PREVIEW_STALE}</p>}
                {lastDone !== null && (
                  <div className="module-caption">
                    {lastDone.module?.call_line !== undefined && <code className="call-line">{lastDone.module.call_line}</code>}
                    {figure.call !== null && <code className="call-line">{figure.call}</code>}
                    <p className="hint">{previewCaption(rows.length, nChosen ?? rows.length)}</p>
                    {tab === "data_fit" && cdUsed && <p className="hint">{CD_NOTE}</p>}
                    {fallback > 0 && <p className="hint">{fallbackText(fallback)}</p>}
                  </div>
                )}
              </div>
            </>
          )}
          {shown === null && updating && <LoadingBadge active label={PREVIEW_UPDATING} ms={UPDATING_DELAY_MS} />}
        </>
      )}
    </div>
  );
  if (narrow)
    return (
      <details className="module-preview" open>
        <summary className="module-preview-title">Preview</summary>
        {body}
      </details>
    );
  return (
    <section className="module-preview" aria-labelledby={ids.title}>
      <h3 id={ids.title} className="module-preview-title">
        Preview
      </h3>
      {body}
    </section>
  );
}
