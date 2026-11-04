// Golden test of the Explore profile section against the library's profile figure (docs/design/explore-profile.md
// §9, AGENT.md rule 2). `profile_reference.json` (make_profile_reference.py, README.md beside it) holds, for one
// synthetic POST, a 3-vertex polyline, buffer 100 and gap_threshold 100:
// - the backend's answer to `POST explore/profile` (body and `X-Array-Meta`, as sent), and
// - the top panel of `ig.plot_profile(..., xaxis='x' | 'y')`, read back from its QuadMesh: the corners (`DDc`,
//   `ZZc`), the masked gap columns and, per cell, the colours the figure's colormap can give within one lut step.
// The wire rows go through the browser's own geometry (`sectionGeometry`, `cellCorners`: what `geometryOf` in
// SectionView.tsx calls) and colour lookup (`colourIndex` / `categoricalIndex` on `lutToRgba(meta.lut)`).
//
// Compared, as §9 says: the column order (= the library's ii sorted by the axis), the corners `DDc + 0.5` and `ZZc`
// for every column but the last and every boundary but the bottom one, the gap columns up to the library's extra
// column j + 1, and the colours. The excluded parts are the library bugs of §10; here they are checked against the
// design contract (§4) instead. `test_profile_reference.py` asserts that the library still has them.
//
// The wire is read by column name (`meta.columns`) and `meta.origin` is added to x / y when present, so this test
// holds for both wire layouts. Tolerances: z 1e-3 m; x / y 1e-3 m with an origin-relative wire, 0.5 m with absolute
// float32 coordinates (half a float32 ulp of a UTM northing is 0.25 m); 1e-6 m on the float64 path.
import { describe, expect, it } from "vitest";
import { cellCorners, sectionGeometry, type SectionGeometry } from "../../../src/web/src/viz/sectionLayout";
import { categoricalIndex, colourIndex, hexOf, lutToRgba } from "../../../src/web/src/viz/lut";
import reference from "./profile_reference.json";

interface Figure {
  name: string;
  model: number;
  call: string;
  xaxis: "x" | "y";
  ii: number[];
  corner_x: number[];
  corner_z: number[][];
  gap_columns: number[];
  colour_lo: (number | null)[][];
  colour_hi: (number | null)[][];
}

interface WireMeta {
  shape: [number, number];
  columns: string[];
  origin?: [number, number] | null;
  n_layers: number;
  z: number[] | null;
  clim: [number, number];
  log: boolean;
  lut: string[];
  kind?: "continuous" | "categorical";
}

interface Reference {
  meta: { gap_threshold: number };
  selection: { sounding: number[]; x: number[]; y: number[]; elevation: number[] };
  colour_tables: Record<string, string[]>;
  adapter: Record<string, { stat: string; header: string; body_b64: string }>;
  figures: Figure[];
  colour_cases: Record<string, { library: { lut: string[] } }>;
}

const ref = reference as unknown as Reference;
const GAP = ref.meta.gap_threshold;
const Z_TOL = 1e-3;

interface Wire {
  meta: WireMeta;
  n: number;
  column(name: string): Float64Array;
  value(row: number, layer: number): number;
  /** x / y tolerance of this wire layout (m). */
  xyTol: number;
}

/** The body read by column name, x / y made absolute with `meta.origin` when the wire has one. */
function decodeWire(entry: { header: string; body_b64: string }): Wire {
  const meta = JSON.parse(entry.header) as WireMeta;
  const bytes = Uint8Array.from(atob(entry.body_b64), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const [n, width] = meta.shape;
  expect(bytes.byteLength).toBe(4 * n * width);
  const at = (row: number, col: number): number => view.getFloat32(4 * (row * width + col), true);
  const origin = meta.origin ?? null;
  const shift: Record<string, number> = { x: origin?.[0] ?? 0, y: origin?.[1] ?? 0 };
  const nCols = meta.columns.length;
  expect(width - nCols).toBe(meta.n_layers);
  return {
    meta,
    n,
    column(name) {
      const c = meta.columns.indexOf(name);
      if (c < 0) throw new Error(`no column ${name}`);
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = at(i, c) + (shift[name] ?? 0);
      return out;
    },
    value: (row, layer) => at(row, nCols + layer),
    xyTol: origin === null ? 0.5 : 1e-3,
  };
}

function geometry(n: number, nLayers: number, position: ArrayLike<number>, elevation: ArrayLike<number>, z: number[] | null): SectionGeometry {
  // the same arguments `geometryOf` (SectionView.tsx) passes for a profile on the x or y axis
  return sectionGeometry({ n, nLayers, position, elevation, z, gapThreshold: GAP });
}

function expectClose(actual: number, expected: number, tol: number, what: string): void {
  if (!(Math.abs(actual - expected) <= tol)) expect.fail(`${what}: ${actual} != ${expected} (tol ${tol})`);
}

/** Corners of every interior cell against the library's (DDc + 0.5, ZZc). Returns the number of cells compared. */
function compareCorners(g: SectionGeometry, fig: Figure, xTol: number, zTol: number): number {
  const n = fig.ii.length;
  const nz = fig.corner_z.length - 1;
  const libX = (j: number): number => (fig.corner_x[j] as number) + 0.5;
  const libZ = (l: number, j: number): number => (fig.corner_z[l] as number[])[j] as number;
  let compared = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let l = 0; l < nz - 1; l++) {
      const corners = cellCorners(g, j, l);
      const expected: [number, number][] = [
        [libX(j), libZ(l, j)],
        [libX(j + 1), libZ(l, j + 1)],
        [libX(j + 1), libZ(l + 1, j + 1)],
        [libX(j), libZ(l + 1, j)],
      ];
      corners.forEach(([x, y], k) => {
        const [ex, ey] = expected[k] as [number, number];
        expectClose(x, ex, xTol, `${fig.name} cell (${j}, ${l}) corner ${k} x`);
        expectClose(y, ey, zTol, `${fig.name} cell (${j}, ${l}) corner ${k} z`);
      });
      compared++;
    }
  }
  return compared;
}

describe("Explore profile section against ig.plot_profile (tests/golden/explore_profile)", () => {
  it("the reference holds the three figures", () => {
    expect(ref.figures.map((f) => f.name)).toEqual(["M1_x", "M1_y", "M2_x"]);
  });

  for (const fig of ref.figures) {
    describe(`${fig.name}: ${fig.call}`, () => {
      const wire = decodeWire(ref.adapter[`M${fig.model}`] as { header: string; body_b64: string });
      const { meta, n } = wire;
      const sounding = wire.column("sounding_index");
      const position = wire.column(fig.xaxis);
      const elevation = wire.column("elevation");
      const g = geometry(n, meta.n_layers, position, elevation, meta.z);
      const nz = fig.corner_z.length - 1;

      it("shows the library's soundings in the library's column order", () => {
        expect(n).toBe(fig.ii.length);
        expect(g.mode).toBe("elevation");
        expect(meta.n_layers).toBe(nz);
        expect(Array.from(g.order, (row) => sounding[row])).toEqual(fig.ii);
      });

      it("has the library's corners for every column but the last and every boundary but the bottom (wire)", () => {
        expect(compareCorners(g, fig, wire.xyTol, Z_TOL)).toBe((n - 1) * (nz - 1));
      });

      it("has the library's corners from the float64 inputs (1e-6 m)", () => {
        const sel = ref.selection;
        const pos = fig.xaxis === "x" ? sel.x : sel.y;
        const g64 = geometry(sel.sounding.length, meta.n_layers, pos, sel.elevation, meta.z);
        expect(Array.from(g64.order, (row) => sel.sounding[row])).toEqual(fig.ii);
        expect(compareCorners(g64, fig, 1e-6, 1e-6)).toBe((n - 1) * (nz - 1));
      });

      it("draws the parts the library gets wrong (§10) as the design contract says (§4)", () => {
        const z = meta.z as number[];
        const L = z.length;
        const last = n - 1;
        const a = (j: number): number => (fig.corner_x[j] as number) + 0.5;
        const e = (j: number): number => (fig.corner_z[0] as number[])[j] as number; // ZZc row 0 = E_j - z_0
        // last column: w wide (median positive spacing), flat at its own elevation
        const steps = fig.ii.slice(1).map((_, j) => a(j + 1) - a(j)).filter((d) => d > 0).sort((p, q) => p - q);
        const m = steps.length >> 1;
        const w = steps.length % 2 ? (steps[m] as number) : ((steps[m - 1] as number) + (steps[m] as number)) / 2;
        const z0 = z[0] as number;
        const [tl, tr, br, bl] = cellCorners(g, last, 0) as [number, number][] as [[number, number], [number, number], [number, number], [number, number]];
        expectClose(tl[0], a(last), wire.xyTol, "last column left");
        expectClose(tr[0], a(last) + w, wire.xyTol + 1e-9, "last column right");
        expectClose(tr[1], tl[1], 1e-9, "last column top is flat");
        expectClose(br[1], bl[1], 1e-9, "last column bottom is flat");
        expectClose(tl[1], e(last) + z0, Z_TOL, "last column top");
        // bottom boundary: the last layer as thick as the one above it
        const bottom = 2 * (z[L - 1] as number) - (z[L - 2] as number);
        for (let j = 0; j < n; j++) {
          const lower = cellCorners(g, j, L - 1)[3] as [number, number];
          expectClose(lower[1], e(j) + z0 - bottom, Z_TOL, `column ${j} bottom`);
        }
      });

      it("blanks the gap columns; the library also blanks the column after each gap (§10.4)", () => {
        expect(g.gapCount).toBe(1);
        const library = fig.gap_columns.map((v) => v === 1);
        const browser = Array.from(g.gap, (v) => v === 1);
        const widened = browser.map((v, j) => v || (j > 0 && (browser[j - 1] as boolean)));
        expect(widened).toEqual(library);
        // every browser gap column is masked in the library too
        browser.forEach((v, j) => {
          if (v) expect(library[j]).toBe(true);
        });
      });

      it("colours every cell as the figure does (within one lut step)", () => {
        const categorical = meta.kind === "categorical";
        const rgba = lutToRgba(meta.lut, categorical);
        const table = ref.colour_tables[`M${fig.model}`] as string[];
        const [lo, hi] = meta.clim;
        let finite = 0;
        for (let j = 0; j < n; j++) {
          const row = g.order[j] as number;
          for (let l = 0; l < nz; l++) {
            const v = wire.value(row, l);
            const index = categorical ? categoricalIndex(v, lo, hi, meta.lut.length) : colourIndex(v, lo, hi, meta.log);
            const kLo = (fig.colour_lo[l] as (number | null)[])[j] as number | null;
            const kHi = (fig.colour_hi[l] as (number | null)[])[j] as number | null;
            if (kLo === null || kHi === null) {
              expect(index, `${fig.name} cell (${j}, ${l}) is NaN in the library`).toBe(-1);
              continue;
            }
            finite++;
            const allowed = table.slice(kLo, kHi + 1);
            const got = hexOf(rgba, index);
            if (!allowed.includes(got)) expect.fail(`${fig.name} cell (${j}, ${l}) value ${v}: ${got} not in ${allowed.join(" ")}`);
          }
        }
        expect(finite).toBeGreaterThan(n * nz * 0.8);
        if (!categorical) expect(meta.lut).toEqual(ref.colour_cases.prior_attrs?.library.lut);
      });
    });
  }
});
