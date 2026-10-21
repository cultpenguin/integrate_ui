import { safeText } from "./format";
import type { ReactNode } from "react";
import CopyPython from "./CopyPython";
import type { FigureState } from "./useFigure";

/** The library figure of a file, with the exact library call as its caption. */
export default function FigureSection({
  figure,
  fileName,
  options = null,
}: {
  figure: FigureState;
  fileName: string;
  /** The model or data key selector, once the inspection has told which choices exist. */
  options?: ReactNode;
}) {
  return (
    <section className="figure-section" aria-label="Figure">
      <h3 className="inspection-subheading">Figure</h3>
      {options}
      {figure.status === "loading" && (
        <p role="status" aria-live="polite" className="app-status">
          Rendering figure with the INTEGRATE library (a few seconds)...
        </p>
      )}
      {figure.error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {figure.error}
        </p>
      )}
      {figure.status === "ok" && figure.url !== null && (
        <figure className="figure">
          <img src={figure.url} alt={`Library figure for ${safeText(fileName)}`} className="figure-image" />
          <div className="figure-caption-row">
          <figcaption className="hint">
            Rendered by {figure.call === null ? "the INTEGRATE library" : safeText(figure.call, 400)}
          </figcaption>
          {figure.query !== null && (
            <CopyPython
              query={{
                action: "figure",
                path: figure.query.path,
                ...(figure.query.model === null ? {} : { model: figure.query.model }),
                ...(figure.query.dataKey === null ? {} : { data_key: figure.query.dataKey }),
                ...(figure.query.sounding === null ? {} : { sounding: figure.query.sounding }),
              }}
            />
          )}
          </div>
        </figure>
      )}
    </section>
  );
}
