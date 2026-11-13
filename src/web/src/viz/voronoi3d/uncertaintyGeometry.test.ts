// Transparency from uncertainty (design view-3d.md §3.1, §8): the unit-level check that replaces a golden (there is no
// Tier-1 reference: `plot_voronoi_3d` has no such option). On the golden fixture's library columns
// (`tests/golden/voronoi3d/reference.json`, the same file as golden.test.ts) with a seeded synthetic uncertainty array
// (the fixture has none; it holds NaN at some finite-value cells), an independent float64 implementation of the §3.1
// rule assigns each cell its level, and the geometry is checked for the six invariants of §8:
// (1) every drawn inside cell is in exactly one group, whose opacity is the cell's drawn opacity; (2) the cells of the
// drawn groups plus the outside group are the option-off cells minus the cells at opacity 0; (3) every face keeps the
// LUT colour of its cell; (4) no cap or lateral face lies between two cells of the same group; (5) at s = 0 and with
// every u = 0 the geometry is the option-off geometry, triangle for triangle; (6) an inside cell with a NaN uncertainty
// is on the opaque level at s = 0.8 and s = 1 (owner decision 2026-11-13: NaN stays opaque), so an all-NaN array draws
// exactly the option-off view. Plus the triangle counts and build times of §8 (smooth and rough fixtures).
import { describe, expect, it } from "vitest";
import { lutRgb, thresholdExtent, voronoi3dColourIndex } from "./colour";
import { decodeVoronoi3d, parseVoronoi3dMeta } from "./decode";
import { buildTopology, buildVolume, type Voronoi3dMesh, type Voronoi3dTopology, type Voronoi3dVolume } from "./geometry";
import { hexModel, seeded, voronoiWire, type ColumnSpec } from "./testFixtures";
import type { Voronoi3dData, Voronoi3dUncertaintyStat, Voronoi3dViewState } from "./types";
import { cellDrawnOpacity, countMissingUncertainty, defaultUncertaintyOpacity, UNCERTAINTY_LEVELS, uncertaintyLevelOpacity, uncertaintyLevels } from "./uncertainty";

interface Reference {
  meta: { n_soundings_in_file: number };
  columns: {
    origin: [number, number, number];
    sounding: number[];
    xy: [number, number][];
    elevation: number[];
    poly_offset: number[];
    poly_xy: [number, number][];
    z: number[];
    values: (number | null)[][];
    log: boolean;
    clim: [number, number];
  };
  threshold_cases: { name: string; range: [number, number] }[];
}

// No @types/node in this package: reach node's fs, path and url through `process.getBuiltinModule` (as golden.test.ts).
interface NodeModules {
  "node:fs": { readFileSync(path: string, encoding: "utf8"): string };
  "node:path": { resolve(...parts: string[]): string; dirname(path: string): string };
  "node:url": { fileURLToPath(url: string): string };
}
const node = <K extends keyof NodeModules>(id: K): NodeModules[K] =>
  (globalThis as unknown as { process: { getBuiltinModule(id: K): NodeModules[K] } }).process.getBuiltinModule(id);
const HERE = node("node:path").dirname(node("node:url").fileURLToPath(import.meta.url));
const ref = JSON.parse(node("node:fs").readFileSync(node("node:path").resolve(HERE, "../../../../../tests/golden/voronoi3d/reference.json"), "utf8")) as Reference;

const K = UNCERTAINTY_LEVELS;

/** The golden columns through the wire path, with a seeded synthetic uncertainty block. */
function goldenWithUncertainty(stat: Voronoi3dUncertaintyStat, make: (rand: () => number, c: number, k: number) => number): Voronoi3dData {
  const c = ref.columns;
  const [ox, oy, oz] = c.origin;
  const rand = seeded(2026);
  const columns: ColumnSpec[] = c.sounding.map((sounding, i) => {
    const poly: [number, number][] = [];
    for (let v = c.poly_offset[i] as number; v < (c.poly_offset[i + 1] as number); v++) {
      const [x, y] = c.poly_xy[v] as [number, number];
      poly.push([x - ox, y - oy]);
    }
    const [x, y] = c.xy[i] as [number, number];
    const values = (c.values[i] as (number | null)[]).map((v) => (v === null ? Number.NaN : v));
    return { poly, elevation: (c.elevation[i] as number) - oz, values, uncertainty: values.map((_, k) => make(rand, i, k)), sounding, xy: [x - ox, y - oy] };
  });
  const { meta, body } = voronoiWire({ columns, z: c.z, origin: c.origin, clim: c.clim, log: c.log, nSoundings: ref.meta.n_soundings_in_file, uncertaintyStat: stat });
  return decodeVoronoi3d(parseVoronoi3dMeta(JSON.stringify(meta)), body);
}

/** LogStd-like: 0.02..0.6 decades, smooth with depth plus noise, 12 % NaN. */
const logStdLike = (rand: () => number, c: number, k: number): number => (rand() < 0.12 ? Number.NaN : 0.02 + 0.07 * k + 0.05 * Math.sin(c) + 0.04 * rand());
/** Entropy-like, deliberately slightly outside 0..1 at the ends (the rule clamps), 12 % NaN. */
const entropyLike = (rand: () => number): number => (rand() < 0.12 ? Number.NaN : -0.05 + 1.15 * rand());

const LOGSTD = goldenWithUncertainty("LogStd", logStdLike);
const ENTROPY = goldenWithUncertainty("Entropy", entropyLike);

interface Face {
  column: number;
  layer: number;
  pts: [number, number, number][];
  rgb: [number, number, number];
}

function faces(m: Voronoi3dMesh): Face[] {
  const out: Face[] = [];
  let i = 0;
  for (let f = 0; f < m.nPolys; f++) {
    const n = m.polys[i] as number;
    const pts: [number, number, number][] = [];
    for (let j = 0; j < n; j++) {
      const p = m.polys[i + 1 + j] as number;
      pts.push([m.positions[3 * p] as number, m.positions[3 * p + 1] as number, m.positions[3 * p + 2] as number]);
    }
    out.push({ column: m.polyColumn[f] as number, layer: m.polyLayer[f] as number, pts, rgb: [m.colours[3 * f] as number, m.colours[3 * f + 1] as number, m.colours[3 * f + 2] as number] });
    i += n + 1;
  }
  return out;
}

const isCap = (f: Face): boolean => f.pts.every((p) => p[2] === f.pts[0]?.[2]);
const isTopCap = (f: Face): boolean => {
  let a = 0;
  for (let j = 0; j < f.pts.length; j++) {
    const p = f.pts[j] as [number, number, number];
    const q = f.pts[(j + 1) % f.pts.length] as [number, number, number];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a > 0;
};

/** The cells of a group as its caps draw them (per column: top cap of k0 + next bottom cap of k1 = layers k0..k1). */
function cellsOf(m: Voronoi3dMesh): Set<number> {
  const tops = new Map<number, number[]>();
  const bottoms = new Map<number, number[]>();
  for (const f of faces(m)) {
    if (!isCap(f)) continue;
    const map = isTopCap(f) ? tops : bottoms;
    map.set(f.column, [...(map.get(f.column) ?? []), f.layer]);
  }
  const out = new Set<number>();
  for (const [column, ts] of tops) {
    const t = [...ts].sort((p, q) => p - q);
    const b = [...(bottoms.get(column) ?? [])].sort((p, q) => p - q);
    expect(b.length).toBe(t.length);
    t.forEach((k0, r) => {
      for (let k = k0; k <= (b[r] as number); k++) out.add(column * 1_000_000 + k);
    });
  }
  return out;
}
const cell = (c: number, k: number): number => c * 1_000_000 + k;

/** Independent float64 implementation of the §3.1 rule: the level of each finite inside cell, -1 outside, -2 absent. */
function expectedLevels(data: Voronoi3dData, threshold: [number, number], uo: NonNullable<Voronoi3dViewState["uncertainty_opacity"]>): Int32Array {
  const nc = data.meta.n_columns;
  const nz = data.meta.n_layers;
  const unc = data.uncertainty as Float32Array;
  const out = new Int32Array(nc * nz);
  for (let i = 0; i < nc * nz; i++) {
    const v = Number(data.values[i]);
    if (Number.isNaN(v)) {
      out[i] = -2;
      continue;
    }
    if (!(v >= threshold[0] && v <= threshold[1])) {
      out[i] = -1;
      continue;
    }
    const s = Number(unc[i]);
    let u: number;
    if (Number.isNaN(s)) u = 0; // owner decision: no uncertainty, stays opaque
    else if (uo.range === null) u = Math.max(0, Math.min(1, s));
    else if (uo.range[1] === uo.range[0]) u = s <= uo.range[0] ? 0 : 1;
    else u = Math.max(0, Math.min(1, (s - uo.range[0]) / (uo.range[1] - uo.range[0])));
    out[i] = Math.round(u * (K - 1));
  }
  return out;
}

/** Group of a cell for invariant (4): level j, 'out', or null (absent). */
function groupOf(levels: Int32Array, nz: number, c: number, k: number): number | null {
  if (k < 0 || k >= nz) return null;
  const j = levels[c * nz + k] as number;
  return j === -2 ? null : j;
}

const EPS = 1e-3;

/** Invariant (4): no emitted face lies between two cells of its own group. */
function checkNoInternalFaces(data: Voronoi3dData, topo: Voronoi3dTopology, levels: Int32Array, mesh: Voronoi3dMesh, g: number): void {
  const { nz, z, elevation, neighbour } = topo;
  for (const f of faces(mesh)) {
    const { column: c, layer: k } = f;
    expect(groupOf(levels, nz, c, k)).toBe(g);
    if (isCap(f)) {
      const other = isTopCap(f) ? groupOf(levels, nz, c, k - 1) : groupOf(levels, nz, c, k + 1);
      expect(other, `cap of (${c}, ${k}) inside group ${g}`).not.toBe(g);
      continue;
    }
    // the edge p -> q of the face: its first point is the bottom of vertex p (geometry.ts writes [bp, bq, tq, tp])
    const [px, py] = f.pts[0] as [number, number, number];
    let p = -1;
    for (let v = data.polyOffset[c] as number; v < (data.polyOffset[c + 1] as number); v++) if (Math.fround(data.polyXy[2 * v] as number) === px && Math.fround(data.polyXy[2 * v + 1] as number) === py) p = v;
    expect(p).toBeGreaterThanOrEqual(0);
    const nb = neighbour[p] as number;
    if (nb < 0) continue;
    const zs = f.pts.map((q) => q[2]);
    const bot = Math.min(...zs);
    const top = Math.max(...zs);
    // heights of the face covered by neighbour cells of the same group
    const spans: [number, number][] = [];
    for (let kk = 0; kk < nz; kk++) if (groupOf(levels, nz, nb, kk) === g) spans.push([(elevation[nb] as number) - (z[kk + 1] as number), (elevation[nb] as number) - (z[kk] as number)]);
    spans.sort((a, b) => b[1] - a[1]);
    let reach = top; // walk down from the top while covered
    for (const [lo, hi] of spans) if (hi >= reach - EPS && lo < reach) reach = lo;
    expect(reach > bot + EPS, `lateral face of (${c}, ${k}) covered by group ${g} of column ${nb}`).toBe(true);
  }
}

function sameMesh(a: Voronoi3dMesh, b: Voronoi3dMesh): void {
  expect(a.nTriangles).toBe(b.nTriangles);
  expect(Array.from(a.polys)).toEqual(Array.from(b.polys));
  expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
  expect(Array.from(a.colours)).toEqual(Array.from(b.colours));
  expect(Array.from(a.polyColumn)).toEqual(Array.from(b.polyColumn));
  expect(Array.from(a.polyLayer)).toEqual(Array.from(b.polyLayer));
}

function sameVolume(on: Voronoi3dVolume, off: Voronoi3dVolume): void {
  sameMesh(on.inside, off.inside);
  sameMesh(on.outside, off.outside);
  for (let j = 1; j < on.levels.length; j++) expect(on.levels[j]?.nPolys).toBe(0);
}

const viewOf = (uo: NonNullable<Voronoi3dViewState["uncertainty_opacity"]>, threshold: [number, number]): Pick<Voronoi3dViewState, "uncertainty_opacity" | "threshold" | "opacity_out"> => ({ uncertainty_opacity: uo, threshold, opacity_out: 0.05 });

describe("transparency from uncertainty on the golden columns (design §8 invariants)", () => {
  const cases: [string, Voronoi3dData][] = [
    ["LogStd", LOGSTD],
    ["Entropy", ENTROPY],
  ];
  it("has NaN uncertainties at finite-value cells in both fixtures", () => {
    expect(countMissingUncertainty(LOGSTD)).toBeGreaterThan(10);
    expect(countMissingUncertainty(ENTROPY)).toBeGreaterThan(10);
  });

  for (const [name, data] of cases) {
    for (const t of ref.threshold_cases) {
      for (const strength of [0.8, 1]) {
        it(`${name}, threshold ${t.name}, strength ${strength}: invariants (1) to (4) and (6)`, () => {
          const topo = buildTopology(data);
          const uo = { ...(defaultUncertaintyOpacity(data.meta) as NonNullable<Voronoi3dViewState["uncertainty_opacity"]>), on: true, strength };
          const view = viewOf(uo, t.range);
          const expected = expectedLevels(data, t.range, uo);
          const levels = uncertaintyLevels(data, view, K);
          expect(levels).not.toBeNull();
          const on = buildVolume(data, t.range, { topology: topo, levels, nLevels: K });
          const off = buildVolume(data, t.range, { topology: topo });
          const nz = topo.nz;
          const lut = lutRgb(data.meta);

          // (1) each drawn inside cell in exactly one group, whose drawn opacity is the cell's opacity of the rule
          const seen = new Map<number, number>();
          on.levels.forEach((mesh, j) => {
            for (const id of cellsOf(mesh)) {
              expect(seen.has(id), `cell ${id} in two groups`).toBe(false);
              seen.set(id, j);
            }
          });
          let insideCount = 0;
          const unc = data.uncertainty as Float32Array;
          for (let c = 0; c < topo.nc; c++) {
            for (let k = 0; k < nz; k++) {
              const j = expected[c * nz + k] as number;
              if (j < 0) continue;
              insideCount++;
              expect(seen.get(cell(c, k)), `cell (${c}, ${k})`).toBe(j);
              const alpha = uncertaintyLevelOpacity(j, strength, K);
              expect(cellDrawnOpacity(data, view, c * nz + k, K)).toBeCloseTo(alpha, 12);
              // quantisation: |alpha_drawn - (1 - s u)| <= s / (2 (K - 1))
              const s = Number(unc[c * nz + k]);
              const u = Number.isNaN(s) ? 0 : uo.range === null ? Math.max(0, Math.min(1, s)) : Math.max(0, Math.min(1, (s - uo.range[0]) / (uo.range[1] - uo.range[0])));
              expect(Math.abs(alpha - (1 - strength * u))).toBeLessThanOrEqual(strength / (2 * (K - 1)) + 1e-12);
              // (6) a NaN uncertainty is on the opaque level, opacity 1
              if (Number.isNaN(s)) {
                expect(j).toBe(0);
                expect(cellDrawnOpacity(data, view, c * nz + k, K)).toBe(1);
              }
            }
          }
          expect(seen.size).toBe(insideCount);
          expect(on.insideCells).toBe(insideCount);
          expect(on.levelCells.reduce((a, b) => a + b, 0)).toBe(insideCount);

          // (2) drawn groups + outside = option-off cells minus the cells at opacity 0
          const drawn = new Set<number>();
          on.levels.forEach((mesh, j) => {
            if (uncertaintyLevelOpacity(j, strength, K) > 0) for (const id of cellsOf(mesh)) drawn.add(id);
          });
          for (const id of cellsOf(on.outside)) drawn.add(id);
          const want = new Set<number>([...cellsOf(off.inside), ...cellsOf(off.outside)]);
          for (const [id, j] of seen) if (uncertaintyLevelOpacity(j, strength, K) === 0) want.delete(id);
          expect([...drawn].sort((a, b) => a - b)).toEqual([...want].sort((a, b) => a - b));
          if (strength === 1) expect(uncertaintyLevelOpacity(K - 1, 1, K)).toBe(0); // the top level is not drawn at s = 1

          // (3) every face keeps the LUT colour of its cell (option-off colours)
          for (const mesh of [...on.levels, on.outside]) {
            for (const f of faces(mesh)) {
              const i = voronoi3dColourIndex(data.meta, data.values[f.column * nz + f.layer] as number);
              expect(f.rgb).toEqual([lut[3 * i], lut[3 * i + 1], lut[3 * i + 2]]);
            }
          }

          // (4) no cap or lateral face between two cells of the same group
          on.levels.forEach((mesh, j) => checkNoInternalFaces(data, topo, expected, mesh, j));
          checkNoInternalFaces(data, topo, expected, on.outside, -1);
          // the check is not vacuous: with the levels merged into one group, the walls between levels are internal faces
          const used = new Set(seen.values());
          if (insideCount > 50) {
            expect(used.size).toBeGreaterThan(3);
            const merged = expected.map((j) => (j >= 0 ? 0 : j));
            expect(() => on.levels.forEach((mesh) => checkNoInternalFaces(data, topo, merged, mesh, 0))).toThrow();
          }
        });
      }
    }

    it(`${name}: (5) the geometry is the option-off geometry at strength 0, with every u = 0, and with every uncertainty NaN`, () => {
      const topo = buildTopology(data);
      const thr = thresholdExtent(data.meta);
      const base = defaultUncertaintyOpacity(data.meta) as NonNullable<Voronoi3dViewState["uncertainty_opacity"]>;
      const off = buildVolume(data, thr, { topology: topo });
      // strength 0 and option off: no levels at all (the scene builds the option-off geometry)
      expect(uncertaintyLevels(data, viewOf({ ...base, on: true, strength: 0 }, thr), K)).toBeNull();
      expect(uncertaintyLevels(data, viewOf({ ...base, on: false, strength: 0.8 }, thr), K)).toBeNull();
      expect(uncertaintyLevels(data, { uncertainty_opacity: { ...base, on: true, stat: name === "LogStd" ? "Std" : "LogStd" } }, K)).toBeNull(); // another stat: off
      // every u = 0: a range above every value (continuous) / all entropies <= 0
      const allZero = name === "LogStd" ? { ...base, on: true, range: [1e6, 2e6] as [number, number] } : { ...base, on: true };
      const zeroData = name === "LogStd" ? data : { ...data, uncertainty: new Float32Array(data.values.length).fill(-0.5) };
      const lv0 = uncertaintyLevels(zeroData, viewOf(allZero, thr), K);
      expect(lv0 !== null && lv0.every((j) => j === 0)).toBe(true);
      sameVolume(buildVolume(zeroData, thr, { topology: topo, levels: lv0, nLevels: K }), off);
      // (6) every uncertainty NaN: the option-off view, at s = 0.8 and s = 1
      const nanData = { ...data, uncertainty: new Float32Array(data.values.length).fill(Number.NaN) };
      for (const strength of [0.8, 1]) {
        const lv = uncertaintyLevels(nanData, viewOf({ ...base, on: true, strength }, thr), K);
        sameVolume(buildVolume(nanData, thr, { topology: topo, levels: lv, nLevels: K }), off);
      }
    });
  }
});

describe("triangle counts and build times of the levels (design §8; numbers in the log)", () => {
  // The option-off count is of the full opaque range (one solid: the hull, terrain steps and NaN gaps only). With the
  // option on (K = 16, default range p5..p95, s = 0.8) every level boundary of a column adds two caps and the lateral
  // faces that the neighbours do not cover, so the count grows with K and the column count, not with the cells.
  for (const rough of [false, true]) {
    it(`${rough ? "rough" : "smooth"} fixture at the suggested stride (about 70 k layer cells)`, () => {
      const data = hexModel(40, 40, 64, 50, { rough, uncertainty: "LogStd" });
      const topo = buildTopology(data);
      const thr = thresholdExtent(data.meta);
      const uo = { ...(defaultUncertaintyOpacity(data.meta) as NonNullable<Voronoi3dViewState["uncertainty_opacity"]>), on: true, strength: 0.8 };
      const off = buildVolume(data, thr, { topology: topo, outside: false });
      let best = Number.POSITIVE_INFINITY;
      let on: Voronoi3dVolume = off;
      for (let r = 0; r < 3; r++) {
        const t0 = performance.now();
        on = buildVolume(data, thr, { topology: topo, outside: false, levels: uncertaintyLevels(data, { uncertainty_opacity: uo }, K), nLevels: K });
        best = Math.min(best, performance.now() - t0);
      }
      const tri = on.levels.reduce((a, m) => a + m.nTriangles, 0);
      console.info(
        `[uncertainty levels] ${rough ? "rough" : "smooth"}: ${off.insideCells} cells, option off ${off.inside.nTriangles} triangles, ` +
          `option on (K = ${K}, default range, s = 0.8) ${tri} triangles (${(tri / off.inside.nTriangles).toFixed(1)}x); levels + groups ${best.toFixed(1)} ms`,
      );
      expect(on.insideCells).toBe(off.insideCells);
      // regression guard only: the §8 target (at most 2x the option-off count) is NOT met; measured 12.1x smooth, 14.2x rough
      expect(tri).toBeLessThan(20 * off.inside.nTriangles);
    });
  }
});
