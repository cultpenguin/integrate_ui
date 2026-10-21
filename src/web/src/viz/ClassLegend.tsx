// Legend of a categorical array: one entry per class with a swatch, the id and the name, so colour is
// never the only carrier of the class. Colours come from the validated `classes[].colour` (`#rrggbb`).
import type { ClassInfo } from "./arrays";
import "./viz.css";

export interface ClassLegendProps {
  classes: readonly ClassInfo[];
  /** Accessible name of the list. */
  label: string;
}

export function ClassLegend({ classes, label }: ClassLegendProps) {
  return (
    <ul className="viz-legend viz-class-legend" aria-label={label}>
      {classes.map((c) => (
        <li key={c.id} className="viz-legend__item">
          <span className="viz-class-swatch" style={{ background: c.colour }} aria-hidden="true" />
          {`${c.id} ${c.name}`}
        </li>
      ))}
    </ul>
  );
}
