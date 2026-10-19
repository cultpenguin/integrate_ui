// Playwright driver for spike S2. Serves dist/ on localhost, runs each configuration in fresh pages, writes JSON.
import { chromium } from "playwright";
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RECTS, rectFor } from "./src/measure.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : "true"]] : a), []));
const mode = args.mode || "swiftshader"; // swiftshader (required numbers) | gpu (optional, labelled separately)
const candidates = (args.candidates || "deck,canvas2d,webgl").split(",");
const views = (args.views || "points,polygons,section").split(",");
const pointSizes = (args.sizes || "100000,1000000").split(",").map(Number);
const reps = Number(args.reps || 5);
const warmups = Number(args.warmups || 1);
const dragsPerSize = Number(args.drags || 3);
const runTimeoutMs = Number(args.timeout || 600000);
const out = args.out || `results/${mode}.json`;
const query = args.query && args.query !== "true" ? args.query : ""; // diagnostic variants, e.g. "?gl=instanced"
const browserKind = args.browser || "chromium"; // chromium = full chromium-1208 in new headless; shell = chromium_headless_shell-1208

const DIST = path.resolve("dist");
const server = http.createServer((req, res) => {
  const f = path.join(DIST, req.url.split("?")[0].replace(/^\//, ""));
  if (!f.startsWith(DIST) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": f.endsWith(".js") ? "text/javascript" : "text/html" });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const launchArgs = ["--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling"];
if (mode === "swiftshader") launchArgs.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
else if (mode === "gpu") launchArgs.push("--use-gl=angle", "--use-angle=" + (args.angle || "gl-egl"), "--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--enable-zero-copy");
const launchOpts = browserKind === "shell" ? { headless: true, args: launchArgs } : { headless: true, channel: "chromium", args: launchArgs };
const browser = await chromium.launch(launchOpts);

const env = {
  date: new Date().toISOString(), mode, query, launchArgs, browserKind,
  chromium: browser.version(), playwright: JSON.parse(readFileSync("node_modules/playwright/package.json", "utf8")).version,
  node: process.version, available_parallelism: os.availableParallelism(), note: args.note && args.note !== "true" ? args.note : "", cpu: os.cpus()[0].model, cores: os.cpus().length, mem_gb: Math.round(os.totalmem() / 2 ** 30),
  loadavg_start: os.loadavg().map((v) => Math.round(v * 100) / 100), reps, warmups, dragsPerSize,
};
try {
  const cdp = await browser.newBrowserCDPSession();
  const si = await cdp.send("SystemInfo.getInfo");
  env.gpu = { devices: si.gpu.devices.map((d) => ({ vendor: d.vendorString, device: d.deviceString, driver: d.driverVendor })), featureStatus: si.gpu.featureStatus, auxAttributes: { glRenderer: si.gpu.auxAttributes?.glRenderer, glVendor: si.gpu.auxAttributes?.glVendor } };
} catch (e) { env.gpu = { error: String(e) }; }
console.log("env", JSON.stringify(env));

function withTimeout(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error("timeout: " + what)), ms); })]).finally(() => clearTimeout(t));
}

async function oneRun(cand, view, size) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + String(e.message || e).slice(0, 300)));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console.error: " + m.text().slice(0, 300)); });
  const t_run = Date.now();
  const res = { errors };
  try {
    await page.goto(`${base}/${cand}.html${query}`, { waitUntil: "load" });
    const cfg = { view, size };
    res.start = await withTimeout(page.evaluate((c) => window.__spike.start(c), cfg), runTimeoutMs, "start");
    // brush
    await page.evaluate(() => window.__spike.brushSetup());
    res.brush = {};
    let first = true;
    let drags = dragsPerSize;
    for (const size_ of Object.keys(RECTS)) {
      const entries = [];
      let dropped = 0;
      for (let j = 0; j < drags; j++) {
        const r = rectFor(size_, j);
        await page.evaluate(([t, chk]) => { window.__spike.setTag(t); window.__spike.setCheckNext(chk); }, [size_, first && size_ === "medium"]);
        await page.mouse.move(r.x0, r.y0);
        await page.mouse.down();
        await page.mouse.move(r.x1, r.y1, { steps: 3 });
        await page.mouse.up();
        await withTimeout(page.evaluate(() => window.__spike.brushIdle()), 150000, "brush " + size_);
        const t = await page.evaluate(() => window.__spike.brushTake());
        entries.push(...t.log); dropped += t.dropped;
        if (t.log.some((e) => e.kind === "up" && e.lat_handler > 1000)) { drags = 1; res.reduced_drags = true; } // very slow candidate: one drag per size
        await page.evaluate(() => window.__spike.clearSelection());
      }
      res.brush[size_] = { entries, dropped };
      if (size_ === "medium") first = false;
    }
    if (res.start.deferred_checks) res.final = await page.evaluate(() => window.__spike.finalCheck());
    if (cand === "deck" && view === "points" && !query) {
      try { res.pick = await withTimeout(page.evaluate((n) => window.__spike.pickVariant(n), size >= 1e6 ? 2 : 3), 300000, "pick"); }
      catch (e) { res.pick_failed = String(e && e.message || e).slice(0, 300); }
    }
  } catch (e) {
    res.failed = String(e && e.message || e).slice(0, 500);
  }
  res.wall_s = Math.round((Date.now() - t_run) / 100) / 10;
  res.loadavg = os.loadavg().map((v) => Math.round(v * 100) / 100);
  await ctx.close().catch(() => {});
  return res;
}

const med = (a) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const rnd = (v, d = 2) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

function aggregate(runs) {
  const ok = runs.filter((r) => !r.failed && r.start);
  if (!ok.length) return { failed: runs.map((r) => r.failed) };
  const g = (f) => ok.map(f);
  const rng = (a) => ({ med: rnd(med(a)), min: rnd(Math.min(...a)), max: rnd(Math.max(...a)) });
  const agg = {
    ok_runs: ok.length,
    load_ms: rng(g((r) => r.start.load_ms)), gen_ms: rng(g((r) => r.start.gen_ms)),
    create_ms: rng(g((r) => r.start.create_ms)), first_ms: rng(g((r) => r.start.first_ms)),
    first_usable_ms: rng(g((r) => r.start.load_ms + r.start.first_ms)),
    nonbg_px: ok[0].final?.nonbg_px ?? ok[0].start.nonbg_px, gl: ok[0].start.gl,
    panA_fps: rng(g((r) => r.start.panA.fps)), zoomA_fps: rng(g((r) => r.start.zoomA.fps)),
    panA_dt_p95: rng(g((r) => r.start.panA.dt.p95)),
    panB_cost_ms: rng(g((r) => r.start.panB.cost.med)), panB_cost_p95: rng(g((r) => r.start.panB.cost.p95)), panB_fps: rng(g((r) => r.start.panB.implied_fps)),
    panB_js_ms: rng(g((r) => r.start.panB.js.med)),
    zoomB_cost_ms: rng(g((r) => r.start.zoomB.cost.med)), zoomB_fps: rng(g((r) => r.start.zoomB.implied_fps)),
    frames: { panA: g((r) => r.start.panA.frames), zoomA: g((r) => r.start.zoomA.frames), panB: g((r) => r.start.panB.frames), zoomB: g((r) => r.start.zoomB.frames) },
    brush: {},
  };
  for (const size_ of Object.keys(RECTS)) {
    const ups = ok.flatMap((r) => (r.brush?.[size_]?.entries || []).filter((e) => e.kind === "up"));
    const moves = ok.flatMap((r) => (r.brush?.[size_]?.entries || []).filter((e) => e.kind === "move"));
    const per_run = ok.map((r) => med((r.brush?.[size_]?.entries || []).filter((e) => e.kind === "up").map((e) => e.lat_handler)));
    agg.brush[size_] = {
      up_n: ups.length, up_lat_handler_med: rnd(med(ups.map((e) => e.lat_handler))), up_lat_handler_max: rnd(Math.max(...ups.map((e) => e.lat_handler))),
      up_lat_event_med: rnd(med(ups.map((e) => e.lat_event))), up_compute_ms_med: rnd(med(ups.map((e) => e.compute_ms)), 3), up_draw_ms_med: rnd(med(ups.map((e) => e.draw_ms))),
      up_wait_ms_med: rnd(med(ups.map((e) => e.wait_ms))),
      per_run_med: per_run.map((v) => rnd(v)), count_med: med(ups.map((e) => e.count)),
      move_n: moves.length, move_lat_handler_med: rnd(med(moves.map((e) => e.lat_handler))), dropped_moves: ok.reduce((a, r) => a + (r.brush?.[size_]?.dropped || 0), 0),
      orange_px: ups.map((e) => e.orange_px).filter((v) => v != null),
    };
  }
  if (ok[0].pick) {
    agg.pick = ["small", "medium", "large"].map((s) => {
      const rows = ok.map((r) => (r.pick || []).find((p) => p.size === s)).filter(Boolean);
      return { size: s, pick_ms_med: rnd(med(rows.flatMap((p) => p.pick_ms))), apply_ms_med: rnd(med(rows.flatMap((p) => p.apply_ms))), count_med: med(rows.flatMap((p) => p.counts)), failed: rows.map((p) => p.failed).filter(Boolean), n: rows.reduce((a, p) => a + p.pick_ms.length, 0) };
    });
  }
  return agg;
}

const results = { env, configs: [] };
for (const cand of candidates) {
  for (const view of views) {
    for (const size of view === "points" ? pointSizes : [view === "polygons" ? 10000 : 200000]) {
      const label = `${cand} ${view} ${view === "section" ? "2000x100" : size}`;
      const runs = [];
      let slowCfg = false;
      for (let i = 0; i < warmups + reps; i++) {
        if (slowCfg && runs.filter((r) => !r.warmup).length >= 2) break; // very slow configuration: 2 measured runs are enough to show it
        const t0 = Date.now();
        const r = await oneRun(cand, view, view === "section" ? 0 : size);
        r.warmup = i < warmups;
        const slow = r.start && r.start.panB.cost.med > 1000;
        if (slow && r.warmup) { r.warmup = false; r.kept_slow_warmup = true; }
        runs.push(r);
        if (slow) { slowCfg = true; }
        console.log(`${label} run ${i} ${r.warmup ? "(warm-up)" : ""} ${r.failed ? "FAILED " + r.failed : "ok"} ${(Date.now() - t0) / 1000}s first_ms=${r.start?.first_ms} panB=${r.start?.panB?.implied_fps} panA=${r.start?.panA?.fps}`);
        if (r.failed && i >= warmups) { /* keep going: the failure is a result */ }
        if (r.failed && i < warmups) break; // do not repeat a configuration that fails on its first run
      }
      const measured = runs.filter((r) => !r.warmup);
      results.configs.push({ candidate: cand, view, size: view === "section" ? "2000x100" : size, aggregate: runs.some((r) => r.failed && r.warmup) ? { failed: runs.map((r) => r.failed) } : aggregate(measured), warmup_first_ms: runs.filter((r) => r.warmup).map((r) => r.start?.first_ms), runs: measured.map((r) => ({ failed: r.failed, errors: r.errors.slice(0, 3), wall_s: r.wall_s, loadavg: r.loadavg, start: r.start && { load_ms: r.start.load_ms, first_ms: r.start.first_ms, create_ms: r.start.create_ms, panA_fps: r.start.panA.fps, zoomA_fps: r.start.zoomA.fps, panB_fps: r.start.panB.implied_fps, panB_cost_med: r.start.panB.cost.med, zoomB_fps: r.start.zoomB.implied_fps } })) });
      env.loadavg_end = os.loadavg().map((v) => Math.round(v * 100) / 100);
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(results));
    }
  }
}
await browser.close();
server.close();
console.log("wrote", out);
