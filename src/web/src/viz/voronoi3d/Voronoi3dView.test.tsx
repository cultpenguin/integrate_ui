// jsdom has no WebGL: only the no-WebGL path and the wrapper semantics can be tested here (the vtk.js scene is
// covered by the pure geometry tests and by qa's browser tests).
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultVoronoi3dView } from "./colour";
import { makeVoronoi, square } from "./testFixtures";
import { Voronoi3dView } from "./Voronoi3dView";
import { VORONOI3D_NO_WEBGL } from "./webgl";

afterEach(() => vi.restoreAllMocks());

const data = makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [1, 2] }], z: [0, 1, 2] });
const view = defaultVoronoi3dView(data, "POST.h5", { im: 1, key: "Median", stride: 1, n_total: 1, iz_step: 1, z_max: null, r_max: 150 });

describe("Voronoi3dView", () => {
  it("reports missing WebGL and loads nothing heavy", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const onError = vi.fn();
    render(<Voronoi3dView data={data} view={view} focus={null} onError={onError} ariaLabel="3D model of Median" ariaDescribedBy="hint" />);
    expect(onError).toHaveBeenCalledWith("webgl", VORONOI3D_NO_WEBGL);
    const wrapper = screen.getByRole("group", { name: "3D model of Median" });
    expect(wrapper.getAttribute("aria-roledescription")).toBe("3D view");
    expect(wrapper.getAttribute("aria-describedby")).toBe("hint");
    expect(wrapper.tabIndex).toBe(0);
    expect(wrapper.querySelector("canvas.viz3d__overlay")).not.toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(wrapper.textContent).toContain("Vertical exaggeration 10×");
  });

  it("shows 'Faded by {stat} (app option)' under the exaggeration only while transparency from uncertainty is on", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const withBlock = makeVoronoi({ columns: [{ poly: square(0, 0), elevation: 0, values: [1, 2], uncertainty: [0.1, 0.3] }], z: [0, 1, 2], uncertaintyStat: "LogStd" });
    const base = defaultVoronoi3dView(withBlock, "POST.h5", { im: 1, key: "Median", stride: 1, n_total: 1, iz_step: 1, z_max: null, r_max: 150 });
    expect(base.uncertainty_opacity?.on).toBe(false);
    const { container, rerender } = render(<Voronoi3dView data={withBlock} view={base} focus={null} />);
    const badges = (): string[] => Array.from(container.querySelectorAll(".viz3d__badge")).map((b) => b.textContent ?? "");
    expect(badges()).toEqual(["Vertical exaggeration 10×"]);
    const on = { ...base, uncertainty_opacity: { ...base.uncertainty_opacity!, on: true } };
    rerender(<Voronoi3dView data={withBlock} view={on} focus={null} />);
    expect(badges()).toEqual(["Vertical exaggeration 10×", "Faded by LogStd (app option)"]);
    expect(container.querySelector(".viz3d__badges")?.getAttribute("aria-hidden")).toBe("true");
    // a state whose statistic is not the build's is treated as off (§7)
    rerender(<Voronoi3dView data={withBlock} view={{ ...on, uncertainty_opacity: { ...on.uncertainty_opacity, stat: "Std" } }} focus={null} />);
    expect(badges()).toEqual(["Vertical exaggeration 10×"]);
  });
});
