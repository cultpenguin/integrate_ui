// In-page measurement harness shared by all candidates. Exposes window.__spike for the Playwright driver.
import {
  W, H, makeData, fitView, fitViewUniform, panView, zoomView,
  brushPoints, brushPolys, brushSection, median, pct,
} from "./common.js";

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const yieldMacro = () => new Promise((res) => { const c = new MessageChannel(); c.port1.onmessage = () => res(); c.port2.postMessage(0); });
const round = (v, d = 3) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

// brush rectangle sizes as fractions of the viewport (area about 1 %, 9 %, 49 %) and per-drag offsets
export const RECTS = { small: [0.1, 0.1], medium: [0.3, 0.3], large: [0.7, 0.7] };
export const OFFSETS = [[0, 0], [40, -30], [-50, 20]];
export function rectFor(size, j) {
  const [fw, fh] = RECTS[size];
  const [ox, oy] = OFFSETS[j % OFFSETS.length];
  const w = fw * W, h = fh * H;
  return { x0: W / 2 + ox - w / 2, y0: H / 2 + oy - h / 2, x1: W / 2 + ox + w / 2, y1: H / 2 + oy + h / 2 };
}

export function install(candidate, create) {
  const host = document.getElementById("host");
  const S = { r: null, data: null, fit: null, view: null, size: 0, log: [], dropped: 0 };

  // completion probe: sync for the default candidates, awaited for the variants that provide syncAsync
  async function completion() { if (S.r.syncAsync) await S.r.syncAsync(); else S.r.sync(); }

  function summarize(a) {
    return { n: a.length, med: round(median(a)), p95: round(pct(a, 95)), min: round(Math.min(...a)), max: round(Math.max(...a)) };
  }
  function setScript(kind, k, K) { return kind === "pan" ? panView(S.fit, k, K) : zoomView(S.fit, k, K); }

  // measure A: paced by requestAnimationFrame, no forced completion
  async function passA(kind, K, maxMs) {
    const ts = [], js = [];
    let k = 0;
    const t_begin = performance.now();
    await new Promise((res) => {
      function step(t) {
        const t0 = performance.now();
        S.r.setView(setScript(kind, k, K)); S.r.draw();
        js.push(performance.now() - t0); ts.push(t);
        k++;
        if (k >= K || (performance.now() - t_begin > maxMs && k >= 3)) res();
        else requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    });
    const dt = ts.slice(1).map((t, i) => t - ts[i]);
    const fps = ts.length > 1 ? ((ts.length - 1) / (ts[ts.length - 1] - ts[0])) * 1000 : null;
    return { frames: ts.length, fps: round(fps, 2), dt: summarize(dt), js: summarize(js) };
  }
  // measure B: draw then force completion, back to back (no vsync pacing)
  async function passB(kind, K, maxMs) {
    const cost = [], js = [];
    const t_begin = performance.now();
    for (let k = 0; k < K; k++) {
      const t0 = performance.now();
      S.r.setView(setScript(kind, k, K)); S.r.draw();
      const t1 = performance.now();
      if (S.r.syncAsync) await S.r.syncAsync(); else S.r.sync();
      const t2 = performance.now();
      js.push(t1 - t0); cost.push(t2 - t0);
      if (performance.now() - t_begin > maxMs && k >= 2) break;
      await yieldMacro();
    }
    const m = median(cost);
    return { frames: cost.length, cost: summarize(cost), js: summarize(js), implied_fps: round(1000 / m, 2) };
  }

  // ---- brush ----
  const B = { overlay: null, drag: null, latest: null, rafPending: false, upResolve: null, upPromise: null, checkNext: false, rectTag: "", live: true };
  function computeSel(rect) {
    if (S.viewName === "points") return brushPoints(S.data, S.fit, rect, S.mask);
    if (S.viewName === "polygons") return brushPolys(S.data, S.fit, rect, S.mask);
    return brushSection(S.data, S.fit, rect);
  }
  async function applySel(sel) {
    if (S.r.applySelection) await S.r.applySelection(sel);
    else { S.r.setSelection(sel); S.r.draw(); await completion(); }
  }
  async function processJob(j) {
    const tc0 = performance.now();
    const sel = computeSel(j.rect);
    const tc1 = performance.now();
    await applySel(sel);
    const t2 = performance.now();
    const entry = {
      kind: j.kind, tag: j.tag, count: sel.count,
      lat_handler: t2 - j.t0, lat_event: t2 - j.evTs, wait_ms: tc0 - j.t0, compute_ms: tc1 - tc0, draw_ms: t2 - tc1,
    };
    if (j.check && !S.r.deferChecks) {
      const f = S.r.readFrame();
      let orange = 0;
      for (let i = 0; i < f.length; i += 4) if (f[i] > 230 && f[i + 1] > 90 && f[i + 1] < 160 && f[i + 2] < 60) orange++;
      entry.orange_px = orange;
    }
    S.log.push(entry);
    if (j.kind === "up" && B.upResolve) { B.upResolve(); B.upResolve = null; }
  }
  async function tick() {
    const j = B.latest; B.latest = null;
    if (j) await processJob(j);
    B.rafPending = false;
    if (B.latest) { B.rafPending = true; requestAnimationFrame(tick); }
  }
  function schedule(job) {
    if (B.latest && B.latest.kind === "move") S.dropped++;
    B.latest = job;
    if (!B.rafPending) { B.rafPending = true; requestAnimationFrame(tick); }
  }
  function rectOf(e) {
    return { x0: B.drag.x0, y0: B.drag.y0, x1: e.offsetX, y1: e.offsetY };
  }
  async function brushSetup() {
    S.r.setView(S.fit); S.r.draw(); await completion();
    S.mask = S.viewName === "section" ? null : new Uint8Array(S.viewName === "points" ? S.data.n : S.data.n);
    const o = document.createElement("div");
    o.style.cssText = "position:absolute;left:0;top:0;width:1200px;height:800px;touch-action:none";
    host.appendChild(o);
    B.overlay = o;
    o.addEventListener("pointerdown", (e) => {
      B.drag = { x0: e.offsetX, y0: e.offsetY };
      B.upPromise = new Promise((res) => { B.upResolve = res; });
    });
    o.addEventListener("pointermove", (e) => {
      if (!B.drag || !B.live) return;
      schedule({ kind: "move", rect: rectOf(e), t0: performance.now(), evTs: e.timeStamp, tag: B.rectTag });
    });
    o.addEventListener("pointerup", (e) => {
      if (!B.drag) return;
      const check = B.checkNext; B.checkNext = false;
      schedule({ kind: "up", rect: rectOf(e), t0: performance.now(), evTs: e.timeStamp, tag: B.rectTag, check });
      B.drag = null;
    });
    return true;
  }

  window.__spike = {
    candidate, _S: S,
    async start(cfg) {
      S.viewName = cfg.view; S.size = cfg.size;
      const nav = performance.getEntriesByType("navigation")[0];
      const out = { candidate, view: cfg.view, size: cfg.size };
      out.load_ms = round(nav.domContentLoadedEventEnd);
      const g0 = performance.now();
      S.data = makeData(cfg.view, cfg.size);
      out.gen_ms = round(performance.now() - g0);
      out.n = S.data.n ?? S.data.nx * S.data.ny;
      S.fit = cfg.view === "section" ? fitView(S.data.extent) : fitViewUniform(S.data.extent);
      await nextFrame();
      const t0 = performance.now();
      S.r = await S.createFn(cfg.view, S.data, host, S.fit);
      out.create_ms = round(performance.now() - t0);
      S.r.setView(S.fit); S.r.draw(); await completion();
      await nextFrame();
      out.first_ms = round(performance.now() - t0);
      out.gl = S.r.info();
      // quick correctness evidence: non-background pixels in the first frame (differs from the corner pixel)
      if (S.r.deferChecks) out.deferred_checks = true; // variants without any readback before the end of the run
      else {
        const f0 = S.r.readFrame();
        let nb = 0;
        for (let i = 0; i < f0.length; i += 4) if (f0[i] !== f0[0] || f0[i + 1] !== f0[1] || f0[i + 2] !== f0[2]) nb++;
        out.nonbg_px = nb;
      }
      // warm-up (not measured): shader/JIT/first-use costs
      const w0 = performance.now();
      for (let k = 0; k < 15; k++) { S.r.setView(panView(S.fit, k, 60)); S.r.draw(); await completion(); await yieldMacro(); if (performance.now() - w0 > 10000 && k >= 1) break; }
      out.panA = await passA("pan", 120, 4000);
      out.zoomA = await passA("zoom", 90, 4000);
      out.panB = await passB("pan", 60, 6000);
      out.zoomB = await passB("zoom", 45, 6000);
      return out;
    },
    brushSetup() { return brushSetup(); },
    // for the variants that defer full-frame readbacks: run once at the very end
    finalCheck() {
      const f = S.r.readFrame();
      let nb = 0;
      for (let i = 0; i < f.length; i += 4) if (f[i] !== f[0] || f[i + 1] !== f[1] || f[i + 2] !== f[2]) nb++;
      return { nonbg_px: nb };
    },
    setCheckNext(v) { B.checkNext = v; },
    setTag(t) { B.rectTag = t; },
    async brushIdle() {
      await Promise.race([B.upPromise, new Promise((_, rej) => setTimeout(() => rej(new Error("brush timeout")), 120000))]);
      await nextFrame();
      return true;
    },
    brushTake() { const l = S.log; const d = S.dropped; S.log = []; S.dropped = 0; return { log: l.map((e) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === "number" ? round(v) : v]))), dropped: d }; },
    async clearSelection() { await applySel(null); return true; },
    // deck.gl only: native GPU picking of a rectangle, as an alternative to the CPU scan
    async pickVariant(reps) {
      if (!S.r.pickRect) return null;
      const res = [];
      for (const size of Object.keys(RECTS)) {
        const pick = [], apply = [], counts = [];
        let failed = null;
        for (let j = 0; j < reps; j++) {
          try {
            const rect = rectFor(size, j);
            const t0 = performance.now();
            const picked = S.r.pickRect(rect);
            const t1 = performance.now();
            const idx = Uint32Array.from(picked, (p) => p.index);
            await applySel({ idx, count: idx.length });
            const t2 = performance.now();
            pick.push(t1 - t0); apply.push(t2 - t1); counts.push(idx.length);
            await applySel(null);
            if (t1 - t0 > 20000) break;
          } catch (e) { failed = String(e && e.message || e); break; }
        }
        res.push({ size, pick_ms: pick.map((v) => round(v)), apply_ms: apply.map((v) => round(v)), counts, failed });
        if (pick.length && Math.max(...pick) > 20000) break; // too slow: do not try larger rectangles
      }
      return res;
    },
  };
  return S;
}

export function register(candidate, create) {
  const S = install(candidate, create);
  S.createFn = create;
}
