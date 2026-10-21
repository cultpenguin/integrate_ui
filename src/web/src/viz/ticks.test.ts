import { describe, expect, it } from "vitest";
import { formatTick, logTicks, niceTicks, scalePosition } from "./ticks";

describe("ticks", () => {
  it("nice ticks are round numbers inside the range", () => {
    expect(niceTicks(0, 100, 5)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(-77.3, 449.3, 5)).toEqual([0, 100, 200, 300, 400]);
    expect(niceTicks(3, 3)).toEqual([3]);
    expect(niceTicks(Number.NaN, 3)).toEqual([]);
    expect(niceTicks(0.1, 0.35, 3).every((v) => v >= 0.1 && v <= 0.35)).toBe(true);
  });

  it("log ticks are 1-2-5 steps, decades when crowded, and never empty for a valid range", () => {
    expect(logTicks(10, 500)).toEqual([10, 20, 50, 100, 200, 500]);
    expect(logTicks(1, 1e9)).toEqual([1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9]);
    expect(logTicks(11, 19)).toHaveLength(3);
    expect(logTicks(0, 5)).toEqual([]);
  });

  it("formats compactly", () => {
    expect(formatTick(0)).toBe("0");
    expect(formatTick(12.3456)).toBe("12.3");
    expect(formatTick(1500)).toBe("1500");
    expect(formatTick(1e6)).toBe("1e6");
    expect(formatTick(0.0001)).toBe("1e-4");
    expect(formatTick(Number.NaN)).toBe("NaN");
  });

  it("scale position is the t of the colour lookup", () => {
    expect(scalePosition(50, 0, 100, false)).toBe(0.5);
    expect(scalePosition(100, 10, 1000, true)).toBeCloseTo(0.5, 12);
    expect(scalePosition(-5, 0, 100, false)).toBe(0);
    expect(scalePosition(1e9, 0, 100, false)).toBe(1);
  });
});
