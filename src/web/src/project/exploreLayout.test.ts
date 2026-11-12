import { describe, expect, it } from "vitest";
import { gridTrackCount } from "./exploreLayout";

describe("gridTrackCount", () => {
  it.each([
    ["538px 754px 538px", 3],
    ["461px 461px", 2],
    ["934px", 1],
    ["  12.5px   20px  ", 2],
    ["minmax(0px, 1fr) minmax(0px, 1.4fr) minmax(0px, 1fr)", 3],
    ["repeat(3, 1fr)", 1],
    ["none", 0],
    ["", 0],
  ])("%j has %i tracks", (template, n) => {
    expect(gridTrackCount(template)).toBe(n);
  });
});
