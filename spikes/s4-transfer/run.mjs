// Spike S4 harness. Usage: node run.mjs [--reps 3] [--port 8765] [--out results/results.json]
// Starts server.py itself (from the repo root, via uv), measures in headless Chromium, asserts sanity,
// exits non-zero on any failed assertion or run failure.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i >= 0 ? argv[i + 1] : d; };
const REPS = Number(opt("reps", 3)), PORT = Number(opt("port", 8765));
const OUT = opt("out", "results/results.json");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const BASE = `http://127.0.0.1:${PORT}`;
const RUN_TIMEOUT_MS = 240_000;

const failures = [];
const check = (cond, msg) => { if (!cond) { failures.push(msg); console.error("ASSERT FAILED:", msg); } };

const server = spawn("uv", ["run", "--with", "msgpack", "--with", "pyarrow", "python", "spikes/s4-transfer/server.py", "--port", String(PORT)], { cwd: REPO, stdio: ["ignore", "inherit", "inherit"] });
let browser;
const cleanup = async () => { try { await browser?.close(); } catch {} server.kill("SIGTERM"); };
process.on("exit", () => server.kill("SIGTERM"));

async function waitInfo() {
  for (let i = 0; i < 300; i++) { try { const r = await fetch(BASE + "/info"); if (r.ok) return await r.json(); } catch {} await new Promise((r) => setTimeout(r, 500)); }
  throw new Error("server did not start");
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const stat = (a) => ({ median: +med(a).toFixed(1), min: +Math.min(...a).toFixed(1), max: +Math.max(...a).toFixed(1) });

try {
  const info = await waitInfo();
  browser = await chromium.launch({ headless: true, channel: "chromium", args: ["--enable-precise-memory-info", "--js-flags=--expose-gc", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"] });
  const results = { date: new Date().toISOString(), browser: browser.version(), reps: REPS, loopback_only: true, info, runs: [] };
  const sums = {};
  for (const name of ["section", "soundings"]) {
    for (const enc of ["identity", "gzip"]) {
      for (const fmt of opt("order", "raw,arrow,msgpack,json").split(",")) {
        const gz = enc === "gzip";
        const one = async () => {
          const ctx = await browser.newContext(); const page = await ctx.newPage();
          try {
            await page.goto(BASE + "/"); await page.waitForFunction("globalThis.ready === true");
            return await Promise.race([
              page.evaluate(([n, f, g]) => globalThis.runOne(n, f, g), [name, fmt, gz]),
              new Promise((_, rej) => setTimeout(() => rej(new Error("run timeout")), RUN_TIMEOUT_MS)),
            ]);
          } finally { await ctx.close().catch(() => {}); }
        };
        const rec = { dataset: name, format: fmt, encoding: enc, wire_bytes: info[name].sizes[`${fmt}_${enc}`] };
        try {
          await one(); // discarded warm-up
          const rs = []; for (let i = 0; i < REPS; i++) rs.push(await one());
          rec.total_ms = stat(rs.map((r) => r.total_ms)); rec.fetch_ms = stat(rs.map((r) => r.fetch_ms)); rec.decode_ms = stat(rs.map((r) => r.decode_ms));
          rec.heap_delta_MB = stat(rs.map((r) => (r.heap_after_decode - r.heap_before) / 1e6));
          rec.view = { byteOffset: rs[0].view_offset0, bufferBytes: rs[0].view_buffer_bytes, len: rs[0].view_len };
          const cs = rs[0].cs; rec.cs = cs;
          const e = info[name];
          check(cs.first === e.first && cs.last === e.last, `${name}/${fmt}/${enc}: first/last differ from seed (${cs.first},${cs.last} vs ${e.first},${e.last})`);
          check(Math.abs(cs.sum64 - e.sum64) <= 1e-9 * Math.abs(e.sum64), `${name}/${fmt}/${enc}: sum differs ${cs.sum64} vs ${e.sum64}`);
          const key = name; sums[key] ??= cs; check(cs.sum64 === sums[key].sum64 && cs.col0_sum64 === sums[key].col0_sum64 && cs.n === sums[key].n, `${name}/${fmt}/${enc}: checksum differs across formats`);
          check(rs.every((r) => r.cs.sum64 === cs.sum64), `${name}/${fmt}/${enc}: checksum differs across reps`);
        } catch (err) { rec.failure = String(err.message || err); failures.push(`${name}/${fmt}/${enc}: ${rec.failure}`); }
        results.runs.push(rec);
        console.log(name, fmt, enc, rec.failure ? "FAIL " + rec.failure : `wire=${rec.wire_bytes} total=${JSON.stringify(rec.total_ms)} decode=${JSON.stringify(rec.decode_ms)} heapMB=${JSON.stringify(rec.heap_delta_MB)}`);
      }
    }
  }
  // slice / cache behaviour
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.goto(BASE + "/"); await page.waitForFunction("globalThis.ready === true");
  results.slices = await page.evaluate(() => globalThis.runSlices());
  console.log("slices", JSON.stringify(results.slices));
  const s = results.slices;
  check(s.rows_ok && s.range_ok && s.range_status === 206 && s.inm_status === 304, "slice/range/etag behaviour");
  check(typeof s.unaligned === "string" && s.unaligned.startsWith("RangeError"), "unaligned Float32Array view should throw RangeError");
  results.failures = failures;
  writeFileSync(path.join(HERE, OUT), JSON.stringify(results, null, 1));
} catch (e) { console.error(e); failures.push(String(e)); }
await cleanup();
console.log(failures.length ? `FAILED (${failures.length})` : "OK: all sanity assertions passed");
process.exit(failures.length ? 1 : 0);
