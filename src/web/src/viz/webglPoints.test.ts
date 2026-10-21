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
