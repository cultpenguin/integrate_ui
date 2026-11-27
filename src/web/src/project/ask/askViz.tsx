// Test helpers only (not imported by product code): labelled stand-ins for the viz views of the Ask tab. Canvas and
// WebGL are not available in jsdom; the fetchers and the selection store stay real. Use in a test file with
//   vi.mock("../../viz", async (importOriginal) => (await import("../ask/askViz")).vizStandIns(await importOriginal()));
import type { NotInverted } from "../../viz";

/** The props the answer map stand-in last received. */
export interface MapToolProps {
  toolPurpose?: Readonly<Partial<Record<string, string>>>;
  tools?: readonly string[];
  notInverted?: NotInverted | null;
  clim?: readonly number[] | null;
  label?: string;
  percentiles?: readonly number[];
  headline?: string | null;
}
export const mapProps: { current: MapToolProps | null } = { current: null };

interface StandInMap {
  n: number;
  meta: { label: string };
}

export function vizStandIns<T extends object>(actual: T): T {
  return {
    ...actual,
    AnswerMap: ({
      map,
      outline,
      marker,
      notInverted = null,
      ...rest
    }: MapToolProps & { map: StandInMap; outline?: { rings: number[][][] } | null; marker?: { x: number; y: number } | null }) => {
      mapProps.current = { ...rest, notInverted };
      const title = rest.label ?? map.meta.label;
      return (
        <>
          <div role="img" aria-label="answer map">{`map ${map.n} ${title} outline ${outline ? outline.rings.length : "none"} marker ${marker ? `${marker.x},${marker.y}` : "none"}`}</div>
          <div>
            {`colourbar ${title}`}
            {notInverted !== null && notInverted.count > 0 && <span data-testid="colourbar-not-inverted">{`${notInverted.count} ring`}</span>}
          </div>
        </>
      );
    },
    RegionPanel: ({ map, notInverted }: { map: { n: number }; notInverted?: NotInverted | null }) => (
      <div role="region" aria-label="Region statistics">
        {`region panel ${map.n}`}
        {notInverted != null && <span data-testid="region-not-inverted">{notInverted.count}</span>}
      </div>
    ),
  };
}
