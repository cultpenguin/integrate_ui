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
});
