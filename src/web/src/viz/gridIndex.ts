// A uniform grid over the points for nearest-point picking on the CPU (click-to-select well under
// 100 ms on 2 x 10^5 points). Points with a non-finite coordinate are not indexed (never picked).

export interface GridIndex {
  minX: number;
  minY: number;
  cell: number;
  nx: number;
  ny: number;
  /** items of cell c are `items[start[c] .. start[c + 1])` (point indices, ascending within a cell). */
  start: Uint32Array;
  items: Uint32Array;
  count: number;
}

const MAX_SIDE = 2048;

export function buildGridIndex(x: Float32Array, y: Float32Array): GridIndex {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (let i = 0; i < x.length; i++) {
    const px = x[i] as number;
    const py = y[i] as number;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    count++;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  if (count === 0) return { minX: 0, minY: 0, cell: 1, nx: 1, ny: 1, start: new Uint32Array(2), items: new Uint32Array(0), count: 0 };
  const w = maxX - minX;
  const h = maxY - minY;
  const target = Math.max(1, count / 2); // about two points per cell
  let cell = Math.sqrt((w * h) / target);
  if (!(cell > 0)) cell = Math.max(w, h) / target;
  if (!(cell > 0)) cell = 1;
  cell = Math.max(cell, w / MAX_SIDE, h / MAX_SIDE);
  const nx = Math.max(1, Math.min(MAX_SIDE, Math.floor(w / cell) + 1));
  const ny = Math.max(1, Math.min(MAX_SIDE, Math.floor(h / cell) + 1));
  const cellOf = (px: number, py: number): number =>
    Math.min(ny - 1, Math.floor((py - minY) / cell)) * nx + Math.min(nx - 1, Math.floor((px - minX) / cell));
  const start = new Uint32Array(nx * ny + 1);
  for (let i = 0; i < x.length; i++) {
    const px = x[i] as number;
    const py = y[i] as number;
    if (Number.isFinite(px) && Number.isFinite(py)) {
      const c = cellOf(px, py) + 1;
      start[c] = (start[c] as number) + 1;
    }
  }
  for (let c = 0; c < nx * ny; c++) start[c + 1] = (start[c + 1] as number) + (start[c] as number);
  const fill = start.slice(0, nx * ny);
  const items = new Uint32Array(count);
  for (let i = 0; i < x.length; i++) {
    const px = x[i] as number;
    const py = y[i] as number;
    if (Number.isFinite(px) && Number.isFinite(py)) {
      const c = cellOf(px, py);
      items[fill[c] as number] = i;
      fill[c] = (fill[c] as number) + 1;
    }
  }
  return { minX, minY, cell, nx, ny, start, items, count };
}

/**
 * Index of the indexed point nearest to (wx, wy) within `maxDist`, or -1. Ties go to the lowest index.
 * `x`, `y` are the arrays the index was built from.
 */
export function nearestPoint(g: GridIndex, x: Float32Array, y: Float32Array, wx: number, wy: number, maxDist: number): number {
  if (g.count === 0 || !Number.isFinite(wx) || !Number.isFinite(wy) || !(maxDist >= 0)) return -1;
  const qx = Math.floor((wx - g.minX) / g.cell);
  const qy = Math.floor((wy - g.minY) / g.cell);
  let best = -1;
  let bestD2 = maxDist * maxDist;
  const scanCell = (cx: number, cy: number): void => {
    if (cx < 0 || cy < 0 || cx >= g.nx || cy >= g.ny) return;
    const c = cy * g.nx + cx;
    for (let k = g.start[c] as number; k < (g.start[c + 1] as number); k++) {
      const i = g.items[k] as number;
      const dx = (x[i] as number) - wx;
      const dy = (y[i] as number) - wy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2 || (d2 === bestD2 && (best === -1 || i < best))) {
        bestD2 = d2;
        best = i;
      }
    }
  };
  const lastRing = Math.max(Math.abs(qx), Math.abs(qx - (g.nx - 1)), Math.abs(qy), Math.abs(qy - (g.ny - 1)));
  for (let r = 0; r <= lastRing; r++) {
    if (r === 0) scanCell(qx, qy);
    else {
      for (let cx = Math.max(qx - r, 0); cx <= Math.min(qx + r, g.nx - 1); cx++) {
        scanCell(cx, qy - r);
        scanCell(cx, qy + r);
      }
      for (let cy = Math.max(qy - r + 1, 0); cy <= Math.min(qy + r - 1, g.ny - 1); cy++) {
        scanCell(qx - r, cy);
        scanCell(qx + r, cy);
      }
    }
    // Everything not yet scanned is farther than r * cell from the query point.
    if (best !== -1 && Math.sqrt(bestD2) <= r * g.cell) break;
    if (r * g.cell > maxDist) break;
  }
  return best;
}
