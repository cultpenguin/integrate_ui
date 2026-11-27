import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCanvasPoints, createPointsRenderer, createWebglPoints, rasterPoints } from "./webglPoints";
import { fakeGl, stubCanvas, type CanvasStub } from "./testUtils";

let host: HTMLElement;
let stub: CanvasStub;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  stub?.restore();
  host.remove();
});

const calls = (gl: Record<string, unknown>): Record<string, ReturnType<typeof vi.fn>> => gl.calls as Record<string, ReturnType<typeof vi.fn>>;
const view = { cx: 0, cy: 0, scale: 1 };

describe("WebGL2 points renderer", () => {
  it("uploads positions and colours and draws one POINTS call", () => {
    const gl = fakeGl();
    stub = stubCanvas(gl);
    const r = createWebglPoints(host, { onRestore: vi.fn() });
    expect(r?.kind).toBe("webgl2");
    r?.resize(200, 100, 2);
    const canvas = host.querySelector("canvas");
    expect([canvas?.width, canvas?.height]).toEqual([400, 200]);
    r?.setData(new Float32Array([0, 0, 1, 1, 2, 2]), new Uint8Array(12));
    r?.draw(view);
    expect(calls(gl).drawArrays).toHaveBeenCalledWith(expect.any(Number), 0, 3);
    expect(calls(gl).bufferData).toHaveBeenCalledTimes(2);
    // scale in clip units per metre, device pixels: 2 * scale * dpr / size
    expect(calls(gl).uniform2f).toHaveBeenCalledWith(undefined, 2 * 1 * 2 / 400, 2 * 1 * 2 / 200);
    r?.setColours(new Uint8Array(12));
    expect(calls(gl).bufferSubData).toHaveBeenCalledTimes(1);
  });

  it("returns null and removes its canvas when WebGL2 is unavailable or the shader fails", () => {
    stub = stubCanvas(null);
    expect(createWebglPoints(host, { onRestore: vi.fn() })).toBeNull();
    expect(host.querySelector("canvas")).toBeNull();
    stub.restore();
    const gl = fakeGl();
    gl.getProgramParameter = () => false;
    stub = stubCanvas(gl);
    expect(createWebglPoints(host, { onRestore: vi.fn() })).toBeNull();
    expect(host.querySelector("canvas")).toBeNull();
  });

  it("survives context loss: no draw while lost, re-upload and onRestore after", () => {
    const gl = fakeGl();
    stub = stubCanvas(gl);
    const onRestore = vi.fn();
    const r = createWebglPoints(host, { onRestore });
    r?.resize(100, 100, 1);
    r?.setData(new Float32Array([0, 0]), new Uint8Array(4));
    const canvas = host.querySelector("canvas") as HTMLCanvasElement;
    const lost = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    const before = calls(gl).drawArrays?.mock.calls.length ?? 0;
    r?.draw(view);
    expect(calls(gl).drawArrays?.mock.calls.length ?? 0).toBe(before);
    const uploads = calls(gl).bufferData?.mock.calls.length ?? 0;
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(calls(gl).bufferData?.mock.calls.length).toBe(uploads + 2);
    expect(onRestore).toHaveBeenCalledTimes(1);
    r?.draw(view);
    expect(calls(gl).drawArrays?.mock.calls.length).toBe(before + 1);
  });

  it("destroy frees the GL objects, ignores later events and removes the canvas", () => {
    const gl = fakeGl();
    stub = stubCanvas(gl);
    const onRestore = vi.fn();
    const r = createWebglPoints(host, { onRestore });
    const canvas = host.querySelector("canvas") as HTMLCanvasElement;
    r?.destroy();
    expect(calls(gl).deleteBuffer).toHaveBeenCalledTimes(2);
    expect(calls(gl).deleteProgram).toHaveBeenCalledTimes(1);
    expect((gl.lose as { loseContext: ReturnType<typeof vi.fn> }).loseContext).toHaveBeenCalled();
    expect(host.querySelector("canvas")).toBeNull();
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(onRestore).not.toHaveBeenCalled();
    r?.draw(view);
    expect(calls(gl).drawArrays).toBeUndefined();
  });
});

describe("Canvas2D fallback", () => {
  it("is chosen when WebGL2 is missing", () => {
    stub = stubCanvas(null);
    const r = createPointsRenderer(host, { onRestore: vi.fn() });
    expect(r?.kind).toBe("canvas2d");
    r?.resize(10, 10, 1);
    r?.setData(new Float32Array([0, 0]), new Uint8Array([9, 8, 7, 255]));
    r?.draw(view);
    expect(stub.ctx2d.putImageData).toHaveBeenCalledTimes(1);
    r?.destroy();
    expect(host.querySelector("canvas")).toBeNull();
  });

  it("is null when there is no 2D context either", () => {
    stub = stubCanvas(null);
    stub.ctx2d.putImageData.mockClear();
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(createCanvasPoints(host)).toBeNull();
    expect(createPointsRenderer(host, { onRestore: vi.fn() })).toBeNull();
    spy.mockRestore();
  });

  it("decimates to the budget and draws only visible points, bright on top of dimmed", () => {
    const n = 1000;
    const pos = new Float32Array(2 * n);
    const rgba = new Uint8Array(4 * n);
    for (let i = 0; i < n; i++) {
      pos[2 * i] = (i % 40) - 20;
      pos[2 * i + 1] = Math.floor(i / 40) - 12;
      rgba.set([200, 10, 10, 255], 4 * i);
    }
    const out = new Uint8ClampedArray(100 * 100 * 4);
    expect(rasterPoints(pos, rgba, { cx: 0, cy: 0, scale: 2 }, 100, 100, 1, out, 10_000)).toBe(1);
    expect(out.some((v) => v !== 0)).toBe(true);
    const out2 = new Uint8ClampedArray(100 * 100 * 4);
    expect(rasterPoints(pos, rgba, { cx: 0, cy: 0, scale: 2 }, 100, 100, 1, out2, 100)).toBeGreaterThan(1);
    const far = new Uint8ClampedArray(100 * 100 * 4);
    rasterPoints(pos, rgba, { cx: 1e6, cy: 0, scale: 2 }, 100, 100, 1, far);
    expect(far.every((v) => v === 0)).toBe(true);
    // a dimmed and a bright point on the same pixel: the bright one wins whatever the order
    const two = new Uint8ClampedArray(10 * 10 * 4);
    rasterPoints(new Float32Array([0, 0, 0, 0]), new Uint8Array([1, 1, 1, 255, 2, 2, 2, 56]), { cx: 0, cy: 0, scale: 1 }, 10, 10, 1, two);
    expect(Array.from(two.slice(4 * (5 * 10 + 5), 4 * (5 * 10 + 5) + 4))).toEqual([1, 1, 1, 255]);
  });
});

describe("point outline (docs/design/ask.md §4.3: P = 0 stays visible)", () => {
  const OUTLINE = [71, 85, 105, 170] as const; // the test's stand-in for --color-text-muted
  const px = (out: Uint8ClampedArray, w: number, x: number, y: number): number[] => Array.from(out.slice(4 * (y * w + x), 4 * (y * w + x) + 4));

  it("WebGL2 draws a backdrop pass (larger discs in the outline colour) before the points, and none without it", () => {
    const gl = fakeGl();
    stub = stubCanvas(gl);
    const r = createWebglPoints(host, { onRestore: vi.fn() });
    r?.resize(100, 100, 2);
    r?.setData(new Float32Array([0, 0, 1, 1]), new Uint8Array(8));
    r?.draw(view);
    expect(calls(gl).drawArrays).toHaveBeenCalledTimes(1);
    expect(calls(gl).uniform4f).toBeUndefined();
    r?.setOutline?.(OUTLINE);
    r?.draw(view);
    expect(calls(gl).drawArrays).toHaveBeenCalledTimes(3);
    expect(calls(gl).uniform4f).toHaveBeenCalledWith(undefined, 71 / 255, 85 / 255, 105 / 255, 170 / 255);
    // sizes in device pixels: (4 + 2 * 1) * 2 for the backdrop, then 4 * 2 for the points
    const sizes = calls(gl).uniform1f?.mock.calls.map((c) => c[1]);
    expect(sizes).toEqual([0, 8, 1, 12, 0, 8]);
    r?.setOutline?.(null);
    r?.draw(view);
    expect(calls(gl).drawArrays).toHaveBeenCalledTimes(4);
  });

  it("Canvas2D: a ring of outline pixels around each point, dimmed with a dimmed point, none for a hidden point", () => {
    const w = 20;
    // three points 6 m apart: bright, dimmed (alpha 36), hidden (alpha 0, a not-inverted ring)
    const pos = new Float32Array([-6, 0, 0, 0, 6, 0]);
    const rgba = new Uint8Array([255, 255, 255, 255, 255, 255, 255, 36, 9, 9, 9, 0]);
    const out = new Uint8ClampedArray(w * w * 4);
    rasterPoints(pos, rgba, { cx: 0, cy: 0, scale: 1 }, w, w, 1, out, 1000, OUTLINE);
    // size 3 at dpr 1, half 1: the bright point covers x 3..5 at y 9..11; its outline is x 2 and x 6
    expect(px(out, w, 4, 10)).toEqual([255, 255, 255, 255]);
    expect(px(out, w, 2, 10)).toEqual([71, 85, 105, 170]);
    expect(px(out, w, 6, 10)).toEqual([71, 85, 105, 170]);
    expect(px(out, w, 4, 8)).toEqual([71, 85, 105, 170]);
    // the dimmed point's outline is dimmed with it: 170 * 36 / 255
    expect(px(out, w, 8, 10)).toEqual([71, 85, 105, Math.round((170 * 36) / 255)]);
    expect(px(out, w, 10, 10)).toEqual([255, 255, 255, 36]);
    // nothing at all around the hidden point
    expect(px(out, w, 16, 10)).toEqual([0, 0, 0, 0]);
    expect(px(out, w, 14, 10)).toEqual([0, 0, 0, 0]);
    // without an outline the same points leave those pixels empty
    const plain = new Uint8ClampedArray(w * w * 4);
    rasterPoints(pos, rgba, { cx: 0, cy: 0, scale: 1 }, w, w, 1, plain, 1000);
    expect(px(plain, w, 2, 10)).toEqual([0, 0, 0, 0]);
    expect(px(plain, w, 4, 10)).toEqual([255, 255, 255, 255]);
  });

  it("the Canvas2D renderer passes its outline to the raster", () => {
    stub = stubCanvas(null);
    const r = createCanvasPoints(host);
    r?.resize(10, 10, 1);
    r?.setData(new Float32Array([0, 0]), new Uint8Array([255, 255, 255, 255]));
    r?.setOutline?.(OUTLINE);
    r?.draw(view);
    const image = stub.ctx2d.images.at(-1);
    // the point covers x 4..6 at y 4..6; x 3 is outline
    expect(Array.from(image?.data.slice(4 * (5 * 10 + 3), 4 * (5 * 10 + 3) + 4) ?? [])).toEqual([71, 85, 105, 170]);
  });
});
