import { useEffect, useRef, type ReactNode } from "react";
import type { components } from "../api/generated/schema";
import JsonText from "./JsonText";
import { formatSize, safeText } from "./format";

type H5Inspection = components["schemas"]["H5Inspection"];
type JsonValue = components["schemas"]["JsonValue"];
type Dataset = components["schemas"]["H5Dataset"];

const MAX_ROWS = 200;

function formatShape(shape: number[]): string {
  if (shape.length === 0) return "scalar value";
  return `(${shape.slice(0, 8).join(", ")}${shape.length > 8 ? ", ..." : ""})`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function CutNote({ shown, total }: { shown: number; total: number }) {
  if (total <= shown) return null;
  return <p className="app-status">{`showing first ${shown} of ${total}`}</p>;
}

function AttributeTable({ label, attributes }: { label: string; attributes: Record<string, JsonValue> }) {
  const rows = Object.entries(attributes);
  if (rows.length === 0) return <p className="hint">{`${label}: none`}</p>;
  return (
    <>
      <table className="data-table" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, MAX_ROWS).map(([name, value], index) => (
            <tr key={`${index}:${name}`}>
              <th scope="row">{safeText(name)}</th>
              <td>
                <JsonText value={value} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <CutNote shown={Math.min(rows.length, MAX_ROWS)} total={rows.length} />
    </>
  );
}

function DatasetRow({ dataset }: { dataset: Dataset }) {
  const count = Object.keys(dataset.attributes).length;
  return (
    <tr>
      <th scope="row">{safeText(dataset.name)}</th>
      <td>{formatShape(dataset.shape)}</td>
      <td>{safeText(dataset.dtype)}</td>
      <td>
        {count === 0 ? (
          "none"
        ) : (
          <details>
            <summary>{plural(count, "attribute")}</summary>
            <AttributeTable label={`Attributes of ${safeText(dataset.name)}`} attributes={dataset.attributes} />
          </details>
        )}
      </td>
    </tr>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="inspection-section">
      <h3 className="inspection-subheading">{title}</h3>
      {children}
    </section>
  );
}

const KIND_CLASS: Record<H5Inspection["file_type"], string> = {
  DATA: "badge--data",
  PRIOR: "badge--prior",
  POST: "badge--post",
  FORWARD: "badge--forward",
  UNKNOWN: "",
};

function yesNo(value: boolean | null): string {
  return value === null ? "-" : value ? "yes" : "no";
}

function numberOrDash(value: number | null): string {
  return value === null ? "-" : String(value);
}

interface Props {
  inspection: H5Inspection;
  /** The figure section, shown above the details. */
  figure?: ReactNode;
  /** Whether "File details" starts open (the figure is the first thing to look at when there is one). */
  detailsOpen?: boolean;
  /** An action shown next to the "File details" header (for example Copy as Python). */
  detailsAction?: ReactNode;
}

export default function H5Inspector({ inspection, figure = null, detailsOpen = true, detailsAction = null }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [inspection]);

  const sourceRows = Object.entries(inspection.source);
  const models = inspection.prior_models;

  return (
    <article className="inspector" aria-label="HDF5 file">
      <h2 ref={heading} tabIndex={-1} className="project-heading">
        {safeText(inspection.file_name)}
      </h2>
      <p className="entry-meta">
        <span className={`badge ${KIND_CLASS[inspection.file_type]}`}>{inspection.file_type}</span>
        <span>{formatSize(inspection.size_bytes)}</span>
      </p>
      {figure}
      <div className="file-details-row">
      <details className="file-details" open={detailsOpen}>
        <summary>File details</summary>
      {sourceRows.length > 0 && (
        <details className="inspection-source">
          <summary>Where this information comes from</summary>
          <table className="data-table" aria-label="Source">
            <tbody>
              {sourceRows.slice(0, 20).map(([key, value], index) => (
                <tr key={`${index}:${key}`}>
                  <th scope="row">{safeText(key, 60)}</th>
                  <td>{safeText(value, 120)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {inspection.truncated && <p className="app-status">list truncated by the server</p>}
      <Section title="Root attributes">
        <AttributeTable label="Root attributes" attributes={inspection.root_attributes} />
      </Section>
      <Section title="Datasets">
        {inspection.datasets.length === 0 ? (
          <p className="hint">No datasets</p>
        ) : (
          <>
            <table className="data-table" aria-label="Datasets">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Shape</th>
                  <th scope="col">Type</th>
                  <th scope="col">Attributes</th>
                </tr>
              </thead>
              <tbody>
                {inspection.datasets.slice(0, MAX_ROWS).map((dataset, index) => (
                  <DatasetRow key={`${index}:${dataset.name}`} dataset={dataset} />
                ))}
              </tbody>
            </table>
            <CutNote shown={Math.min(inspection.datasets.length, MAX_ROWS)} total={inspection.datasets.length} />
          </>
        )}
      </Section>
      {models !== null && (
        <Section title="PRIOR models">
          <table className="data-table" aria-label="PRIOR models">
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Name</th>
                <th scope="col">Layers</th>
                <th scope="col">Depth min</th>
                <th scope="col">Depth max</th>
                <th scope="col">Discrete</th>
                <th scope="col">Classes</th>
              </tr>
            </thead>
            <tbody>
              {models.slice(0, MAX_ROWS).map((model) => (
                <tr key={model.index}>
                  <th scope="row">{`M${model.index}`}</th>
                  <td>{safeText(model.name)}</td>
                  <td>{numberOrDash(model.n_layers)}</td>
                  <td>{numberOrDash(model.depth_min)}</td>
                  <td>{numberOrDash(model.depth_max)}</td>
                  <td>{yesNo(model.is_discrete)}</td>
                  <td>{model.class_names === null ? "-" : safeText(model.class_names.slice(0, 20).join(", "))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <CutNote shown={Math.min(models.length, MAX_ROWS)} total={models.length} />
        </Section>
      )}
      </details>
      {detailsAction}
      </div>
    </article>
  );
}
