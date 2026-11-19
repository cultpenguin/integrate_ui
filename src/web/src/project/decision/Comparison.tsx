import { safeText } from "../format";
import { exportJson, exportMarkdown } from "./exports";
import { formatArea, formatVolume } from "./question";
import type { RecordsApi, SessionRecord } from "./useDecision";
import VolumeChart, { type VolumeBar } from "./VolumeChart";

function volumeText(v: SessionRecord["record"]["volume"]): string {
  if (v === null) return "-";
  return v.volumes_m3.map((x) => formatVolume(x)).join(" / ");
}

/** The bars of the saved results that have the 5th, 50th and 95th percentile volume. */
function barsOf(records: readonly SessionRecord[]): VolumeBar[] {
  const bars: VolumeBar[] = [];
  records.forEach(({ key, record, label, area }, i) => {
    const v = record.volume;
    if (v === null || v.volumes_m3.length !== 3) return;
    bars.push({
      key,
      label: `#${i + 1}`,
      title: `#${i + 1} ${record.provenance.post_file}, ${area}: ${label}`,
      p5: v.volumes_m3[0] ?? Number.NaN,
      p50: v.volumes_m3[1] ?? Number.NaN,
      p95: v.volumes_m3[2] ?? Number.NaN,
    });
  });
  return bars;
}

/** The session's saved volumes side by side, as a table and a bar chart. Records live in browser memory only. */
export default function Comparison({ recordsApi }: { recordsApi: RecordsApi }) {
  const { records } = recordsApi;
  if (records.length === 0) return null;
  const bars = barsOf(records);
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
      {bars.length > 0 && <VolumeChart bars={bars} label={`Volumes of ${bars.length} saved results, median with the 5th to 95th percentile`} />}
      <div className="table-scroll">
        <table className="data-table comparison-table">
          <caption>Saved results of this session (the volume column is 5th / 50th / 95th percentile)</caption>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Posterior</th>
              <th scope="col">Area</th>
              <th scope="col">Volume of</th>
              <th scope="col">Soundings</th>
              <th scope="col">Volume p5 / p50 / p95</th>
              <th scope="col">Notes</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {records.map(({ key, record, label, area }, i) => (
              <tr key={key}>
                <th scope="row">{i + 1}</th>
                <td>{safeText(record.provenance.post_file, 200)}</td>
                <td>{record.region === null ? safeText(area, 200) : `${safeText(area, 200)}, ${formatArea(record.region.area_m2)}`}</td>
                <td>{safeText(label, 300)}</td>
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
