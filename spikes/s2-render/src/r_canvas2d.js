// Candidate: plain Canvas2D. Colour-bucketed batched draws, view culling, drawImage for the section.
import { W, H, LUT, FLAG_RGB, SEL_RGB, BG_RGB, worldToScreenX, worldToScreenY } from "./common.js";

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
const NB = 32; // value buckets
const bucketStyle = Array.from({ length: NB }, (_, b) => {
  const i = Math.min(255, b * 8 + 4);
  return `rgb(${LUT[i * 4]},${LUT[i * 4 + 1]},${LUT[i * 4 + 2]})`;
});
const PX = 4; // point diameter in pixels (matches the other candidates)

// Diagnostic variants (URL ?c2d=...), default = the harness as first run:
//   wrf     getContext with willReadFrequently: true (explicitly CPU-backed canvas), getImageData probe
//   bitmap  no getImageData in any timed path: completion probe is await createImageBitmap(canvas, 0, 0, 1, 1),
//           and the full-frame readbacks are deferred to the end of the run (measure.js finalCheck)
const VARIANT = new URLSearchParams(location.search).get("c2d") || "";

function makeCanvas(host) {
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  canvas.style.cssText = "position:absolute;left:0;top:0;width:1200px;height:800px";
  host.appendChild(canvas);
  const opts = { alpha: false }; // default: the attribute is not passed at all, as in the first run
  if (VARIANT === "wrf") opts.willReadFrequently = true;
  const ctx = canvas.getContext("2d", opts);
  return { canvas, ctx };
}

function base(canvas, ctx) {
  const o = {
    canvas,
    sync() { ctx.getImageData(0, 0, 1, 1); },
    readFrame() { return ctx.getImageData(0, 0, W, H).data; },
    destroy() { canvas.remove(); },
    info() { return { api: "Canvas2D", variant: VARIANT || "default" }; },
  };
  if (VARIANT === "bitmap") {
    o.sync = () => {};
    o.syncAsync = async () => { const b = await createImageBitmap(canvas, 0, 0, 1, 1); b.close(); };
    o.deferChecks = true;
  }
  return o;
}

function points(data, host) {
  const { canvas, ctx } = makeCanvas(host);
  const { n, x, y, value, flag } = data;
  // counting sort of indices by bucket; bucket NB = flagged
  const bucket = new Uint8Array(n);
  const counts = new Int32Array(NB + 2);
  for (let i = 0; i < n; i++) {
    const b = flag[i] ? NB : Math.min(NB - 1, (value[i] * NB) | 0);
    bucket[i] = b; counts[b + 1]++;
  }
  for (let b = 0; b <= NB; b++) counts[b + 1] += counts[b];
  const offs = Int32Array.from(counts);
  const fillp = Int32Array.from(counts);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[fillp[bucket[i]]++] = i;
  let view = null, selIdx = null;
  const R = PX / 2;
  return Object.assign(base(canvas, ctx), {
    setView(v) { view = v; },
    setSelection(s) { selIdx = s ? s.idx : null; },
    draw() {
      ctx.fillStyle = rgb(BG_RGB); ctx.fillRect(0, 0, W, H);
      const ox = W / 2 - view.cx * view.sx, oy = H / 2 + view.cy * view.sy, sx = view.sx, sy = view.sy;
      for (let b = 0; b <= NB; b++) {
        ctx.fillStyle = b === NB ? rgb(FLAG_RGB) : bucketStyle[b];
        for (let k = offs[b], e = offs[b + 1]; k < e; k++) {
          const i = order[k];
          const px = x[i] * sx + ox, py = oy - y[i] * sy;
          if (px < -R || px > W + R || py < -R || py > H + R) continue;
          ctx.fillRect((px - R) | 0, (py - R) | 0, PX, PX);
        }
      }
      if (selIdx) {
        ctx.fillStyle = rgb(SEL_RGB);
        for (let k = 0; k < selIdx.length; k++) {
          const i = selIdx[k];
          const px = x[i] * sx + ox, py = oy - y[i] * sy;
          if (px < -R || px > W + R || py < -R || py > H + R) continue;
          ctx.fillRect((px - R) | 0, (py - R) | 0, PX, PX);
        }
      }
    },
  });
}

function polygons(data, host) {
  const { canvas, ctx } = makeCanvas(host);
  const { n, verts, start, value } = data;
  const bucketOf = new Uint8Array(n);
  const counts = new Int32Array(NB + 1);
  for (let i = 0; i < n; i++) { const b = Math.min(NB - 1, (value[i] * NB) | 0); bucketOf[i] = b; counts[b + 1]++; }
  for (let b = 0; b < NB; b++) counts[b + 1] += counts[b];
  const offs = Int32Array.from(counts), fillp = Int32Array.from(counts);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[fillp[bucketOf[i]]++] = i;
  let view = null, selIdx = null;
  function addCell(i, ox, oy, sx, sy) {
    const a = start[i], e = start[i + 1];
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    for (let k = a; k < e; k++) {
      const px = verts[2 * k] * sx + ox, py = oy - verts[2 * k + 1] * sy;
      if (px < minx) minx = px; if (px > maxx) maxx = px; if (py < miny) miny = py; if (py > maxy) maxy = py;
    }
    if (maxx < 0 || minx > W || maxy < 0 || miny > H) return;
    ctx.moveTo(verts[2 * a] * sx + ox, oy - verts[2 * a + 1] * sy);
    for (let k = a + 1; k < e; k++) ctx.lineTo(verts[2 * k] * sx + ox, oy - verts[2 * k + 1] * sy);
    ctx.closePath();
  }
  return Object.assign(base(canvas, ctx), {
    setView(v) { view = v; },
    setSelection(s) { selIdx = s ? s.idx : null; },
    draw() {
      ctx.fillStyle = rgb(BG_RGB); ctx.fillRect(0, 0, W, H);
      const ox = W / 2 - view.cx * view.sx, oy = H / 2 + view.cy * view.sy, sx = view.sx, sy = view.sy;
      for (let b = 0; b < NB; b++) {
        if (offs[b] === offs[b + 1]) continue;
        ctx.fillStyle = bucketStyle[b];
        ctx.beginPath();
        for (let k = offs[b]; k < offs[b + 1]; k++) addCell(order[k], ox, oy, sx, sy);
        ctx.fill();
      }
      if (selIdx) {
        ctx.fillStyle = rgb(SEL_RGB);
        ctx.beginPath();
        for (let k = 0; k < selIdx.length; k++) addCell(selIdx[k], ox, oy, sx, sy);
        ctx.fill();
      }
      ctx.strokeStyle = "rgb(255,255,255)"; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < n; i++) addCell(i, ox, oy, sx, sy);
      ctx.stroke();
    },
  });
}

function section(data, host) {
  const { canvas, ctx } = makeCanvas(host);
  const { nx, ny, rgba } = data;
  const off = document.createElement("canvas");
  off.width = nx; off.height = ny;
  off.getContext("2d").putImageData(new ImageData(rgba, nx, ny), 0, 0);
  let view = null, sel = null;
  return Object.assign(base(canvas, ctx), {
    setView(v) { view = v; },
    setSelection(s) { sel = s; },
    draw() {
      ctx.fillStyle = rgb(BG_RGB); ctx.fillRect(0, 0, W, H);
      ctx.imageSmoothingEnabled = false;
      // visible part of the image in source pixels, then the matching destination rectangle
      const vx0 = view.cx - W / 2 / view.sx, vx1 = view.cx + W / 2 / view.sx;
      const vy1 = view.cy + H / 2 / view.sy, vy0 = view.cy - H / 2 / view.sy; // world y up; image spans [-ny, 0]
      const sx0 = Math.max(0, Math.floor(vx0)), sx1 = Math.min(nx, Math.ceil(vx1));
      const sy0 = Math.max(0, Math.floor(-vy1)), sy1 = Math.min(ny, Math.ceil(-vy0)); // rows from the top
      if (sx1 > sx0 && sy1 > sy0) {
        const dx0 = worldToScreenX(view, sx0), dx1 = worldToScreenX(view, sx1);
        const dy0 = worldToScreenY(view, -sy0), dy1 = worldToScreenY(view, -sy1);
        ctx.drawImage(off, sx0, sy0, sx1 - sx0, sy1 - sy0, dx0, dy0, dx1 - dx0, dy1 - dy0);
      }
      if (sel && sel.count > 0) {
        const a = worldToScreenX(view, sel.i0), b = worldToScreenX(view, sel.i1 + 1);
        ctx.fillStyle = `rgba(${SEL_RGB[0]},${SEL_RGB[1]},${SEL_RGB[2]},0.35)`;
        const y0 = worldToScreenY(view, 0), y1 = worldToScreenY(view, -data.ny);
        ctx.fillRect(a, y0, b - a, y1 - y0);
      }
    },
  });
}

export async function create(viewName, data, host) {
  if (viewName === "points") return points(data, host);
  if (viewName === "polygons") return polygons(data, host);
  if (viewName === "section") return section(data, host);
  throw new Error("unknown view " + viewName);
}
