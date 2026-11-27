// Golden test of the Ask tab's answer map against the library's figures (docs/design/ask.md §4.3 and §12 "qa",
// AGENT.md rule 2). `ask_reference.json` (make_ask_reference.py, README.md beside it) holds, for a POST with every
// sounding inverted and one with soundings left out of the run (ADR-0015):
// - the backend's answers to `GET /api/jobs/{id}/map` of a `query` job and `?percentile=5|50|95` of a `percentile`
//   job (body and `X-Array-Meta`, as sent), the job's `percentile_result`, and
// - the scatter of `ig.query_plot(P, meta)` and of each panel of `ig.query_percentile_plot(values, meta)` on the same
//   arrays, read back: values (null where masked), positions, colormap name and table, limits, and the colour drawn
//   at every point (null: not drawn).
// The wire goes through the browser's own code: `parseMapMeta` / `decodeMap` (what `fetchJobMap` calls), the shared
// limits and position reuse of `AnswerMap` (`withSharedClim`, `shareSoundings`), and the per-point colours
// `MapView` uploads (`colourPoints` on `lutToRgba(meta.lut)`). Every point's colour must be the figure's exactly;
// a not-inverted sounding (NaN) gets no colour of the map, as the figure draws none (the map draws a ring there).
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { answerKindOf, PERCENTILE_CMAP, PROBABILITY_CMAP, sameSoundings, shareSoundings, withSharedClim } from "../../../src/web/src/viz/answerScale";
import { decodeMap, parseMapMeta, type MapArray } from "../../../src/web/src/viz/arrays";
import { colourPoints, hexOf, lutToRgba, scaleIndex, type ColourScale } from "../../../src/web/src/viz/lut";
import type { VizTokens } from "../../../src/web/src/viz/tokens";
import reference from "./ask_reference.json";

interface Wire {
  header: string;
  body_b64: string;
}

interface Figure {
  call: string;
  values: (number | null)[];
  cmap: string;
  norm: string;
  clim: [number, number];
  colours: (string | null)[];
  title: string;
  colorbar_label: string | null;
  backdrop_points: number;
}

interface Case {
  file: string;
  wires: Record<string, Wire>;
  figure_call: string;
  figures: Figure[];
  positions: { x: number[]; y: number[] };
  percentile_result?: { clim: [number, number]; percentiles: number[] };
}

interface Reference {
  fixture: { n: number; not_inverted: number[]; percentiles: number[] };
  luts: Record<string, string[]>;
  cases: Record<string, Case>;
}

const ref = reference as unknown as Reference;
const NOT_INVERTED = new Set(ref.fixture.not_inverted);
// Token stand-ins: only the "no data" colour is read from them, and no figure colour is compared with it.
const T: VizTokens = {
  text: "#000000",
  textMuted: "#808080",
  border: "#808080",
  surface: "#ffffff",
  surfaceRaised: "#ffffff",
  accent: "#0000ff",
  accentText: "#ffffff",
  post: "#0000ff",
  series: "#0000ff",
  prior: "#0000ff",
  font: "sans-serif",
  fontSizePx: 12,
};

function decoded(wire: Wire): MapArray {
  const bytes = Buffer.from(wire.body_b64, "base64");
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return decodeMap(parseMapMeta(wire.header), body);
}

/** The per-point RGBA `MapView` gets for `map` (no line highlight, no region). */
function drawn(map: MapArray): { scale: ColourScale; out: Uint8Array } {
  const scale: ColourScale = { clim: map.meta.clim, log: map.meta.log, rgba: lutToRgba(map.meta.lut) };
  const out = new Uint8Array(4 * map.n);
  colourPoints(map.value, map.line, scale, T, null, out);
  return { scale, out };
}

function expectFigureColours(map: MapArray, figure: Figure, what: string): void {
  const { scale, out } = drawn(map);
  for (let p = 0; p < map.n; p++) {
    const v = map.value[p] as number;
    const colour = figure.colours[p];
    if (colour === null) {
      // the figure draws nothing here (NaN): the map gives it no colour of the scale
      expect(Number.isNaN(v), `${what} point ${p}`).toBe(true);
      expect(scaleIndex(v, scale), `${what} point ${p}`).toBe(-1);
      continue;
    }
    expect(hexOf(out, p), `${what} point ${p} (${v})`).toBe(colour);
    expect(out[4 * p + 3], `${what} point ${p} alpha`).toBe(255);
  }
}

function expectFigureValuesAndPositions(map: MapArray, c: Case, figure: Figure, what: string): void {
  expect(map.n, what).toBe(ref.fixture.n);
  for (let p = 0; p < map.n; p++) {
    const v = figure.values[p];
    if (v === null || v === undefined) expect(Number.isNaN(map.value[p]), `${what} value ${p}`).toBe(true);
    else expect(map.value[p], `${what} value ${p}`).toBe(Math.fround(v));
    expect(Number.isNaN(map.value[p]), `${what} NaN ${p}`).toBe(c.file === "POST_sub.h5" && NOT_INVERTED.has(p));
    // float32 absolute UTM on the wire, float64 in the figure
    expect(map.x[p], `${what} x ${p}`).toBe(Math.fround(c.positions.x[p] as number));
    expect(map.y[p], `${what} y ${p}`).toBe(Math.fround(c.positions.y[p] as number));
  }
}

const PROBABILITY = ["probability_all", "probability_not_inverted"] as const;
const PERCENTILE = ["percentile_all", "percentile_not_inverted"] as const;

describe("answer map, probability: query_plot", () => {
  for (const name of PROBABILITY) {
    const c = ref.cases[name] as Case;
    const figure = c.figures[0] as Figure;
    const map = decoded(c.wires.P as Wire);

    it(`${name}: hot_r, 0 to 1, linear, the figure's table`, () => {
      expect(answerKindOf(map.meta)).toBe("probability");
      expect(map.meta.cmap).toBe(PROBABILITY_CMAP);
      expect(figure.cmap).toBe(PROBABILITY_CMAP);
      expect(map.meta.lut).toEqual(ref.luts[figure.cmap]);
      expect(map.meta.clim).toEqual(figure.clim);
      expect(figure.clim).toEqual([0, 1]);
      expect(map.meta.log).toBe(false);
      expect(figure.norm).toBe("Normalize");
      expect(figure.colorbar_label).toBe("Probability");
      // the library's grey dots under every sounding (P = 0 is white): the reason for the map's point outline
      expect(figure.backdrop_points).toBe(ref.fixture.n);
    });

    it(`${name}: the same P and positions as the figure`, () => {
      expectFigureValuesAndPositions(map, c, figure, name);
    });

    it(`${name}: every point has the figure's colour`, () => {
      expectFigureColours(map, figure, name);
    });

    it(`${name}: no shared clim is applied to a probability map`, () => {
      expect(withSharedClim(map, null)).toBe(map);
    });
  }
});

describe("answer map, percentiles: query_percentile_plot", () => {
  for (const name of PERCENTILE) {
    const c = ref.cases[name] as Case;
    const result = c.percentile_result as NonNullable<Case["percentile_result"]>;
    const keys = Object.keys(c.wires);
    const maps = keys.map((k) => decoded(c.wires[k] as Wire));

    it(`${name}: one map per percentile of the job, in its order`, () => {
      expect(keys.map(Number)).toEqual(result.percentiles);
      expect(c.figures.length).toBe(keys.length);
    });

    it(`${name}: viridis, linear, one clim for every percentile: the figure's`, () => {
      for (const [j, map] of maps.entries()) {
        const figure = c.figures[j] as Figure;
        const shown = withSharedClim(map, result.clim);
        expect(answerKindOf(map.meta)).toBe("percentile");
        expect(map.meta.cmap).toBe(PERCENTILE_CMAP);
        expect(figure.cmap).toBe(PERCENTILE_CMAP);
        expect(map.meta.lut).toEqual(ref.luts[figure.cmap]);
        expect(map.meta.log).toBe(false);
        expect(figure.norm).toBe("Normalize");
        expect(shown.meta.clim).toEqual(figure.clim);
        expect(shown.meta.clim).toEqual(result.clim);
      }
    });

    it(`${name}: the same values and positions as each panel`, () => {
      maps.forEach((map, j) => expectFigureValuesAndPositions(map, c, c.figures[j] as Figure, `${name} P${keys[j]}`));
    });

    it(`${name}: switching the percentile keeps the positions and the scale`, () => {
      let prev: MapArray | null = null;
      for (const map of maps) {
        const shown = withSharedClim(shareSoundings(prev, map), result.clim);
        if (prev !== null) {
          expect(sameSoundings(prev, map)).toBe(true);
          expect(shown.x).toBe(prev.x); // the same array: MapView only recolours
          expect(shown.meta.clim).toEqual(prev.meta.clim);
        }
        prev = shown;
      }
    });

    it(`${name}: every point of every percentile has the figure's colour`, () => {
      maps.forEach((map, j) => expectFigureColours(withSharedClim(map, result.clim), c.figures[j] as Figure, `${name} P${keys[j]}`));
    });

    it(`${name}: the shared clim matters (one column's own range would recolour it)`, () => {
      const map = maps[0] as MapArray;
      const finite = Array.from(map.value).filter((v) => !Number.isNaN(v));
      const own = withSharedClim(map, [Math.min(...finite), Math.max(...finite)]);
      expect(own.meta.clim).not.toEqual(result.clim);
      const figure = c.figures[0] as Figure;
      const { out } = drawn(own);
      const differ = figure.colours.filter((colour, p) => colour !== null && hexOf(out, p) !== colour).length;
      expect(differ).toBeGreaterThan(0);
    });
  }
});
