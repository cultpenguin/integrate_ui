import { describe, expect, it, vi } from "vitest";
import { drawNotInvertedRings, hideMasked, onHatchLine, RING_LINE_PX, RING_RADIUS_PX, HATCH_SPACING_PX } from "./notInvertedDraw";
import { rasterGeometry, sectionGeometry, geometryPx, type SectionGeometryInput } from "./sectionLayout";
import { POINT_CSS_PX, rasterPoints } from "./webglPoints";

const NO = 0xffff;
const LUT = (() => {
  const out = new Uint8Array(4 * 256);
  for (let k = 0; k < 256; k++) {
    out[4 * k] = k;
    out[4 * k + 3] = 255;
  }
  return out;
})();
const NO_DATA: [number, number, number] = [200, 201, 202];
const SURFACE: [number, number, number] = [250, 250, 250];
const LINE: [number, number, number] = [90, 91, 92];

/** A recording 2D context: every arc with the stroke style, width and alpha in force when the path is stroked. */
function recordingCtx() {
  const strokes: { arcs: [number, number, number][]; style: unknown; width: unknown; alpha: unknown }[] = [];
  let arcs: [number, number, number][] = [];
  const ctx = {
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: () => {
      arcs = [];
    },
    moveTo: vi.fn(),
    arc: (x: number, y: number, r: number) => arcs.push([x, y, r]),
    stroke() {
      strokes.push({ arcs, style: this.strokeStyle, width: this.lineWidth, alpha: this.globalAlpha });
    },
    fill: vi.fn(),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes };
}

describe("map: hollow rings beneath the points", () => {
  it("hides the masked points (alpha 0) and leaves the others", () => {
    const rgba = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 130, 7, 8, 9, 255]);
    hideMasked(rgba, new Uint8Array([0, 1, 1]));
    expect(Array.from(rgba)).toEqual([1, 2, 3, 255, 4, 5, 6, 0, 7, 8, 9, 0]);
    hideMasked(rgba, null);
    expect(rgba[3]).toBe(255);
  });

  it("strokes one ring per visible point, 1.5 px, the muted colour, the points' radius, no fill", () => {
    const { ctx, strokes } = recordingCtx();
    const wx = new Float32Array([0, 10, 1e6, Number.NaN]);
    const wy = new Float32Array([0, 0, 0, 0]);
    const n = drawNotInvertedRings(ctx, new Int32Array([0, 1, 2, 3]), wx, wy, { cx: 5, cy: 0, scale: 2 }, 100, 50, "muted");
    expect(n).toBe(2); // off screen and NaN are skipped
    expect(strokes).toHaveLength(1);
    expect(strokes[0]).toEqual({ arcs: [[40, 25, RING_RADIUS_PX], [60, 25, RING_RADIUS_PX]], style: "muted", width: RING_LINE_PX, alpha: 1 });
    expect(RING_LINE_PX).toBe(1.5);
    expect(RING_RADIUS_PX).toBe(POINT_CSS_PX / 2);
    expect((ctx as unknown as { fill: ReturnType<typeof vi.fn> }).fill).not.toHaveBeenCalled();
  });

  it("dims the rings outside a region like the points", () => {
    const { ctx, strokes } = recordingCtx();
    const wx = new Float32Array([0, 10]);
    const wy = new Float32Array([0, 0]);
    drawNotInvertedRings(ctx, new Int32Array([0, 1]), wx, wy, { cx: 5, cy: 0, scale: 2 }, 100, 50, "muted", new Uint8Array([0, 1]), 51);
    expect(strokes.map((s) => [s.arcs.length, s.alpha])).toEqual([
      [1, 0.2],
      [1, 1],
    ]);
  });

  it("the canvas fallback does not draw an alpha 0 point (it would erase the point below)", () => {
    const pos = new Float32Array([0, 0, 0, 0]);
    const out = new Uint8ClampedArray(4 * 10 * 10);
    rasterPoints(pos, new Uint8Array([1, 1, 1, 130, 2, 2, 2, 0]), { cx: 0, cy: 0, scale: 1 }, 10, 10, 1, out);
    expect(Array.from(out.slice(4 * 55, 4 * 55 + 4))).toEqual([1, 1, 1, 130]);
  });
});

describe("section: hatched columns", () => {
  // three soundings 10 m apart on flat ground, two layers (0-5 m, 5-10 m)
  const INPUT: SectionGeometryInput = { n: 3, nLayers: 2, position: [0, 10, 20], elevation: [100, 100, 100], z: [0, 5], gapThreshold: null };
  const W = 60;
  const H = 40;

  function draw(input: SectionGeometryInput, rows: number[], indices = Uint16Array.from([1, 2, 3, 4, 5, 6])) {
    const g = sectionGeometry(input);
    const out = new Uint8ClampedArray(4 * W * H);
    rasterGeometry(g, indices, NO, LUT, NO_DATA, W, H, out, { rows: Uint8Array.from(rows), surface: SURFACE, line: LINE, dpr: 1 });
    const px = (x: number, y: number): number[] => Array.from(out.slice(4 * (y * W + x), 4 * (y * W + x) + 4));
    const columnPixels = (j: number): number[][] => {
      const a = Math.ceil(geometryPx(g, g.edges[j] as number, W));
      const b = Math.floor(geometryPx(g, g.edges[j + 1] as number, W)) - 1;
      const all: number[][] = [];
      for (let x = a; x <= b; x++) for (let y = 0; y < H; y++) all.push(px(x, y));
      return all.filter((p) => p[3] === 255);
    };
    return { columnPixels, px };
  }

  it("draws a not-inverted column as surface with muted lines, whatever its values; the others keep their colours", () => {
    const { columnPixels } = draw(INPUT, [0, 1, 0]);
    const hatched = columnPixels(1);
    expect(hatched.length).toBeGreaterThan(0);
    const colours = new Set(hatched.map((p) => p.slice(0, 3).join(",")));
    expect(colours).toEqual(new Set([SURFACE.join(","), LINE.join(",")]));
    // about one pixel in six is on a line (1 px lines, 6 px apart)
    const share = hatched.filter((p) => p[0] === LINE[0]).length / hatched.length;
    expect(share).toBeGreaterThan(0.1);
    expect(share).toBeLessThan(0.3);
    expect(new Set(columnPixels(0).map((p) => p[0]))).toEqual(new Set([1, 2])); // LUT indices of row 0
  });

  it("keeps the three no-value states apart: NaN is solid muted, a gap transparent, not inverted hatched", () => {
    const nan = Uint16Array.from([NO, NO, 3, 4, NO, NO]);
    const { columnPixels } = draw(INPUT, [0, 0, 1], nan);
    expect(new Set(columnPixels(0).map((p) => p.slice(0, 3).join(",")))).toEqual(new Set([NO_DATA.join(",")]));
    expect(new Set(columnPixels(2).map((p) => p.slice(0, 3).join(",")))).toEqual(new Set([SURFACE.join(","), LINE.join(",")]));
    // a gap column stays transparent even when its sounding was not inverted
    const gap = draw({ ...INPUT, position: [0, 10, 200], gapThreshold: 50 }, [0, 1, 0]);
    expect(gap.columnPixels(1)).toEqual([]);
  });

  it("lines run at 45 degrees, 6 px apart across them, joined across columns", () => {
    expect(HATCH_SPACING_PX).toBe(6);
    // along a 45-degree line x + y is constant: every (k + d, 20 - d) agrees with (k, 20)
    for (let k = 0; k < 20; k++) for (const d of [1, 5, 9]) expect(onHatchLine(k + d, 20 - d, 1)).toBe(onHatchLine(k, 20, 1));
    expect(onHatchLine(0, 0, 1)).toBe(true);
    expect(onHatchLine(3, 0, 1)).toBe(false);
    // the period across the lines is 6 CSS px, so along x it is 6 * sqrt(2) (about 8.5 px); with dpr 2, twice that
    const starts = (dpr: number): number =>
      Array.from({ length: 170 }, (_, x) => onHatchLine(x, 0, dpr) && (x === 0 || !onHatchLine(x - 1, 0, dpr))).filter(Boolean).length;
    expect(starts(1)).toBe(Math.floor(169 / (6 * Math.SQRT2)) + 1);
    expect(starts(2)).toBe(Math.floor(169 / (12 * Math.SQRT2)) + 1);
  });
});
