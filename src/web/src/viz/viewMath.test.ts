import { describe, expect, it } from "vitest";
import { MAX_ZOOM, MIN_ZOOM, boundsOf, clampScale, fitView, panBy, scaleBarMetres, toScreen, toWorld, zoomAt } from "./viewMath";

describe("view math", () => {
  it("bounds ignore non-finite coordinates; none finite gives null", () => {
    expect(boundsOf([1, Number.NaN, 5], [2, 9, 4])).toEqual({ minX: 1, maxX: 5, minY: 2, maxY: 4 });
    expect(boundsOf([Number.NaN], [1])).toBeNull();
    expect(boundsOf([], [])).toBeNull();
  });

  it("fits all points inside the viewport and round-trips screen and world", () => {
    const b = { minX: 0, maxX: 1000, minY: 0, maxY: 500 };
    const v = fitView(b, 400, 300);
    const [x0, y0] = toScreen(v, 0, 0, 400, 300);
    const [x1, y1] = toScreen(v, 1000, 500, 400, 300);
    expect(Math.min(x0, x1)).toBeGreaterThanOrEqual(0);
    expect(Math.max(x0, x1)).toBeLessThanOrEqual(400);
    expect(y0).toBeGreaterThan(y1); // y is up in the world, down on the screen
    const [wx, wy] = toWorld(v, 123, 45, 400, 300);
    const [px, py] = toScreen(v, wx, wy, 400, 300);
    expect(px).toBeCloseTo(123, 9);
    expect(py).toBeCloseTo(45, 9);
  });

  it("does not blow up for a single point", () => {
    const v = fitView({ minX: 5, maxX: 5, minY: 5, maxY: 5 }, 400, 300);
    expect(Number.isFinite(v.scale)).toBe(true);
    expect(v.scale).toBeGreaterThan(0);
  });

  it("zooms about the cursor: the world point under the cursor stays put", () => {
    const v = fitView({ minX: 0, maxX: 1000, minY: 0, maxY: 500 }, 400, 300);
    const before = toWorld(v, 100, 80, 400, 300);
    const z = zoomAt(v, 3, 100, 80, 400, 300, v.scale);
    const after = toWorld(z, 100, 80, 400, 300);
    expect(z.scale).toBeCloseTo(v.scale * 3, 9);
    expect(after[0]).toBeCloseTo(before[0], 6);
    expect(after[1]).toBeCloseTo(before[1], 6);
  });

  it("clamps the zoom range and ignores invalid factors", () => {
    const v = { cx: 0, cy: 0, scale: 1 };
    expect(zoomAt(v, 1e9, 0, 0, 100, 100, 1).scale).toBe(MAX_ZOOM);
    expect(zoomAt(v, 1e-9, 0, 0, 100, 100, 1).scale).toBe(MIN_ZOOM);
    expect(zoomAt(v, Number.NaN, 0, 0, 100, 100, 1)).toBe(v);
    expect(zoomAt(v, -2, 0, 0, 100, 100, 1)).toBe(v);
    expect(clampScale(5, 1)).toBe(5);
  });

  it("pans so the content follows the pointer", () => {
    const v = { cx: 10, cy: 20, scale: 2 };
    const p = panBy(v, 30, -10);
    const [sx, sy] = toScreen(v, 50, 60, 200, 200);
    const [sx2, sy2] = toScreen(p, 50, 60, 200, 200);
    expect(sx2 - sx).toBeCloseTo(30, 9);
    expect(sy2 - sy).toBeCloseTo(-10, 9);
  });

  it("picks a 1-2-5 scale bar that fits", () => {
    expect(scaleBarMetres(1, 120)).toBe(100);
    expect(scaleBarMetres(0.01, 120)).toBe(10000);
    expect(scaleBarMetres(2, 120)).toBe(50);
    expect(scaleBarMetres(0, 120)).toBe(0);
  });
});
