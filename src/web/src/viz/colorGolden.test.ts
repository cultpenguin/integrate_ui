// Golden check of the value -> colour lookup against pairs computed independently in Python
// (fixtures/colorGolden.json). The same rule is what the backend documents in `X-Array-Meta`.
import { describe, expect, it } from "vitest";
import cmapFixture from "./fixtures/cmapGolden.json";
import fixture from "./fixtures/colorGolden.json";
import { colourIndex, colourPoints, hexOf, lutToRgba, scaleIndex, type ColourScale } from "./lut";
import { rampLut } from "./testUtils";
import { readTokens } from "./tokens";

const rgba = lutToRgba(rampLut());

describe("colour lookup golden fixture", () => {
  it("the fixture ramp is the documented rule", () => {
    expect(fixture.lut_rule).toContain("(i, 255 - i, (7 * i) mod 256)");
    expect(rgba.length).toBe(1024);
    expect([rgba[0], rgba[1], rgba[2]]).toEqual([0, 255, 0]);
    expect([rgba[1020], rgba[1021], rgba[1022]]).toEqual([255, 0, (7 * 255) % 256]);
  });

  for (const c of fixture.cases) {
    it(c.name, () => {
      for (const s of c.samples) {
        const value = s.value === null ? Number.NaN : s.value;
        const i = colourIndex(value, c.clim[0] as number, c.clim[1] as number, c.log);
        if (s.hex === null) expect(i, `value ${String(s.value)}`).toBe(-1);
        else expect(hexOf(rgba, i), `value ${String(s.value)}`).toBe(s.hex);
      }
    });
  }
});

// The two colour maps of the Ask answer map (docs/design/ask.md §4.3): `hot_r` 0..1 (`query_plot`) and `viridis` with the
// shared percentile limits (`query_percentile_plot`). The server sends the LUT (`X-Array-Meta`); the fixture holds the
// same tables and the colour matplotlib gives a float32 value under those limits (fixtures/cmapGolden.json, `generator`).
describe("answer map colours: hot_r and viridis as matplotlib draws them", () => {
  const luts: Record<string, string[]> = cmapFixture.luts;

  it("holds both tables with the ends the library documents", () => {
    for (const name of ["hot_r", "viridis"]) expect(lutToRgba(luts[name] as string[]).length).toBe(1024);
    // hot_r is white at P = 0 (why every point of the answer map gets an outline) and near black at P = 1
    // RGBA bytes, not hex strings: the boundary check forbids hard-coded hex colours in web code
    const ends = (name: string) => {
      const rgba = lutToRgba(luts[name] as string[]);
      return [Array.from(rgba.slice(0, 4)), Array.from(rgba.slice(1020, 1024))];
    };
    expect(ends("hot_r")).toEqual([
      [255, 255, 255, 255],
      [11, 0, 0, 255],
    ]);
    expect(ends("viridis")).toEqual([
      [68, 1, 84, 255],
      [253, 231, 37, 255],
    ]);
  });

  for (const c of cmapFixture.cases) {
    it(c.name, () => {
      const table = lutToRgba(luts[c.cmap] as string[]);
      const scale: ColourScale = { clim: [c.clim[0] as number, c.clim[1] as number], log: false, rgba: table };
      const values = new Float32Array(c.samples.map((s) => (s.value === null ? Number.NaN : s.value)));
      const out = new Uint8Array(4 * values.length);
      colourPoints(values, new Float32Array(values.length), scale, readTokens(), null, out);
      c.samples.forEach((s, p) => {
        const i = scaleIndex(values[p] as number, scale);
        if (s.hex === null) {
          expect(i, `value ${String(s.value)}`).toBe(-1); // NaN: no colour of the map (a not-inverted sounding is a ring)
          return;
        }
        expect(hexOf(table, i), `value ${String(s.value)}`).toBe(s.hex);
        // the per-point colours the renderer receives are the same
        expect(hexOf(out, p), `point ${p}`).toBe(s.hex);
      });
    });
  }
});
