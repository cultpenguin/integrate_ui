import { safeText } from "./format";
import type { ReactNode } from "react";
import { LoadingBadge } from "../ui/loading";
import PythonFold from "../ui/PythonFold";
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
      {figure.status === "loading" && figure.url === null && (
        <p role="status" aria-live="polite" className="app-status">
          Rendering figure with the INTEGRATE library (a few seconds)...
        </p>
      )}
      {figure.error !== null && (
        <p role="alert" className="app-status app-status--unavailable">
          {figure.error}
        </p>
      )}
      {figure.url !== null && (
        <figure className="figure figure-frame">
          <LoadingBadge active={figure.status === "loading"} label="Rendering the figure…" />
          <img src={figure.url} alt={`Library figure for ${safeText(fileName)}`} className="figure-image" />
          <figcaption className="hint">
            {figure.call === null ? (
              "Rendered by the INTEGRATE library"
            ) : (
              // ADR-0016: the function named, the exact call folded behind Show Python; no Copy as Python here.
              <PythonFold code={safeText(figure.call, 400)} subject="the figure" />
            )}
          </figcaption>
        </figure>
      )}
    </section>
  );
}
