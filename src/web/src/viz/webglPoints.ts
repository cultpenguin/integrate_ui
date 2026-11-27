// Point renderers behind one small interface, so the view (and the tests) never touch GL directly.
//   * WebGL2 (ADR-0005): one `gl.POINTS` draw, colour per point from a Uint8 RGBA attribute computed
//     on the CPU from the LUT, positions as origin-subtracted float32 (the caller subtracts the origin).
//   * Canvas2D fallback when WebGL2 is unavailable: writes squares into an ImageData and decimates
//     (draws about `CANVAS_BUDGET` of the visible points), `lastStride()` says by how much.
// The renderer creates and owns its canvas inside `host`; `destroy()` removes everything it added.
import type { View } from "./viewMath";

export const POINT_CSS_PX = 4;
export const CANVAS_BUDGET = 30_000;
/** Width of the point outline (CSS px): the backdrop disc is this much larger than the point on every side. */
export const OUTLINE_CSS_PX = 1;

/**
 * The neutral outline of every point (docs/design/ask.md §4.3, "P = 0 must stay visible"): a backdrop disc of
 * `POINT_CSS_PX + 2 * OUTLINE_CSS_PX` in one colour (a token, `--color-text-muted`) under each point, as `query_plot`
 * draws grey dots under its points. `a` is the backdrop's alpha (0..255) at a fully bright point; a dimmed point's
 * backdrop is dimmed with it and a hidden point (alpha 0: a not-inverted ring) gets none.
 */
export type PointOutline = readonly [r: number, g: number, b: number, a: number];

export interface PointsRenderer {
  readonly kind: "webgl2" | "canvas2d";
  /** `pos` is interleaved x, y (metres relative to the origin); `rgba` is 4 bytes per point. */
  setData(pos: Float32Array, rgba: Uint8Array): void;
  /** Same point count as `setData`; replaces the colours only. */
  setColours(rgba: Uint8Array): void;
  /** The outline under every point (null: none, the default). Optional so test renderers need not implement it. */
  setOutline?(outline: PointOutline | null): void;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  draw(view: View): void;
  /** Canvas2D only: 1 = every visible point drawn, k = about one in k. */
  lastStride(): number;
  destroy(): void;
}

export interface RendererHooks {
  /** The GL context was restored and the data re-uploaded: draw again. */
  onRestore(): void;
}

function makeCanvas(host: HTMLElement): HTMLCanvasElement {
  const canvas = host.ownerDocument.createElement("canvas");
  canvas.className = "viz-canvas";
  host.appendChild(canvas);
  return canvas;
}

// ---- WebGL2 -----------------------------------------------------------------------------------------

const VERTEX = `#version 300 es
in vec2 a_pos;
in vec4 a_col;
uniform vec2 u_center;
uniform vec2 u_scale;
uniform float u_size;
out vec4 v_col;
void main() {
  gl_Position = vec4((a_pos - u_center) * u_scale, 0.0, 1.0);
  gl_PointSize = u_size;
  v_col = a_col;
}`;

// u_backdrop 1: the outline pass, every point a disc of u_outline (its alpha times the point's alpha); 0: the colours
const FRAGMENT = `#version 300 es
precision mediump float;
in vec4 v_col;
uniform float u_backdrop;
uniform vec4 u_outline;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  if (dot(d, d) > 0.25) discard;
  vec4 c = u_backdrop > 0.5 ? vec4(u_outline.rgb, u_outline.a * v_col.a) : v_col;
  if (c.a <= 0.0) discard;
  o = vec4(c.rgb * c.a, c.a);
}`;

interface GlResources {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  posBuf: WebGLBuffer;
  colBuf: WebGLBuffer;
  uCenter: WebGLUniformLocation | null;
  uScale: WebGLUniformLocation | null;
  uSize: WebGLUniformLocation | null;
  uBackdrop: WebGLUniformLocation | null;
  uOutline: WebGLUniformLocation | null;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (s === null) throw new Error("shader");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (gl.getShaderParameter(s, gl.COMPILE_STATUS) !== true) {
    gl.deleteShader(s);
    throw new Error("shader compile");
  }
  return s;
}

function buildResources(gl: WebGL2RenderingContext): GlResources {
  const program = gl.createProgram();
  const vao = gl.createVertexArray();
  const posBuf = gl.createBuffer();
  const colBuf = gl.createBuffer();
  if (program === null || vao === null || posBuf === null || colBuf === null) throw new Error("gl objects");
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) throw new Error("program link");
  gl.bindVertexArray(vao);
  const posLoc = gl.getAttribLocation(program, "a_pos");
  const colLoc = gl.getAttribLocation(program, "a_col");
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
  gl.enableVertexAttribArray(colLoc);
  gl.vertexAttribPointer(colLoc, 4, gl.UNSIGNED_BYTE, true, 0, 0);
  gl.bindVertexArray(null);
  return {
    program,
    vao,
    posBuf,
    colBuf,
    uCenter: gl.getUniformLocation(program, "u_center"),
    uScale: gl.getUniformLocation(program, "u_scale"),
    uSize: gl.getUniformLocation(program, "u_size"),
    uBackdrop: gl.getUniformLocation(program, "u_backdrop"),
    uOutline: gl.getUniformLocation(program, "u_outline"),
  };
}

/** `null` when the browser has no WebGL2 or the shaders do not build (the canvas it made is removed). */
export function createWebglPoints(host: HTMLElement, hooks: RendererHooks): PointsRenderer | null {
  const canvas = makeCanvas(host);
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: true, premultipliedAlpha: true, depth: false });
  if (gl === null) {
    canvas.remove();
    return null;
  }
  let res: GlResources | null;
  try {
    res = buildResources(gl);
  } catch {
    canvas.remove();
    return null;
  }
  let pos: Float32Array = new Float32Array(0);
  let rgba: Uint8Array = new Uint8Array(0);
  let count = 0;
  let wDev = 1;
  let hDev = 1;
  let dpr = 1;
  let lost = false;
  let destroyed = false;
  let outline: PointOutline | null = null;

  const upload = (): void => {
    if (res === null) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, res.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, res.colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, rgba, gl.DYNAMIC_DRAW);
  };

  const onLost = (e: Event): void => {
    e.preventDefault(); // allows a restore
    lost = true;
    res = null;
  };
  const onRestored = (): void => {
    if (destroyed) return;
    try {
      res = buildResources(gl);
    } catch {
      return;
    }
    lost = false;
    upload();
    hooks.onRestore();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  return {
    kind: "webgl2",
    setData(p, c) {
      pos = p;
      rgba = c;
      count = p.length / 2;
      if (!lost) upload();
    },
    setColours(c) {
      rgba = c;
      if (lost || res === null) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, res.colBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, c);
    },
    setOutline(o) {
      outline = o;
    },
    resize(cssW, cssH, ratio) {
      dpr = ratio;
      wDev = Math.max(1, Math.round(cssW * ratio));
      hDev = Math.max(1, Math.round(cssH * ratio));
      canvas.width = wDev;
      canvas.height = hDev;
    },
    draw(view) {
      if (lost || res === null || destroyed) return;
      gl.viewport(0, 0, wDev, hDev);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (count === 0) return;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(res.program);
      gl.bindVertexArray(res.vao);
      gl.uniform2f(res.uCenter, view.cx, view.cy);
      gl.uniform2f(res.uScale, (2 * view.scale * dpr) / wDev, (2 * view.scale * dpr) / hDev);
      if (outline !== null) {
        // first pass: the backdrop discs (one draw of the same buffers), then the points on top
        gl.uniform1f(res.uBackdrop, 1);
        gl.uniform4f(res.uOutline, outline[0] / 255, outline[1] / 255, outline[2] / 255, outline[3] / 255);
        gl.uniform1f(res.uSize, (POINT_CSS_PX + 2 * OUTLINE_CSS_PX) * dpr);
        gl.drawArrays(gl.POINTS, 0, count);
      }
      gl.uniform1f(res.uBackdrop, 0);
      gl.uniform1f(res.uSize, POINT_CSS_PX * dpr);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.bindVertexArray(null);
    },
    lastStride: () => 1,
    destroy() {
      destroyed = true;
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      if (res !== null && !lost) {
        gl.deleteBuffer(res.posBuf);
        gl.deleteBuffer(res.colBuf);
        gl.deleteVertexArray(res.vao);
        gl.deleteProgram(res.program);
      }
      res = null;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    },
  };
}

// ---- Canvas2D fallback ----------------------------------------------------------------------------------

/**
 * Writes the points into `out` (RGBA, `w` x `h` device pixels, assumed cleared). Visible points are
 * thinned to about `budget`; bright points go on top of dimmed ones, alpha 0 is not drawn. With an `outline`, every
 * drawn point first gets a backdrop square `OUTLINE_CSS_PX` larger on every side (alpha scaled by the point's), below
 * every point. Returns the stride used.
 */
export function rasterPoints(
  pos: Float32Array,
  rgba: Uint8Array,
  view: View,
  w: number,
  h: number,
  dpr: number,
  out: Uint8ClampedArray,
  budget = CANVAS_BUDGET,
  outline: PointOutline | null = null,
): number {
  const n = pos.length / 2;
  const sx = view.scale * dpr;
  const px0 = w / 2 - view.cx * sx;
  const py0 = h / 2 + view.cy * sx;
  const size = Math.max(1, Math.round(POINT_CSS_PX * dpr * 0.75));
  const half = size >> 1;
  const rim = outline === null ? 0 : Math.max(1, Math.round(OUTLINE_CSS_PX * dpr));
  const visible = (x: number, y: number): boolean => {
    const px = px0 + x * sx;
    const py = py0 - y * sx;
    return px >= -size - rim && px < w + size + rim && py >= -size - rim && py < h + size + rim;
  };
  let nVisible = 0;
  for (let i = 0; i < n; i++) if (visible(pos[2 * i] as number, pos[2 * i + 1] as number)) nVisible++;
  const stride = Math.max(1, Math.ceil(nVisible / budget));
  const passes: ("outline" | "dim" | "bright")[] = outline === null ? ["dim", "bright"] : ["outline", "dim", "bright"];
  for (const pass of passes) {
    let seen = 0;
    const grow = pass === "outline" ? rim : 0;
    for (let i = 0; i < n; i++) {
      const x = pos[2 * i] as number;
      const y = pos[2 * i + 1] as number;
      if (!visible(x, y)) continue;
      if (seen++ % stride !== 0) continue;
      const a = rgba[4 * i + 3] as number;
      if (a === 0) continue; // alpha 0: not drawn, no backdrop either (a not-inverted sounding: a ring below)
      if (pass !== "outline" && (a === 255) !== (pass === "bright")) continue;
      const cx = Math.round(px0 + x * sx) - half - grow;
      const cy = Math.round(py0 - y * sx) - half - grow;
      const s = size + 2 * grow;
      const r = pass === "outline" ? (outline as PointOutline)[0] : (rgba[4 * i] as number);
      const g = pass === "outline" ? (outline as PointOutline)[1] : (rgba[4 * i + 1] as number);
      const b = pass === "outline" ? (outline as PointOutline)[2] : (rgba[4 * i + 2] as number);
      const alpha = pass === "outline" ? Math.round(((outline as PointOutline)[3] * a) / 255) : a;
      for (let yy = Math.max(cy, 0); yy < Math.min(cy + s, h); yy++) {
        for (let xx = Math.max(cx, 0); xx < Math.min(cx + s, w); xx++) {
          const o = 4 * (yy * w + xx);
          out[o] = r;
          out[o + 1] = g;
          out[o + 2] = b;
          out[o + 3] = alpha;
        }
      }
    }
  }
  return stride;
}

export function createCanvasPoints(host: HTMLElement): PointsRenderer | null {
  const canvas = makeCanvas(host);
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    canvas.remove();
    return null;
  }
  let pos: Float32Array = new Float32Array(0);
  let rgba: Uint8Array = new Uint8Array(0);
  let dpr = 1;
  let stride = 1;
  let outline: PointOutline | null = null;
  return {
    kind: "canvas2d",
    setData(p, c) {
      pos = p;
      rgba = c;
    },
    setColours(c) {
      rgba = c;
    },
    setOutline(o) {
      outline = o;
    },
    resize(cssW, cssH, ratio) {
      dpr = ratio;
      canvas.width = Math.max(1, Math.round(cssW * ratio));
      canvas.height = Math.max(1, Math.round(cssH * ratio));
    },
    draw(view) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (pos.length === 0) return;
      const image = ctx.createImageData(canvas.width, canvas.height);
      stride = rasterPoints(pos, rgba, view, canvas.width, canvas.height, dpr, image.data, CANVAS_BUDGET, outline);
      ctx.putImageData(image, 0, 0);
    },
    lastStride: () => stride,
    destroy() {
      canvas.remove();
    },
  };
}

export function createPointsRenderer(host: HTMLElement, hooks: RendererHooks): PointsRenderer | null {
  return createWebglPoints(host, hooks) ?? createCanvasPoints(host);
}
