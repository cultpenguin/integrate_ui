import { safeText } from "../format";
import { exportJson, exportMarkdown } from "./exports";
import { formatArea, formatVolume } from "./question";
import type { RecordsApi, SessionRecord } from "./useDecision";

function regionText(r: SessionRecord["record"]["region"]): string {
  if (r === null) return "-";
  return `${r.kind === "coherent_area" ? "coherent area" : "lasso"}, ${formatArea(r.area_m2)}`;
}

function volumeText(v: SessionRecord["record"]["volume"]): string {
  if (v === null) return "-";
  return v.volumes_m3.map((x) => formatVolume(x)).join(" / ");
}

/** The session's saved answers side by side. Records live in browser memory only. */
export default function Comparison({ recordsApi }: { recordsApi: RecordsApi }) {
  const { records } = recordsApi;
  if (records.length === 0) return null;
  return (
    <section className="decision-step" aria-label="Comparison">
      <h4 className="inspection-subheading">Comparison</h4>
      <div className="button-row">
        <button type="button" className="button" onClick={() => exportJson(records.map((r) => r.record), "decision-all")}>
          Export JSON
        </button>
        <button type="button" className="button" onClick={() => exportMarkdown(records.map((r) => r.record), "decision-all")}>
          Export Markdown
        </button>
        <button type="button" className="button" onClick={recordsApi.clearAll}>
          Clear all
        </button>
      </div>
      <div className="table-scroll">
        <table className="data-table comparison-table">
          <caption>Saved answers of this session (the volume column is 5th / 50th / 95th percentile)</caption>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Question</th>
              <th scope="col">Mean probability</th>
              <th scope="col">Region</th>
              <th scope="col">Soundings</th>
              <th scope="col">Volume p5 / p50 / p95</th>
              <th scope="col">Notes</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {records.map(({ key, record, label }, i) => (
              <tr key={key}>
                <th scope="row">{i + 1}</th>
                <td>{safeText(label, 300)}</td>
                <td>{Number(record.probability.mean.toPrecision(3))}</td>
                <td>{regionText(record.region)}</td>
                <td>{record.region?.n ?? record.volume?.n_in_region ?? "-"}</td>
                <td>{volumeText(record.volume)}</td>
                <td>{record.notes === "" ? "-" : safeText(record.notes, 200)}</td>
                <td>
                  <div className="button-row">
                    <button type="button" className="link-button" onClick={() => exportJson([record], `decision-${i + 1}`)} aria-label={`Export JSON of record ${i + 1}`}>
                      JSON
                    </button>
                    <button type="button" className="link-button" onClick={() => exportMarkdown([record], `decision-${i + 1}`)} aria-label={`Export Markdown of record ${i + 1}`}>
                      Markdown
                    </button>
                    <button type="button" className="link-button" onClick={() => recordsApi.remove(key)} aria-label={`Remove record ${i + 1}`}>
                      Remove
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
