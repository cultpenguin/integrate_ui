// Hand-made Voronoi columns for the tests (not part of the app bundle: imported by *.test.ts only).
import { rampLut } from "../testUtils";
import { decodeVoronoi3d } from "./decode";
import type { Voronoi3dData, Voronoi3dMeta } from "./types";

export interface ColumnSpec {
  /** Polygon vertices (origin-relative), counter-clockwise seen from above. */
  poly: [number, number][];
  /** Surface elevation (origin-relative). */
  elevation: number;
  values: number[];
  sounding?: number;
  xy?: [number, number];
}

export interface FixtureSpec {
  columns: ColumnSpec[];
  z: number[];
  origin?: [number, number, number];
  clim?: [number, number];
  log?: boolean;
  isDiscrete?: boolean;
  nSoundings?: number;
}

/** The meta JSON and the little-endian body of a fixture, as the backend sends them. */
export function voronoiWire(spec: FixtureSpec): { meta: Voronoi3dMeta; body: ArrayBuffer } {
  const nc = spec.columns.length;
  const nz = spec.z.length - 1;
  const nv = spec.columns.reduce((a, c) => a + c.poly.length, 0);
  const shapes: [Voronoi3dMeta["blocks"][number]["name"], "float32" | "uint32", number[]][] = [
    ["xy", "float32", [nc, 2]],
    ["elevation", "float32", [nc]],
    ["poly_offset", "uint32", [nc + 1]],
    ["poly_xy", "float32", [nv, 2]],
    ["values", "float32", [nc, nz]],
    ["sounding", "uint32", [nc]],
  ];
  let at = 0;
  const blocks = shapes.map(([name, dtype, shape]) => {
    const nbytes = shape.reduce((a, d) => a * d, 1) * 4;
    const b = { name, dtype, shape, offset_bytes: at, nbytes };
    at += nbytes;
    return b;
  });
  const body = new ArrayBuffer(at);
  const f = (i: number): Float32Array => new Float32Array(body, blocks[i]?.offset_bytes, (blocks[i]?.nbytes ?? 0) / 4);
  const u = (i: number): Uint32Array => new Uint32Array(body, blocks[i]?.offset_bytes, (blocks[i]?.nbytes ?? 0) / 4);
  const xy = f(0);
  const elev = f(1);
  const off = u(2);
  const poly = f(3);
  const vals = f(4);
  const snd = u(5);
  let v = 0;
  const all: number[] = [];
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  spec.columns.forEach((c, i) => {
    const cx = c.xy ?? [c.poly.reduce((a, p) => a + p[0], 0) / c.poly.length, c.poly.reduce((a, p) => a + p[1], 0) / c.poly.length];
    xy[2 * i] = cx[0];
    xy[2 * i + 1] = cx[1];
    elev[i] = c.elevation;
    off[i] = v;
    for (const [px, py] of c.poly) {
      poly[2 * v] = px;
      poly[2 * v + 1] = py;
      x0 = Math.min(x0, px);
      x1 = Math.max(x1, px);
      y0 = Math.min(y0, py);
      y1 = Math.max(y1, py);
      v++;
    }
    c.values.forEach((val, k) => {
      vals[i * nz + k] = val;
      if (Number.isFinite(val)) all.push(val);
    });
    snd[i] = c.sounding ?? i;
  });
  off[nc] = v;
  const origin = spec.origin ?? [0, 0, 0];
  const elevs = spec.columns.map((c) => c.elevation);
  const zLast = spec.z[nz] as number;
  const meta: Voronoi3dMeta = {
    endianness: "little",
    order: "C",
    byteAlignment: 4,
    n_columns: nc,
    n_vertices: nv,
    n_layers: nz,
    n_soundings: spec.nSoundings ?? Math.max(nc, ...spec.columns.map((c) => (c.sounding ?? 0) + 1)),
    stride: 1,
    iz_step: 1,
    r_max: 150,
    z_max: null,
    origin,
    z: spec.z,
    iz: spec.z.slice(0, nz).map((_, k) => k),
    stat: "Median",
    model: 1,
    log: spec.log ?? false,
    is_discrete: spec.isDiscrete ?? false,
    clim: spec.clim ?? [0, 100],
    lut: rampLut(),
    value_range: [all.reduce((a, b) => Math.min(a, b), Infinity), all.reduce((a, b) => Math.max(a, b), -Infinity)],
    bounds: [
      x0 + origin[0],
      x1 + origin[0],
      y0 + origin[1],
      y1 + origin[1],
      Math.min(...elevs) - zLast + origin[2],
      Math.max(...elevs) + origin[2],
    ],
    blocks,
    library_call: "ig.post_to_voronoi_columns(<POST>, ii=np.arange(2), im=1, key=\"Median\")",
  };
  return { meta, body };
}

export function makeVoronoi(spec: FixtureSpec): Voronoi3dData {
  const { meta, body } = voronoiWire(spec);
  return decodeVoronoi3d(meta, body);
}

/** A unit-ish square polygon [x0, x0 + w] x [y0, y0 + h], counter-clockwise. */
export const square = (x0: number, y0: number, w = 10, h = 10): [number, number][] => [
  [x0, y0],
  [x0 + w, y0],
  [x0 + w, y0 + h],
  [x0, y0 + h],
];

/**
 * A hexagonal Voronoi tessellation of `nx x ny` columns (pointy-top hexagons of circumradius r) with exactly shared
 * vertices, smooth values and a varying surface and depth of investigation: the benchmark model.
 */
export function hexModel(nx: number, ny: number, nz: number, r = 50): Voronoi3dData {
  const w = Math.sqrt(3) * r;
  const columns: ColumnSpec[] = [];
  const z = Array.from({ length: nz + 1 }, (_, k) => k * 2 + 0.02 * k * k);
  const round = (v: number): number => Math.fround(Math.round(v * 1000) / 1000);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const cx = i * w + (j % 2 === 1 ? w / 2 : 0);
      const cy = j * 1.5 * r;
      const poly: [number, number][] = [];
      for (let a = 0; a < 6; a++) {
        const ang = (Math.PI / 180) * (60 * a - 30);
        poly.push([round(cx + r * Math.cos(ang)), round(cy + r * Math.sin(ang))]);
      }
      const elevation = 20 * Math.sin(cx / 900) * Math.cos(cy / 700) + 5 * Math.sin(cx / 130);
      const doi = Math.floor(nz * (0.7 + 0.25 * Math.sin(cx / 400 + cy / 300)));
      const values = Array.from({ length: nz }, (_, k) => (k >= doi ? Number.NaN : 50 + 40 * Math.sin(cx / 600 + k / 9) * Math.cos(cy / 500 - k / 13)));
      columns.push({ poly, elevation, values, xy: [cx, cy] });
    }
  }
  return makeVoronoi({ columns, z, clim: [10, 90] });
}
