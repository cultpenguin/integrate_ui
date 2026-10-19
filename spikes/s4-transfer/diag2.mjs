// Diagnostic 2 (fix round 1): raw soundings body padded/trimmed by N bytes, identity and gzip, plus Arrow reference.
// Is the raw slowdown tied to a round body size (20,000,000) or to something else?
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import path from "node:path"; import { fileURLToPath } from "node:url";
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const server = spawn("uv", ["run", "--with", "msgpack", "--with", "pyarrow", "python", "spikes/s4-transfer/server.py", "--port", "8767"], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"] });
for (let i = 0; i < 200; i++) { try { if ((await fetch("http://127.0.0.1:8767/info")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const browser = await chromium.launch({ headless: true, channel: "chromium" });
const page = await (await browser.newContext()).newPage(); await page.goto("http://127.0.0.1:8767/");
const urls = [["arrow identity", "/array/soundings.arrow"], ["arrow gzip", "/array/soundings.arrow?gzip=1"]];
for (const enc of ["", "&gzip=1"]) for (const pad of [-10000000, -5000000, -1000000, -4, 0, 1, 648, 1000000, 5000000]) urls.push([`raw pad=${pad}${enc ? " gzip" : " identity"}`, `/array/soundings.raw?pad=${pad}${enc}`]);
for (const [k, u] of urls) {
  const r = await page.evaluate(async (u) => { const out = []; let n = 0; for (let i = 0; i < 6; i++) { const t0 = performance.now(); const b = await (await fetch(u, { cache: "no-store" })).arrayBuffer(); out.push(performance.now() - t0); n = b.byteLength; } return { n, t: out.slice(1) }; }, u);
  r.t.sort((a, b) => a - b); if (r.n < 1000) throw new Error("bad response for " + u);
  console.log(k.padEnd(24), "body bytes", String(r.n).padStart(9), "decoded; median ms", r.t[2].toFixed(1), "min", r.t[0].toFixed(1), "max", r.t[4].toFixed(1));
}
await browser.close(); server.kill("SIGTERM");
