import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArrayError, decodeSounding, fetchSection, mapUrl, parseMapMeta, parseSectionMeta, parseSoundingMeta, sectionUrl } from "./arrays";
import { ClassLegend } from "./ClassLegend";
import { Colorbar } from "./Colorbar";
import { categoricalIndex, classOf, colourOf, colourPoints, describeValue, lutToRgba, hexOf } from "./lut";
import { MapView } from "./MapView";
import { sectionIndices } from "./SectionView";
import { clear } from "./selection";
import { readTokens } from "./tokens";
import { CLASSES, CLASS_LUT, hexColour, arrayResponse, makeMap, makeSection, makeSounding, mapMetaJson, sectionBody, sectionMetaJson, soundingParts, stubCanvas, stubSize, type CanvasStub, type SoundingSpec } from "./testUtils";

const CLIM: [number, number] = [0.5, 8.5];

describe("categorical colour lookup", () => {
  it("follows lut[clamp(floor((v - lo) / (hi - lo) * n), 0, n - 1)] (golden values of the real example)", () => {
    const hex = (v: number): string => {
      const i = categoricalIndex(v, CLIM[0], CLIM[1], CLASS_LUT.length);
      return CLASS_LUT[i] as string;
    };
    expect(hex(1)).toBe(hexColour(0x000000));
    expect(hex(3)).toBe(hexColour(0xc8af00));
    expect(hex(8)).toBe(hexColour(0x51ffff));
    for (let id = 1; id <= 8; id++) expect(hex(id)).toBe(CLASS_LUT[id - 1]); // ids 1..n: lut[v - 1]
  });

  it("clamps outside the range, treats NaN as no data and never interpolates", () => {
    expect(categoricalIndex(0.5, 0.5, 8.5, 8)).toBe(0);
    expect(categoricalIndex(8.5, 0.5, 8.5, 8)).toBe(7);
    expect(categoricalIndex(-3, 0.5, 8.5, 8)).toBe(0);
    expect(categoricalIndex(99, 0.5, 8.5, 8)).toBe(7);
    expect(categoricalIndex(Number.POSITIVE_INFINITY, 0.5, 8.5, 8)).toBe(7);
    expect(categoricalIndex(Number.NEGATIVE_INFINITY, 0.5, 8.5, 8)).toBe(0);
    expect(categoricalIndex(Number.NaN, 0.5, 8.5, 8)).toBe(-1);
    const rgba = lutToRgba(CLASS_LUT, true);
    const palette = new Set(CLASS_LUT);
    const scale = { clim: CLIM, log: false, rgba, categorical: true };
    for (let v = -1; v < 10; v += 0.137) {
      const c = colourOf(v, scale, [9, 9, 9]);
      expect(palette.has(`#${[c[0], c[1], c[2]].map((b) => b.toString(16).padStart(2, "0")).join("")}`)).toBe(true);
    }
  });

  it("non-contiguous ids go through the formula, not lut[id - 1]", () => {
    // ids 1, 2 and 9 with a 3-colour ListedColormap over [0.5, 9.5]
    const idx = (v: number): number => categoricalIndex(v, 0.5, 9.5, 3);
    expect([idx(1), idx(2), idx(9)]).toEqual([0, 0, 2]);
  });

  it("accepts 1..256 colours for a categorical lut only", () => {
    expect(lutToRgba(CLASS_LUT, true)).toHaveLength(32);
    expect(() => lutToRgba(CLASS_LUT)).toThrow();
    expect(() => lutToRgba([], true)).toThrow();
    expect(() => lutToRgba(Array.from({ length: 257 }, () => hexColour(0x000000)), true)).toThrow();
  });

  it("colours map points and section cells with it, NaN as no data", () => {
    const rgba = lutToRgba(CLASS_LUT, true);
    const out = new Uint8Array(12);
    colourPoints(new Float32Array([1, 3, Number.NaN]), new Float32Array([1, 1, 1]), { clim: CLIM, log: false, rgba, categorical: true }, readTokens(), null, out);
    expect(hexOf(out, 0)).toBe(hexColour(0x000000));
    expect(hexOf(out, 1)).toBe(hexColour(0xc8af00));
    expect(Array.from(out.slice(8, 12))).toEqual([128, 128, 128, 255]);
    const section = makeSection({ distance: [0, 1], soundingIndex: [5, 6], values: [[1, 8], [3, Number.NaN]], classes: CLASSES, clim: CLIM, z: [1, 2] });
    expect(Array.from(sectionIndices(section))).toEqual([0, 7, 2, 0xffff]);
  });

  it("describes a class value by id and name", () => {
    expect(classOf(CLASSES, 3)?.name).toBe("Till");
    expect(classOf(CLASSES, 3.5)).toBeUndefined();
    const meta = { kind: "categorical" as const, classes: CLASSES };
    expect(describeValue(meta, 3, String)).toBe("class 3 (Till)");
    expect(describeValue(meta, 42, String)).toBe("class 42");
    expect(describeValue({ kind: "continuous", classes: null }, 3.25, String)).toBe("3.25");
  });
});

describe("categorical metas", () => {
  const MAP = { x: [1, 2], y: [1, 2], value: [1, 3], line: [1, 1], classes: CLASSES, clim: CLIM };
  const mapH = (patch: Record<string, unknown>): string => JSON.stringify({ ...mapMetaJson(MAP), ...patch });
  const SEC = { distance: [0, 1], soundingIndex: [1, 2], values: [[1], [3]], classes: CLASSES, clim: CLIM, z: [1] };

  it("accepts classes, an n-entry lut and ids that are not contiguous", () => {
    const m = parseMapMeta(mapH({}));
    expect(m.kind).toBe("categorical");
    expect(m.classes).toHaveLength(8);
    expect(m.lut).toHaveLength(8);
    const sparse = [
      { id: 1, name: "a", colour: hexColour(0x000000) },
      { id: 9, name: "b", colour: hexColour(0xffffff) },
    ];
    expect(parseMapMeta(mapH({ classes: sparse, lut: [hexColour(0x000000), hexColour(0xffffff)], clim: [0.5, 9.5] })).classes?.map((c) => c.id)).toEqual([1, 9]);
    expect(parseSectionMeta(JSON.stringify(sectionMetaJson(SEC))).classes).toHaveLength(8);
    const old = mapMetaJson({ x: [1], y: [1], value: [1], line: [1] });
    delete old.kind;
    delete old.classes;
    expect(parseMapMeta(JSON.stringify(old)).kind).toBe("continuous"); // a response without kind is a continuous one
  });

  it("strips control characters from names", () => {
    const m = parseMapMeta(mapH({ classes: [{ id: 1, name: "Till\u0000\n<b>x</b>", colour: hexColour(0x000000) }], lut: [hexColour(0x000000)] }));
    expect(m.classes?.[0]?.name).toBe("Till  <b>x</b>"); // kept as text; React never renders it as markup
  });

  const one = { id: 1, name: "a", colour: hexColour(0x000000) };
  const hostile: [string, Record<string, unknown>][] = [
    ["categorical without classes", { classes: null }],
    ["classes missing", { classes: undefined }],
    ["classes not a list", { classes: { id: 1 } }],
    ["no classes at all", { classes: [], lut: [hexColour(0x000000)] }],
    ["257 classes", { classes: Array.from({ length: 257 }, (_, i) => ({ id: i, name: "n", colour: hexColour(0x000000) })), lut: [hexColour(0x000000)] }],
    ["class not an object", { classes: [3], lut: [hexColour(0x000000)] }],
    ["fractional id", { classes: [{ ...one, id: 1.5 }], lut: [hexColour(0x000000)] }],
    ["string id", { classes: [{ ...one, id: "1" }], lut: [hexColour(0x000000)] }],
    ["null id", { classes: [{ ...one, id: null }], lut: [hexColour(0x000000)] }],
    ["huge id", { classes: [{ ...one, id: 2 ** 53 }], lut: [hexColour(0x000000)] }],
    ["duplicate ids", { classes: [one, { ...one, name: "b" }], lut: [hexColour(0x000000)] }],
    ["name not a string", { classes: [{ ...one, name: 5 }], lut: [hexColour(0x000000)] }],
    ["name too long", { classes: [{ ...one, name: "x".repeat(201) }], lut: [hexColour(0x000000)] }],
    ["colour not #rrggbb", { classes: [{ ...one, colour: "red" }], lut: [hexColour(0x000000)] }],
    ["colour as css url", { classes: [{ ...one, colour: "url(x)" }], lut: [hexColour(0x000000)] }],
    ["unknown kind", { kind: "ordinal" }],
    ["continuous with classes", { kind: "continuous" }],
    ["empty lut", { lut: [] }],
    ["257 colours", { lut: Array.from({ length: 257 }, () => hexColour(0x000000)) }],
    ["bad colour in lut", { lut: [hexColour(0x000000), "x"] }],
    ["log categorical", { log: true }],
    ["empty range", { clim: [3, 3] }],
  ];
  it.each(hostile)("rejects a categorical map meta: %s", (_n, patch) => {
    expect(() => parseMapMeta(mapH(patch))).toThrowError(ArrayError);
  });

  it("builds URLs with class_id and sends it from fetchSection", async () => {
    expect(mapUrl("p.h5", { model: 2, stat: "P", layer: 10, classId: 3 })).toBe("/api/project/explore/map?path=p.h5&model=2&stat=P&layer=10&class_id=3");
    expect(mapUrl("p.h5", { model: 2, stat: "Mode", layer: 10 })).not.toContain("class_id");
    expect(sectionUrl("p.h5", 140, 2, "P", 0)).toBe("/api/project/explore/section?path=p.h5&line=140&model=2&stat=P&class_id=0");
    expect(sectionUrl("p.h5", 140, 2, "Mode")).not.toContain("class_id");
    const fn = vi.fn(async () => arrayResponse(sectionMetaJson(SEC), sectionBody(SEC)));
    vi.stubGlobal("fetch", fn);
    await fetchSection("p.h5", 7, 2, "P", undefined, 3);
    expect((fn.mock.calls[0] as unknown[])[0]).toContain("&class_id=3");
    vi.unstubAllGlobals();
  });
});

describe("class legend and views", () => {
  let restoreSize: () => void;
  let stub: CanvasStub;
  beforeEach(() => {
    restoreSize = stubSize(400, 300);
    stub = stubCanvas(null);
    clear();
  });
  afterEach(() => {
    cleanup();
    restoreSize();
    stub.restore();
    clear();
    vi.restoreAllMocks();
  });

  it("lists every class with swatch, id and name instead of a gradient", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const map = makeMap({ x: [1], y: [1], value: [1], line: [1], classes: CLASSES, clim: CLIM, label: "M2 Mode, layer 10" });
    const { container } = render(<Colorbar meta={map.meta} />);
    const list = screen.getByRole("list", { name: "Classes of M2 Mode, layer 10" });
    expect(list.querySelectorAll("li")).toHaveLength(8);
    expect(screen.getByText("3 Till")).toBeTruthy();
    expect(container.querySelector("canvas")).toBeNull();
    const swatch = container.querySelectorAll(".viz-class-swatch")[2] as HTMLElement;
    expect(swatch.style.background).toMatch(/200, 175, 0|c8af00/);
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps the gradient for a continuous array", () => {
    const map = makeMap({ x: [1], y: [1], value: [1], line: [1] });
    const { container } = render(<Colorbar meta={map.meta} />);
    expect(container.querySelector("canvas")).not.toBeNull();
    render(<ClassLegend classes={CLASSES.slice(0, 2)} label="two" />);
    expect(screen.getByRole("list", { name: "two" }).querySelectorAll("li")).toHaveLength(2);
  });

  it("colours the map by class and reads the focus as `class 3 (Till)`", async () => {
    vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
    const map = makeMap({ x: [0, 100], y: [0, 100], value: [1, 3], line: [1, 1], classes: CLASSES, clim: CLIM });
    const colours: Uint8Array[] = [];
    const renderer = {
      kind: "webgl2" as const,
      setData: vi.fn(),
      setColours: vi.fn((c: Uint8Array) => colours.push(Uint8Array.from(c))),
      resize: vi.fn(),
      draw: vi.fn(),
      lastStride: () => 1,
      destroy: vi.fn(),
    };
    const { setFocus } = await import("./selection");
    render(<MapView map={map} createRenderer={() => renderer} />);
    await act(async () => undefined);
    const last = colours.at(-1) as Uint8Array;
    expect(Array.from(last.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(last.slice(4, 7))).toEqual([0xc8, 0xaf, 0x00]);
    act(() => setFocus(1, 1));
    expect(screen.getByText(/focus sounding #1 on line 1, value class 3 \(Till\)/)).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

describe("discrete sounding meta", () => {
  const C3 = CLASSES.slice(0, 3);
  const SPEC: SoundingSpec = {
    dObs: [1, 2, 3],
    dStd: [0.1, 0.2, 0.3],
    dPred: [[1, 2, 3], [1, 2, 3]],
    models: [[1, 2, 3], [2, 2, 1]],
    z: [1, 5, 15],
    classes: C3,
    mode: [1, 2, 2],
    entropy: [0.1, 0.5, 0.9],
    p: [[0.9, 0.2, 0.1], [0.1, 0.5, 0.5], [0, 0.3, 0.4]],
  };
  const parts = (spec: SoundingSpec = SPEC) => soundingParts(spec);
  const blocks = (): { name: string; offset: number; shape: number[] }[] => structuredClone(parts().meta.blocks as never);
  const hdr = (patch: Record<string, unknown>): string => JSON.stringify({ ...parts().meta, ...patch });
  const without = (...names: string[]): string => hdr({ blocks: blocks().filter((b) => !names.includes(b.name)) });

  it("decodes mode, entropy and class rows as views", () => {
    const d = makeSounding(SPEC);
    expect(d.meta.kind).toBe("categorical");
    expect(d.meta.classes?.map((c) => c.name)).toEqual(["Organic rich", "Meltwater sand", "Till"]);
    expect(Array.from(d.postMode as Float32Array)).toEqual([1, 2, 2]);
    expect(Array.from(d.postEntropy as Float32Array).map((v) => Number(v.toFixed(2)))).toEqual([0.1, 0.5, 0.9]);
    const row = d.postPRow(2);
    expect(Array.from(row).map((v) => Number(v.toFixed(2)))).toEqual([0, 0.3, 0.4]);
    expect(row.buffer).toBe((d.dObs as Float32Array).buffer);
    expect(() => d.postPRow(3)).toThrowError(RangeError);
    expect(d.postMedian).toBeNull();
    expect(d.meta.hasStats).toBe(true);
  });

  it("accepts a discrete sounding without P, and a continuous one is untouched", () => {
    const d = makeSounding({ ...SPEC, p: null });
    expect(d.postP).toBeNull();
    expect(() => d.postPRow(0)).toThrowError(RangeError);
    expect(makeSounding({ dObs: [1], median: [1], std: [1] }).meta.kind).toBe("continuous");
  });

  const hostile: [string, string][] = [
    ["mode without entropy", without("post_entropy")],
    ["entropy without mode", without("post_mode")],
    ["P without mode and entropy", without("post_mode", "post_entropy")],
    ["median block next to a categorical model", hdr({ blocks: [...blocks(), { name: "post_median", offset: 1e5, shape: [3] }] })],
    ["log block next to a categorical model", hdr({ blocks: [...blocks(), { name: "post_logmean", offset: 1e5, shape: [3] }], has_log_stats: true })],
    ["discrete block in a continuous sounding", hdr({ kind: "continuous", classes: null })],
    ["categorical without classes", hdr({ classes: null })],
    ["P with the wrong number of classes", hdr({ blocks: blocks().map((b) => (b.name === "post_p" ? { ...b, shape: [2, 3] } : b)) })],
    ["P 1-d", hdr({ blocks: blocks().map((b) => (b.name === "post_p" ? { ...b, shape: [9] } : b)) })],
    ["P with the wrong width", hdr({ blocks: blocks().map((b) => (b.name === "post_p" ? { ...b, shape: [3, 4] } : b)) })],
    ["mode with the wrong width", hdr({ blocks: blocks().map((b) => (b.name === "post_mode" ? { ...b, shape: [4] } : b)) })],
    ["P overlapping the mode", hdr({ blocks: blocks().map((b) => (b.name === "post_p" ? { ...b, offset: b.offset - 20 } : b)) })],
    ["duplicate classes", hdr({ classes: [C3[0], C3[0], C3[2]] })],
  ];
  it.each(hostile)("rejects a discrete sounding meta: %s", (_n, h) => {
    expect(() => parseSoundingMeta(h)).toThrowError(ArrayError);
  });

  it("refuses a body of the wrong length", () => {
    const { meta, body } = parts();
    expect(() => decodeSounding(parseSoundingMeta(JSON.stringify(meta)), body.slice(0, body.byteLength - 4))).toThrowError(ArrayError);
  });
});
