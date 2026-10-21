import { describe, expect, it } from "vitest";
import { buildGridIndex, nearestPoint } from "./gridIndex";

const f = (a: number[]): Float32Array => Float32Array.from(a);

function brute(x: Float32Array, y: Float32Array, qx: number, qy: number, maxDist: number): number {
  let best = -1;
  let bestD = maxDist * maxDist;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i] as number;
    const yi = y[i] as number;
    if (!Number.isFinite(xi) || !Number.isFinite(yi)) continue;
    const d = (xi - qx) ** 2 + (yi - qy) ** 2;
    if (d < bestD || (d === bestD && (best === -1 || i < best))) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

describe("nearest point on the grid index", () => {
  it("finds the nearest point", () => {
    const x = f([0, 10, 20, 30]);
    const y = f([0, 0, 0, 0]);
    const g = buildGridIndex(x, y);
    expect(nearestPoint(g, x, y, 11, 1, 5)).toBe(1);
    expect(nearestPoint(g, x, y, 29, -3, 5)).toBe(3);
  });

  it("returns -1 beyond the maximum distance, for an empty set and for an all-NaN set", () => {
    const x = f([0, 10]);
    const y = f([0, 0]);
    expect(nearestPoint(buildGridIndex(x, y), x, y, 100, 100, 5)).toBe(-1);
    const e = f([]);
    expect(nearestPoint(buildGridIndex(e, e), e, e, 0, 0, 1e9)).toBe(-1);
    const n = f([Number.NaN, Number.NaN]);
    expect(nearestPoint(buildGridIndex(n, n), n, n, 0, 0, 1e9)).toBe(-1);
  });

  it("skips points with a NaN or infinite coordinate", () => {
    const x = f([Number.NaN, 5, Number.POSITIVE_INFINITY, 50]);
    const y = f([0, 0, 0, 0]);
    const g = buildGridIndex(x, y);
    expect(g.count).toBe(2);
    expect(nearestPoint(g, x, y, 0, 0, 1e9)).toBe(1);
    expect(nearestPoint(g, x, y, Number.NaN, 0, 10)).toBe(-1);
  });

  it("breaks ties by the lowest index, also across grid cells", () => {
    const x = f([10, 0, 20, 10]);
    const y = f([0, 0, 0, 0]);
    const g = buildGridIndex(x, y);
    expect(nearestPoint(g, x, y, 5, 0, 10)).toBe(0); // 0 (index 1) and 10 (index 0) are equally near
    expect(nearestPoint(g, x, y, 10, 0, 1)).toBe(0); // duplicates at 10: indices 0 and 3
  });

  it("handles duplicates, a single point, and a degenerate (collinear) extent", () => {
    const x = f([3, 3, 3]);
    const y = f([4, 4, 4]);
    const g = buildGridIndex(x, y);
    expect(nearestPoint(g, x, y, 3, 4, 0)).toBe(0);
    const one = f([7]);
    expect(nearestPoint(buildGridIndex(one, one), one, one, 7.5, 7.5, 1)).toBe(0);
  });

  it("agrees with brute force on random points and queries (including outside the extent)", () => {
    let seed = 12345;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const n = 3000;
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = rnd() * 1000;
      y[i] = rnd() * 600;
    }
    const g = buildGridIndex(x, y);
    for (let q = 0; q < 300; q++) {
      const qx = rnd() * 1400 - 200;
      const qy = rnd() * 900 - 150;
      const maxDist = rnd() < 0.2 ? 15 : 1e9;
      expect(nearestPoint(g, x, y, qx, qy, maxDist)).toBe(brute(x, y, qx, qy, maxDist));
    }
  });

  it("is fast on 2 x 10^5 points", () => {
    const n = 200_000;
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = (i % 500) * 10;
      y[i] = Math.floor(i / 500) * 10;
    }
    const t0 = performance.now();
    const g = buildGridIndex(x, y);
    const t1 = performance.now();
    for (let q = 0; q < 100; q++) nearestPoint(g, x, y, q * 37, q * 91, 50);
    const t2 = performance.now();
    expect(t1 - t0).toBeLessThan(500);
    expect(t2 - t1).toBeLessThan(100);
  });
});
