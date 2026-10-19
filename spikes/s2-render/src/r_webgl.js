// Candidate: custom WebGL2. gl.POINTS for soundings, triangles + lines for cells, textured quad for the section.
import { W, H, LUT, FLAG_RGB, SEL_RGB, BG_RGB } from "./common.js";

const PX = 4;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + "\n" + src);
  return s;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
function buf(gl, data, usage = gl.STATIC_DRAW) {
  const b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage);
  return b;
}
function lutTexture(gl, unit) {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, LUT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function makeGL(host) {
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  canvas.style.cssText = "position:absolute;left:0;top:0;width:1200px;height:800px";
  host.appendChild(canvas);
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error("no webgl2");
  gl.viewport(0, 0, W, H);
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const px1 = new Uint8Array(4);
  return {
    canvas, gl,
    sync() { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1); },
    readFrame() { const a = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, a); return a; },
    destroy() { gl.getExtension("WEBGL_lose_context")?.loseContext(); canvas.remove(); },
    info() { return { api: "WebGL2", renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) }; },
  };
}
const c01 = (c) => [c[0] / 255, c[1] / 255, c[2] / 255];
const clear = (gl) => { const b = c01(BG_RGB); gl.clearColor(b[0], b[1], b[2], 1); gl.clear(gl.COLOR_BUFFER_BIT); };

const VS_XFORM = `
uniform vec2 u_center; uniform vec2 u_scale; uniform vec2 u_half;
vec4 toClip(vec2 p) { return vec4((p - u_center) * u_scale / u_half, 0.0, 1.0); }
`;

function points(data, host) {
  // diagnostic switch (URL ?gl=instanced): draw each point as an instanced 4-vertex quad instead of gl.POINTS
  if ((new URLSearchParams(location.search).get("gl") || "") === "instanced") return pointsInstanced(data, host);
  const g = makeGL(host); const gl = g.gl;
  const prog = program(gl, `#version 300 es
${VS_XFORM}
in vec2 a_pos; in float a_val; in float a_flag; in float a_sel;
uniform float u_size; uniform sampler2D u_lut; uniform vec3 u_flagc; uniform vec3 u_selc;
out vec4 v_color;
void main() {
  gl_Position = toClip(a_pos); gl_PointSize = u_size;
  vec3 c = texture(u_lut, vec2(a_val, 0.5)).rgb;
  c = mix(c, u_flagc, a_flag); c = mix(c, u_selc, a_sel);
  v_color = vec4(c, 1.0);
}`, `#version 300 es
precision mediump float; in vec4 v_color; out vec4 o; void main() { o = v_color; }`);
  const { n, x, y, value, flag } = data;
  const pos = new Float32Array(2 * n);
  const val8 = new Uint8Array(n);
  for (let i = 0; i < n; i++) { pos[2 * i] = x[i]; pos[2 * i + 1] = y[i]; val8[i] = Math.round(value[i] * 255); }
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const attr = (name, b, size, type, norm) => {
    const l = gl.getAttribLocation(prog, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, type, norm, 0, 0);
  };
  attr("a_pos", buf(gl, pos), 2, gl.FLOAT, false);
  attr("a_val", buf(gl, val8), 1, gl.UNSIGNED_BYTE, true);
  attr("a_flag", buf(gl, flag), 1, gl.UNSIGNED_BYTE, false);
  const selBuf = buf(gl, new Uint8Array(n), gl.DYNAMIC_DRAW);
  attr("a_sel", selBuf, 1, gl.UNSIGNED_BYTE, false);
  gl.useProgram(prog);
  lutTexture(gl, 0);
  gl.uniform1i(gl.getUniformLocation(prog, "u_lut"), 0);
  gl.uniform3fv(gl.getUniformLocation(prog, "u_flagc"), c01(FLAG_RGB));
  gl.uniform3fv(gl.getUniformLocation(prog, "u_selc"), c01(SEL_RGB));
  gl.uniform1f(gl.getUniformLocation(prog, "u_size"), PX);
  gl.uniform2f(gl.getUniformLocation(prog, "u_half"), W / 2, H / 2);
  const uC = gl.getUniformLocation(prog, "u_center"), uS = gl.getUniformLocation(prog, "u_scale");
  let view = null;
  return Object.assign(g, {
    setView(v) { view = v; },
    setSelection(s) {
      gl.bindBuffer(gl.ARRAY_BUFFER, selBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, s ? s.mask : new Uint8Array(n));
    },
    draw() {
      clear(gl);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.uniform2f(uC, view.cx, view.cy); gl.uniform2f(uS, view.sx, view.sy);
      gl.drawArrays(gl.POINTS, 0, n);
    },
  });
}

function polygons(data, host) {
  const g = makeGL(host); const gl = g.gl;
  const prog = program(gl, `#version 300 es
${VS_XFORM}
in vec2 a_pos; in vec4 a_col; out vec4 v_color;
void main() { gl_Position = toClip(a_pos); v_color = a_col; }`, `#version 300 es
precision mediump float; in vec4 v_color; out vec4 o; void main() { o = v_color; }`);
  const { n, verts, start, value } = data;
  // fan triangulation (Voronoi cells are convex) and edge list
  let nTri = 0, nEdge = 0;
  for (let i = 0; i < n; i++) { const m = start[i + 1] - start[i]; nTri += (m - 2) * 3; nEdge += m * 2; }
  const tpos = new Float32Array(nTri * 2), cellOf = new Uint32Array(nTri), lpos = new Float32Array(nEdge * 2);
  let t = 0, e = 0;
  for (let i = 0; i < n; i++) {
    const a = start[i], m = start[i + 1] - a;
    for (let k = 1; k < m - 1; k++) {
      for (const vi of [0, k, k + 1]) { tpos[2 * t] = verts[2 * (a + vi)]; tpos[2 * t + 1] = verts[2 * (a + vi) + 1]; cellOf[t++] = i; }
    }
    for (let k = 0; k < m; k++) {
      const k2 = (k + 1) % m;
      lpos[2 * e] = verts[2 * (a + k)]; lpos[2 * e + 1] = verts[2 * (a + k) + 1]; e++;
      lpos[2 * e] = verts[2 * (a + k2)]; lpos[2 * e + 1] = verts[2 * (a + k2) + 1]; e++;
    }
  }
  const cellRGB = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) { const c = Math.round(value[i] * 255) * 4; cellRGB.set([LUT[c], LUT[c + 1], LUT[c + 2], 255], i * 4); }
  const tcol = new Uint8Array(nTri * 4);
  const paint = (selMask) => {
    for (let v = 0; v < nTri; v++) {
      const c = cellOf[v];
      if (selMask && selMask[c]) { tcol[4 * v] = SEL_RGB[0]; tcol[4 * v + 1] = SEL_RGB[1]; tcol[4 * v + 2] = SEL_RGB[2]; tcol[4 * v + 3] = 255; }
      else { tcol[4 * v] = cellRGB[4 * c]; tcol[4 * v + 1] = cellRGB[4 * c + 1]; tcol[4 * v + 2] = cellRGB[4 * c + 2]; tcol[4 * v + 3] = 255; }
    }
  };
  paint(null);
  const locP = gl.getAttribLocation(prog, "a_pos"), locC = gl.getAttribLocation(prog, "a_col");
  const vaoT = gl.createVertexArray(); gl.bindVertexArray(vaoT);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf(gl, tpos)); gl.enableVertexAttribArray(locP); gl.vertexAttribPointer(locP, 2, gl.FLOAT, false, 0, 0);
  const colBuf = buf(gl, tcol, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(locC); gl.vertexAttribPointer(locC, 4, gl.UNSIGNED_BYTE, true, 0, 0);
  const vaoL = gl.createVertexArray(); gl.bindVertexArray(vaoL);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf(gl, lpos)); gl.enableVertexAttribArray(locP); gl.vertexAttribPointer(locP, 2, gl.FLOAT, false, 0, 0);
  gl.disableVertexAttribArray(locC);
  gl.useProgram(prog);
  gl.uniform2f(gl.getUniformLocation(prog, "u_half"), W / 2, H / 2);
  const uC = gl.getUniformLocation(prog, "u_center"), uS = gl.getUniformLocation(prog, "u_scale");
  let view = null;
  return Object.assign(g, {
    setView(v) { view = v; },
    setSelection(s) {
      paint(s ? s.mask : null);
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, tcol);
    },
    draw() {
      clear(gl);
      gl.useProgram(prog);
      gl.uniform2f(uC, view.cx, view.cy); gl.uniform2f(uS, view.sx, view.sy);
      gl.bindVertexArray(vaoT); gl.drawArrays(gl.TRIANGLES, 0, nTri);
      gl.vertexAttrib4f(locC, 1, 1, 1, 1);
      gl.bindVertexArray(vaoL); gl.drawArrays(gl.LINES, 0, nEdge);
    },
  });
}

function section(data, host) {
  const g = makeGL(host); const gl = g.gl;
  const { nx, ny, val8 } = data;
  const prog = program(gl, `#version 300 es
${VS_XFORM}
in vec2 a_corner; out vec2 v_uv; out float v_wx;
uniform vec2 u_img;
void main() {
  vec2 w = vec2(a_corner.x * u_img.x, -a_corner.y * u_img.y);
  v_uv = a_corner; v_wx = w.x; gl_Position = toClip(w);
}`, `#version 300 es
precision highp float;
in vec2 v_uv; in float v_wx; out vec4 o;
uniform sampler2D u_val; uniform sampler2D u_lut; uniform vec2 u_sel; uniform vec3 u_selc;
void main() {
  float v = texture(u_val, v_uv).r;
  vec3 c = texture(u_lut, vec2(v, 0.5)).rgb;
  if (v_wx >= u_sel.x && v_wx < u_sel.y) c = mix(c, u_selc, 0.35);
  o = vec4(c, 1.0);
}`);
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const l = gl.getAttribLocation(prog, "a_corner");
  gl.bindBuffer(gl.ARRAY_BUFFER, buf(gl, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1])));
  gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
  gl.useProgram(prog);
  lutTexture(gl, 1);
  gl.activeTexture(gl.TEXTURE0);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, nx, ny, 0, gl.RED, gl.UNSIGNED_BYTE, val8);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(prog, "u_val"), 0);
  gl.uniform1i(gl.getUniformLocation(prog, "u_lut"), 1);
  gl.uniform2f(gl.getUniformLocation(prog, "u_half"), W / 2, H / 2);
  gl.uniform2f(gl.getUniformLocation(prog, "u_img"), nx, ny);
  gl.uniform3fv(gl.getUniformLocation(prog, "u_selc"), c01(SEL_RGB));
  const uC = gl.getUniformLocation(prog, "u_center"), uS = gl.getUniformLocation(prog, "u_scale"), uSel = gl.getUniformLocation(prog, "u_sel");
  let view = null, sel = null;
  return Object.assign(g, {
    setView(v) { view = v; },
    setSelection(s) { sel = s; },
    draw() {
      clear(gl);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.uniform2f(uC, view.cx, view.cy); gl.uniform2f(uS, view.sx, view.sy);
      if (sel && sel.count > 0) gl.uniform2f(uSel, sel.i0, sel.i1 + 1); else gl.uniform2f(uSel, -1, -1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  });
}

export async function create(viewName, data, host) {
  if (viewName === "points") return points(data, host);
  if (viewName === "polygons") return polygons(data, host);
  if (viewName === "section") return section(data, host);
  throw new Error("unknown view " + viewName);
}

function pointsInstanced(data, host) {
  const g = makeGL(host); const gl = g.gl;
  const prog = program(gl, `#version 300 es
${VS_XFORM}
in vec2 a_corner; in vec2 a_pos; in float a_val; in float a_flag; in float a_sel;
uniform float u_size; uniform sampler2D u_lut; uniform vec3 u_flagc; uniform vec3 u_selc;
out vec4 v_color;
void main() {
  vec4 c0 = toClip(a_pos);
  gl_Position = c0 + vec4(a_corner * u_size / u_half, 0.0, 0.0);
  vec3 c = texture(u_lut, vec2(a_val, 0.5)).rgb;
  c = mix(c, u_flagc, a_flag); c = mix(c, u_selc, a_sel);
  v_color = vec4(c, 1.0);
}`, `#version 300 es
precision mediump float; in vec4 v_color; out vec4 o; void main() { o = v_color; }`);
  const { n, x, y, value, flag } = data;
  const pos = new Float32Array(2 * n), val8 = new Uint8Array(n);
  for (let i = 0; i < n; i++) { pos[2 * i] = x[i]; pos[2 * i + 1] = y[i]; val8[i] = Math.round(value[i] * 255); }
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const attr = (name, b, size, type, norm, div) => {
    const l = gl.getAttribLocation(prog, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, type, norm, 0, 0); gl.vertexAttribDivisor(l, div);
  };
  attr("a_corner", buf(gl, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5])), 2, gl.FLOAT, false, 0);
  attr("a_pos", buf(gl, pos), 2, gl.FLOAT, false, 1);
  attr("a_val", buf(gl, val8), 1, gl.UNSIGNED_BYTE, true, 1);
  attr("a_flag", buf(gl, flag), 1, gl.UNSIGNED_BYTE, false, 1);
  const selBuf = buf(gl, new Uint8Array(n), gl.DYNAMIC_DRAW);
  attr("a_sel", selBuf, 1, gl.UNSIGNED_BYTE, false, 1);
  gl.useProgram(prog);
  lutTexture(gl, 0);
  gl.uniform1i(gl.getUniformLocation(prog, "u_lut"), 0);
  gl.uniform3fv(gl.getUniformLocation(prog, "u_flagc"), c01(FLAG_RGB));
  gl.uniform3fv(gl.getUniformLocation(prog, "u_selc"), c01(SEL_RGB));
  gl.uniform1f(gl.getUniformLocation(prog, "u_size"), PX * 2); // clip-space half-extent trick: corner * size / half
  gl.uniform2f(gl.getUniformLocation(prog, "u_half"), W / 2, H / 2);
  const uC = gl.getUniformLocation(prog, "u_center"), uS = gl.getUniformLocation(prog, "u_scale");
  let view = null;
  return Object.assign(g, {
    setView(v) { view = v; },
    setSelection(s) { gl.bindBuffer(gl.ARRAY_BUFFER, selBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, s ? s.mask : new Uint8Array(n)); },
    draw() {
      clear(gl);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.uniform2f(uC, view.cx, view.cy); gl.uniform2f(uS, view.sx, view.sy);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    },
  });
}
