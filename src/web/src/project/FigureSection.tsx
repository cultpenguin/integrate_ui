import { safeText } from "./format";
import type { FigureState } from "./useFigure";

/** The library figure of a file, with the exact library call as its caption. */
export default function FigureSection({ figure, fileName }: { figure: FigureState; fileName: string }) {
  return (
    <section className="figure-section" aria-label="Figure">
      <h3 className="inspection-subheading">Figure</h3>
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
          <figcaption className="hint">
            Rendered by {figure.call === null ? "the INTEGRATE library" : safeText(figure.call, 400)}
          </figcaption>
        </figure>
      )}
    </section>
  );
}
