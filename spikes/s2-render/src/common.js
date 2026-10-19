// Shared by all candidates: seeded synthetic data, colormap, view math, CPU brush. Spike code, throwaway.
import { Delaunay } from "d3-delaunay";

export const W = 1200;
export const H = 800;

// ---------- seeded random ----------
export function mulberry32(seed) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rand) {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

// ---------- colormap: 9-stop viridis-like, 256 entries (colour fidelity is out of scope) ----------
const STOPS = [
  [68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142],
  [31, 158, 137], [53, 183, 121], [109, 205, 89], [253, 231, 37],
];
export const LUT = (() => {
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (STOPS.length - 1);
    const k = Math.min(Math.floor(t), STOPS.length - 2);
    const f = t - k;
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = Math.round(STOPS[k][c] * (1 - f) + STOPS[k + 1][c] * f);
    lut[i * 4 + 3] = 255;
  }
  return lut;
})();
export const FLAG_RGB = [140, 140, 140];
export const SEL_RGB = [255, 120, 0];
export const BG_RGB = [248, 250, 252];

// ---------- points on survey lines ----------
// Coordinates are generated in float64 around a UTM-like origin and stored as float32 relative to it.
export function generatePoints(n, seed = 42) {
  const rand = mulberry32(seed);
  const nLines = Math.round(Math.sqrt(n / 10)); // 1e5 -> 100 lines, 1e6 -> 316 lines
  const perLine = Math.floor(n / nLines);
  const total = nLines * perLine;
  const ds = 10 * (1000 / perLine); // metres between soundings along a line
  const spacing = 100; // metres between lines
  const rot = (25 * Math.PI) / 180;
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const origin = [612345.0, 6234567.0];
  const x = new Float32Array(total), y = new Float32Array(total);
  const value = new Float32Array(total); // normalised 0..1 (log10 resistivity 0.5..3.0)
  const flag = new Uint8Array(total);
  let i = 0;
  for (let l = 0; l < nLines; l++) {
    const wob = 3 * gauss(rand);
    let run = 0;
    for (let k = 0; k < perLine; k++, i++) {
      const lx = k * ds + gauss(rand) * 0.5;
      const ly = l * spacing + wob * Math.sin(k / 200) + gauss(rand) * 0.5;
      const X = origin[0] + lx * cr - ly * sr; // float64
      const Y = origin[1] + lx * sr + ly * cr;
      x[i] = X - origin[0];
      y[i] = Y - origin[1];
      let v = 0.5 + 0.25 * Math.sin(lx / 3000) + 0.2 * Math.cos(ly / 2500 + lx / 4000) + 0.05 * gauss(rand);
      value[i] = v < 0 ? 0 : v > 1 ? 1 : v;
      if (run > 0) { flag[i] = 1; run--; } else if (rand() < 0.003) { run = 20; flag[i] = 1; }
    }
  }
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (let j = 0; j < total; j++) {
    if (x[j] < xmin) xmin = x[j]; if (x[j] > xmax) xmax = x[j];
    if (y[j] < ymin) ymin = y[j]; if (y[j] > ymax) ymax = y[j];
  }
  return { n: total, x, y, value, flag, origin, extent: [xmin, xmax, ymin, ymax], nLines, perLine };
}

// ---------- Voronoi polygon cells (real Voronoi from jittered seeds) ----------
export function generatePolys(count = 10000, seed = 7) {
  const rand = mulberry32(seed);
  const side = Math.round(Math.sqrt(count));
  const size = 10000; // metres
  const step = size / side;
  const seeds = new Float64Array(side * side * 2);
  let m = 0;
  for (let a = 0; a < side; a++)
    for (let b = 0; b < side; b++) {
      seeds[m++] = (b + 0.5 + (rand() - 0.5) * 0.9) * step;
      seeds[m++] = (a + 0.5 + (rand() - 0.5) * 0.9) * step;
    }
  const n = side * side;
  const vor = Delaunay.from({ length: n }, (_, i) => seeds[2 * i], (_, i) => seeds[2 * i + 1]).voronoi([0, 0, size, size]);
  const start = new Uint32Array(n + 1);
  const verts = [];
  const centroid = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const poly = vor.cellPolygon(i); // closed ring: first == last
    const cnt = poly.length - 1;
    start[i + 1] = start[i] + cnt;
    for (let k = 0; k < cnt; k++) verts.push(poly[k][0], poly[k][1]);
    centroid[2 * i] = seeds[2 * i];
    centroid[2 * i + 1] = seeds[2 * i + 1];
  }
  const vertsF = Float32Array.from(verts);
  const value = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const cx = centroid[2 * i], cy = centroid[2 * i + 1];
    const v = 0.5 + 0.3 * Math.sin(cx / 1500) * Math.cos(cy / 1800) + 0.1 * gauss(rand);
    value[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return { n, verts: vertsF, start, centroid, value, extent: [0, size, 0, size] };
}

// ---------- section grid: nx soundings x ny depth cells ----------
export function generateSection(nx = 2000, ny = 100, seed = 11) {
  const rand = mulberry32(seed);
  const val = new Float32Array(nx * ny);
  const val8 = new Uint8Array(nx * ny);
  for (let ix = 0; ix < nx; ix++) {
    const i1 = 25 + 10 * Math.sin(ix / 140) + 4 * Math.sin(ix / 23); // interface depths in cell units
    const i2 = 55 + 15 * Math.cos(ix / 310);
    for (let iy = 0; iy < ny; iy++) {
      let v = iy < i1 ? 0.75 : iy < i2 ? 0.25 : 0.55;
      v += 0.06 * Math.sin(ix / 9 + iy / 5) + 0.04 * gauss(rand);
      v = v < 0 ? 0 : v > 1 ? 1 : v;
      val[iy * nx + ix] = v;
      val8[iy * nx + ix] = Math.round(v * 255);
    }
  }
  // RGBA image, row 0 = top (shallowest)
  const rgba = new Uint8ClampedArray(nx * ny * 4);
  for (let i = 0; i < nx * ny; i++) {
    const c = val8[i] * 4;
    rgba[i * 4] = LUT[c]; rgba[i * 4 + 1] = LUT[c + 1]; rgba[i * 4 + 2] = LUT[c + 2]; rgba[i * 4 + 3] = 255;
  }
  return { nx, ny, val, val8, rgba, extent: [0, nx, -ny, 0] };
}

export function makeData(view, size) {
  if (view === "points") return generatePoints(size);
  if (view === "polygons") return generatePolys(size || 10000);
  if (view === "section") return generateSection(2000, 100);
  throw new Error("unknown view " + view);
}

// ---------- view: world (relative) -> screen; sx, sy are pixels per world unit; world y is up ----------
export function fitView(extent, fill = 0.95) {
  const [x0, x1, y0, y1] = extent;
  const sx = (W * fill) / (x1 - x0);
  const sy = (H * fill) / (y1 - y0);
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, sx, sy };
}
export function fitViewUniform(extent, fill = 0.95) {
  const v = fitView(extent, fill);
  const s = Math.min(v.sx, v.sy);
  return { cx: v.cx, cy: v.cy, sx: s, sy: s };
}
export function worldToScreenX(v, x) { return (x - v.cx) * v.sx + W / 2; }
export function worldToScreenY(v, y) { return H / 2 - (y - v.cy) * v.sy; }
export function screenToWorld(v, px, py) { return [(px - W / 2) / v.sx + v.cx, (H / 2 - py) / v.sy + v.cy]; }

// Scripted view changes, one entry per frame.
export function panView(base, k, K) {
  const ph = (2 * Math.PI * k) / K;
  const dxp = 0.25 * W * Math.sin(ph), dyp = 0.12 * H * Math.sin(2 * ph);
  return { cx: base.cx - dxp / base.sx, cy: base.cy + dyp / base.sy, sx: base.sx, sy: base.sy };
}
export function zoomView(base, k, K) {
  const f = Math.exp(Math.log(2.5) * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / K)));
  return { cx: base.cx, cy: base.cy, sx: base.sx * f, sy: base.sy * f };
}

// ---------- CPU brush (selection from typed arrays) ----------
// rect in screen pixels {x0,y0,x1,y1}. Returns { count, idx: Uint32Array, mask: Uint8Array (reused) }.
export function brushPoints(data, view, rect, maskBuf) {
  const [xa, yb] = screenToWorld(view, Math.min(rect.x0, rect.x1), Math.min(rect.y0, rect.y1));
  const [xb, ya] = screenToWorld(view, Math.max(rect.x0, rect.x1), Math.max(rect.y0, rect.y1));
  const xmin = xa, xmax = xb, ymin = ya, ymax = yb;
  const { x, y, n } = data;
  let c = 0;
  for (let i = 0; i < n; i++) {
    const xi = x[i], yi = y[i];
    const inside = xi >= xmin && xi <= xmax && yi >= ymin && yi <= ymax;
    maskBuf[i] = inside ? 1 : 0;
    c += inside ? 1 : 0;
  }
  const idx = new Uint32Array(c);
  let k = 0;
  for (let i = 0; i < n; i++) if (maskBuf[i]) idx[k++] = i;
  return { count: c, idx, mask: maskBuf };
}
export function brushPolys(data, view, rect, maskBuf) {
  const [xa, yb] = screenToWorld(view, Math.min(rect.x0, rect.x1), Math.min(rect.y0, rect.y1));
  const [xb, ya] = screenToWorld(view, Math.max(rect.x0, rect.x1), Math.max(rect.y0, rect.y1));
  const { centroid, n } = data;
  let c = 0;
  for (let i = 0; i < n; i++) {
    const xi = centroid[2 * i], yi = centroid[2 * i + 1];
    const inside = xi >= xa && xi <= xb && yi >= ya && yi <= yb;
    maskBuf[i] = inside ? 1 : 0;
    c += inside ? 1 : 0;
  }
  const idx = new Uint32Array(c);
  let k = 0;
  for (let i = 0; i < n; i++) if (maskBuf[i]) idx[k++] = i;
  return { count: c, idx, mask: maskBuf };
}
// Section: the rectangle selects a contiguous interval of soundings.
export function brushSection(data, view, rect) {
  const [xa] = screenToWorld(view, Math.min(rect.x0, rect.x1), 0);
  const [xb] = screenToWorld(view, Math.max(rect.x0, rect.x1), 0);
  const i0 = Math.max(0, Math.floor(xa)), i1 = Math.min(data.nx - 1, Math.floor(xb));
  return { count: Math.max(0, i1 - i0 + 1), i0, i1 };
}

// ---------- stats ----------
export function median(a) {
  if (!a.length) return null;
  const s = Float64Array.from(a).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
export function pct(a, p) {
  if (!a.length) return null;
  const s = Float64Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}
