import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import VolumeChart, { niceTicks, shortVolume } from "./VolumeChart";

describe("VolumeChart", () => {
  it("labels volumes short and puts about four 1-2-5 ticks over the largest value", () => {
    expect(shortVolume(850)).toBe("850");
    expect(shortVolume(12_400)).toBe("12k");
    expect(shortVolume(3_210_000)).toBe("3.2M");
    expect(shortVolume(1.1e9)).toBe("1.1G");
    expect(niceTicks(19_421_080)).toEqual([0, 5e6, 10e6, 15e6, 20e6]);
    expect(niceTicks(1)).toEqual([0, 0.5, 1]);
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(Number.NaN)).toEqual([0, 1]);
  });

  it("draws one bar per result, as high as the median, with a 5th-95th whisker", () => {
    const { container } = render(
      <VolumeChart
        label="Volumes"
        bars={[
          { key: 1, label: "#1", title: "one", p5: 5e6, p50: 10e6, p95: 20e6 },
          { key: 2, label: "#2", title: "two", p5: 0, p50: 5e6, p95: 10e6, current: true },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: "Volumes" })).toBeTruthy();
    const bars = container.querySelectorAll("rect");
    expect(bars).toHaveLength(2);
    const h = (i: number) => Number(bars[i]?.getAttribute("height"));
    expect(h(0)).toBeCloseTo(2 * h(1));
    expect(bars[1]?.getAttribute("class")).toContain("volume-chart__bar--current");
    expect(container.querySelectorAll(".volume-chart__whisker")).toHaveLength(6);
    expect(container.querySelector("title")?.textContent).toBe("one: median 10M m³, 5th to 95th percentile 5M to 20M m³");
  });

  it("draws nothing without results", () => {
    const { container } = render(<VolumeChart label="none" bars={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
