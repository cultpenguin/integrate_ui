import { useId } from "react";
import type { components } from "../api/generated/schema";
import { safeText } from "./format";

type H5Inspection = components["schemas"]["H5Inspection"];

interface Props {
  inspection: H5Inspection | null;
  model: number | null;
  dataKey: string | null;
  onModel: (index: number) => void;
  onDataKey: (key: string) => void;
}

const DATA_GROUP = /^D[0-9]+$/;

/**
 * The choices come from the inspection (file data, shown as text only). No choice to make (one model,
 * one data group, other file types) or no inspection yet: nothing is shown.
 */
export default function FigureOptions({ inspection, model, dataKey, onModel, onDataKey }: Props) {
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
    const keys = inspection.datasets.map((d) => d.name).filter((name) => DATA_GROUP.test(name));
    if (keys.length > 1) {
      return (
        <div className="field field--row">
          <label htmlFor={id}>Data key</label>
          <select id={id} value={dataKey ?? keys[0]} onChange={(e) => onDataKey(e.target.value)}>
            {keys.slice(0, 100).map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </div>
      );
    }
  }
  return null;
}
