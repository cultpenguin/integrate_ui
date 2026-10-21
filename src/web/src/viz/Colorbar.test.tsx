import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Colorbar, colourbarTicks } from "./Colorbar";
import { rampLut, stubCanvas, type CanvasStub } from "./testUtils";

let stub: CanvasStub;
afterEach(() => {
  cleanup();
  stub?.restore();
});

describe("Colorbar", () => {
  it("shows the label, numeric ticks and a text alternative for a log scale", () => {
    stub = stubCanvas(null);
    render(<Colorbar meta={{ label: "M1 Median, layer 12 (z=12 m)", clim: [10, 500], log: true, lut: rampLut() }} />);
    expect(screen.getByText("M1 Median, layer 12 (z=12 m)")).toBeTruthy();
    const ticks = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(ticks).toEqual(["10", "20", "50", "100", "200", "500"]);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe(
      "Colour scale for M1 Median, layer 12 (z=12 m): 10 to 500, logarithmic",
    );
    const image = stub.ctx2d.images[0];
    expect(image?.width).toBe(256);
    expect(Array.from(image?.data.slice(0, 4) ?? [])).toEqual([0, 255, 0, 255]);
  });

  it("positions ticks like the colour lookup does (log and linear)", () => {
    const log = colourbarTicks([10, 1000], true);
    expect(log.map((t) => t.value)).toEqual([10, 20, 50, 100, 200, 500, 1000]);
    expect(log.find((t) => t.value === 100)?.position).toBeCloseTo(0.5, 12);
    const lin = colourbarTicks([0, 100], false);
    expect(lin.map((t) => t.position)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(colourbarTicks([5, 5], false)).toHaveLength(1);
  });
});
