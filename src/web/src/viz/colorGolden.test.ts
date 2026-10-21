// Golden check of the value -> colour lookup against pairs computed independently in Python
// (fixtures/colorGolden.json). The same rule is what the backend documents in `X-Array-Meta`.
import { describe, expect, it } from "vitest";
import fixture from "./fixtures/colorGolden.json";
import { colourIndex, hexOf, lutToRgba } from "./lut";
import { rampLut } from "./testUtils";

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
