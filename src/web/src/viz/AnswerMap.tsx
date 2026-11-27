// The answer map of the Ask tab (docs/design/ask.md §4.3): `MapView` + `Colorbar` + the colour caption, for a job map
// (`fetchJobMap(id)` for a probability, `fetchJobMap(id, signal, p)` for one percentile). A thin neutral outline under
// every point keeps P = 0 (white in `hot_r`) visible in both themes; not-inverted soundings keep their hollow rings.
// Switching the percentile is a new `map` prop with the same soundings: the shared `clim` is applied and the positions
// are reused, so the map recolours without a rescale, a refit or a lost region. The switch itself is the page's.
import { useEffect, useMemo, useRef } from "react";
import type { MapArray } from "./arrays";
import { answerColourCaption, answerKindOf, answerMapAriaLabel, PROBABILITY_COLOURBAR_TITLE, shareSoundings, withSharedClim } from "./answerScale";
import { Colorbar } from "./Colorbar";
import { MapView, type MapViewProps } from "./MapView";

export interface AnswerMapProps extends Omit<MapViewProps, "map" | "pointOutline" | "ariaLabel"> {
  /** The job map: a `query` job's probability map, or one column of a `percentile` job. */
  map: MapArray;
  /**
   * The shared limits of a percentile job (`percentile_result.clim`): every column is coloured with them, whatever the
   * response says. Absent or null: the map's own `clim` (a probability map: 0 to 1).
   */
  clim?: readonly number[] | null;
  /**
   * The colour bar title: `Probability` by default for a probability map, else the map's label. A percentile map passes
   * `percentileColourbarTitle(p, result)` (`P50 thickness (m)`).
   */
  label?: string;
  /**
   * The colour caption under the colour bar (`hint`). Absent: `answerColourCaption` from the map and `percentiles` /
   * `unit`; null: none.
   */
  caption?: string | null;
  /** A percentile map: the job's percentiles and the unit, for the default caption (`shared by P5, P50 and P95`). */
  percentiles?: readonly number[];
  unit?: string | null;
  /** The answer's headline, also in the map's accessible name (`Map of the probability per sounding. {headline}. ...`). */
  headline?: string | null;
}

export function AnswerMap({ map, clim = null, label, caption, percentiles, unit = null, headline = null, notInverted = null, ...mapProps }: AnswerMapProps) {
  const prevRef = useRef<MapArray | null>(null);
  const lo = clim?.[0];
  const hi = clim?.[1];
  const hasClim = clim !== null && clim.length === 2;
  // the soundings of the map shown before are reused when they are the same (a percentile switch): MapView recolours only
  const shown = useMemo(() => withSharedClim(shareSoundings(prevRef.current, map), hasClim ? [lo as number, hi as number] : null), [map, hasClim, lo, hi]);
  useEffect(() => {
    prevRef.current = shown;
  }, [shown]);

  const kind = answerKindOf(shown.meta);
  const title = label ?? (kind === "probability" ? PROBABILITY_COLOURBAR_TITLE : shown.meta.label);
  const captionOptions = { percentiles, unit };
  const text = caption === undefined ? answerColourCaption(shown.meta, captionOptions) : caption;
  const ring = notInverted !== null && notInverted.count > 0 ? { count: notInverted.count, swatch: "ring" as const } : null;
  return (
    <>
      <MapView map={shown} pointOutline ariaLabel={answerMapAriaLabel(shown.meta, title, headline, captionOptions)} notInverted={notInverted} {...mapProps} />
      <Colorbar meta={{ ...shown.meta, label: title }} notInverted={ring} />
      {text !== null && (
        <p className="viz-hint" data-testid="answer-map-caption">
          {text}
        </p>
      )}
    </>
  );
}
