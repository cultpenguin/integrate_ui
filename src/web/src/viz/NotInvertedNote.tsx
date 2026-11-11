// The two pieces of "not inverted in this run" text a page places itself (docs/design/inversion-rejection.md §8): the
// file-level status line under the POST view's tab bar (Explore and Data) and the legend entry under the colour bar.
// The swatches are decorative; the text carries the meaning.
import { notInvertedFileLine, notInvertedLegend, type NotInverted } from "./notInverted";
import "./viz.css";

export interface NotInvertedStatusProps {
  /** `notInvertedOf(summary, postName)`; null renders nothing (an ordinary posterior). */
  readonly notInverted: NotInverted | null;
}

/** `This run inverted {n} of {Ndp} soundings; the other {k} are shown as not inverted.` (`role=status`, hint style). */
export function NotInvertedStatus({ notInverted }: NotInvertedStatusProps) {
  if (notInverted === null) return null;
  return (
    <p className="viz-hint" role="status" data-testid="not-inverted-status">
      {notInvertedFileLine(notInverted)}
    </p>
  );
}

export type NotInvertedSwatch = "ring" | "hatch";

export interface NotInvertedLegendProps {
  /** Soundings not inverted (`> 0`; 0 renders nothing). */
  readonly count: number;
  /** "ring": the map's hollow ring; "hatch": the section's hatched column. */
  readonly swatch: NotInvertedSwatch;
}

/** `Not inverted in this run ({k})` with its swatch. */
export function NotInvertedLegend({ count, swatch }: NotInvertedLegendProps) {
  if (!(count > 0)) return null;
  return (
    <ul className="viz-legend viz-not-inverted-legend" aria-label="Legend: not inverted">
      <li className="viz-legend__item">
        <span className={`viz-swatch viz-swatch--not-inverted-${swatch}`} aria-hidden="true" />
        {notInvertedLegend(count)}
      </li>
    </ul>
  );
}
