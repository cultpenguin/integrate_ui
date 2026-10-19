// Candidate: deck.gl. ScatterplotLayer (binary attributes), PolygonLayer (accessor data), BitmapLayer + SolidPolygonLayer.
import { Deck, OrthographicView } from "@deck.gl/core";
import { ScatterplotLayer, PolygonLayer, BitmapLayer, SolidPolygonLayer } from "@deck.gl/layers";
import { W, H, LUT, FLAG_RGB, SEL_RGB } from "./common.js";

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

function toViewState(v) {
  return { target: [v.cx, v.cy, 0], zoomX: Math.log2(v.sx), zoomY: Math.log2(v.sy) };
}

async function makeDeck(host, layers, initialView, extra = {}) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:absolute;left:0;top:0;width:1200px;height:800px";
  host.appendChild(canvas);
  const state = { afterCount: 0, waiter: null };
  const deck = new Deck({
    canvas, width: W, height: H,
    views: new OrthographicView({ id: "ortho", flipY: false }),
    viewState: toViewState(initialView),
    controller: false,
    useDevicePixels: false,
    layers,
    deviceProps: { webgl: { antialias: false, alpha: false, preserveDrawingBuffer: true } },
    onAfterRender: () => { state.afterCount++; if (state.waiter) { const w = state.waiter; state.waiter = null; w(); } },
    ...extra,
  });
  const t0 = performance.now();
  for (;;) {
    await nextFrame();
    if (deck.isInitialized && state.afterCount > 0) {
      const ls = deck.layerManager ? deck.layerManager.getLayers() : [];
      if (ls.length && ls.every((l) => l.isLoaded)) break;
    }
    if (performance.now() - t0 > 120000) throw new Error("deck init timeout");
  }
  const gl = deck.device.gl;
  const px1 = new Uint8Array(4);
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    canvas, deck, gl, state,
    sync() { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1); },
    // deck.gl re-renders by itself on the next animation frame after setProps({layers}); wait for that frame
    // instead of forcing a second one (an explicit redraw on top would double the cost).
    async applySelection(sel) {
      const p = new Promise((res) => { state.waiter = res; });
      this.setSelection(sel);
      let timer;
      await Promise.race([p, new Promise((res) => { timer = setTimeout(res, 30000); })]);
      clearTimeout(timer);
      this.sync();
    },
    readFrame() { const a = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, a); return a; },
    destroy() { deck.finalize(); canvas.remove(); },
    info() { return { api: "deck.gl 9.4.0 (luma.gl WebGL2)", renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) }; },
  };
}

async function points(data, host, initialView) {
  const { n, x, y, value, flag } = data;
  const pos = new Float32Array(3 * n); // deck wants size 3 for instance positions; z = 0
  const base = new Uint8Array(4 * n);
  for (let i = 0; i < n; i++) {
    pos[3 * i] = x[i]; pos[3 * i + 1] = y[i];
    if (flag[i]) { base[4 * i] = FLAG_RGB[0]; base[4 * i + 1] = FLAG_RGB[1]; base[4 * i + 2] = FLAG_RGB[2]; }
    else { const c = Math.round(value[i] * 255) * 4; base[4 * i] = LUT[c]; base[4 * i + 1] = LUT[c + 1]; base[4 * i + 2] = LUT[c + 2]; }
    base[4 * i + 3] = 255;
  }
  const colors = new Uint8Array(base); // working copy, mutated in place on selection
  const dataObj = { length: n, attributes: { getPosition: { value: pos, size: 3 }, getFillColor: { value: colors, size: 4, normalized: true } } };
  let ver = 0;
  // diagnostic switches (URL ?deck=nopick,noaa,noblend), default = layer as shipped
  const flags = (new URLSearchParams(location.search).get("deck") || "").split(",");
  const mk = () => new ScatterplotLayer({
    id: "pts", data: dataObj, pickable: !flags.includes("nopick"),
    radiusUnits: "pixels", getRadius: 2,
    ...(flags.includes("noaa") ? { antialiasing: false } : {}),
    ...(flags.includes("noblend") ? { parameters: { blend: false, depthWriteEnabled: false, depthCompare: "always" } } : {}),
    updateTriggers: { getFillColor: ver },
  });
  const r = await makeDeck(host, [mk()], initialView);
  let view = initialView;
  return Object.assign(r, {
    setView(v) { view = v; },
    setSelection(s) {
      colors.set(base);
      if (s) { const idx = s.idx; for (let k = 0; k < idx.length; k++) { const o = 4 * idx[k]; colors[o] = SEL_RGB[0]; colors[o + 1] = SEL_RGB[1]; colors[o + 2] = SEL_RGB[2]; } }
      dataObj.attributes.getFillColor = { value: colors, size: 4, normalized: true }; // new descriptor => re-upload
      ver++;
      r.deck.setProps({ layers: [mk()] });
    },
    draw() { r.deck.setProps({ viewState: toViewState(view) }); r.deck.redraw("measure"); },
    // native GPU picking, alternative to the CPU scan (variant measured separately)
    pickRect(rect) {
      const x0 = Math.min(rect.x0, rect.x1), y0 = Math.min(rect.y0, rect.y1);
      return r.deck.pickObjects({ x: x0, y: y0, width: Math.abs(rect.x1 - rect.x0), height: Math.abs(rect.y1 - rect.y0), layerIds: ["pts"] });
    },
  });
}

async function polygons(data, host, initialView) {
  const { n, verts, start, value } = data;
  const items = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = start[i], e = start[i + 1];
    const ring = new Array(e - a);
    for (let k = a; k < e; k++) ring[k - a] = [verts[2 * k], verts[2 * k + 1]];
    const c = Math.round(value[i] * 255) * 4;
    items[i] = { polygon: ring, i, color: [LUT[c], LUT[c + 1], LUT[c + 2], 255] };
  }
  let selMask = null, ver = 0;
  const flagsP = (new URLSearchParams(location.search).get("deck") || "").split(",");
  const mk = () => new PolygonLayer({
    id: "cells", data: items,
    getPolygon: (d) => d.polygon,
    getFillColor: (d) => (selMask && selMask[d.i] ? [SEL_RGB[0], SEL_RGB[1], SEL_RGB[2], 255] : d.color),
    getLineColor: [255, 255, 255, 255], getLineWidth: 1, lineWidthUnits: "pixels",
    stroked: !flagsP.includes("nostroke"), filled: true, extruded: false,
    updateTriggers: { getFillColor: ver },
  });
  const r = await makeDeck(host, [mk()], initialView);
  let view = initialView;
  return Object.assign(r, {
    setView(v) { view = v; },
    setSelection(s) { selMask = s ? s.mask : null; ver++; r.deck.setProps({ layers: [mk()] }); },
    draw() { r.deck.setProps({ viewState: toViewState(view) }); r.deck.redraw("measure"); },
  });
}

async function section(data, host, initialView) {
  const { nx, ny, rgba } = data;
  const image = new ImageData(rgba, nx, ny);
  const mk = (sel) => [
    new BitmapLayer({
      id: "sec", image, bounds: [0, -ny, nx, 0],
      textureParameters: { minFilter: "nearest", magFilter: "nearest", mipmapFilter: "none" },
    }),
    new SolidPolygonLayer({
      id: "selband", data: sel && sel.count > 0 ? [{ p: [[sel.i0, 0], [sel.i1 + 1, 0], [sel.i1 + 1, -ny], [sel.i0, -ny]] }] : [],
      getPolygon: (d) => d.p, getFillColor: [SEL_RGB[0], SEL_RGB[1], SEL_RGB[2], 89],
    }),
  ];
  const r = await makeDeck(host, mk(null), initialView);
  let view = initialView;
  return Object.assign(r, {
    setView(v) { view = v; },
    setSelection(s) { r.deck.setProps({ layers: mk(s) }); },
    draw() { r.deck.setProps({ viewState: toViewState(view) }); r.deck.redraw("measure"); },
  });
}

export async function create(viewName, data, host, initialView) {
  if (viewName === "points") return points(data, host, initialView);
  if (viewName === "polygons") return polygons(data, host, initialView);
  if (viewName === "section") return section(data, host, initialView);
  throw new Error("unknown view " + viewName);
}
