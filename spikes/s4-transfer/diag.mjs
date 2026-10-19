// Diagnostic: why is raw bytes ~50 ms slower than Arrow bytes of the same size? Header/content-type variants.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import path from "node:path"; import { fileURLToPath } from "node:url";
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const server = spawn("uv", ["run", "--with", "msgpack", "--with", "pyarrow", "python", "spikes/s4-transfer/server.py", "--port", "8766"], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"] });
for (let i = 0; i < 200; i++) { try { if ((await fetch("http://127.0.0.1:8766/info")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const browser = await chromium.launch({ headless: true, channel: "chromium" });
const page = await (await browser.newContext()).newPage(); await page.goto("http://127.0.0.1:8766/");
const variants = { "arrow.arrow": "/array/soundings.arrow", "raw (default)": "/array/soundings.raw", "raw noaccept": "/array/soundings.raw?noaccept=1", "raw nometa": "/array/soundings.raw?nometa=1", "raw noaccept+nometa": "/array/soundings.raw?noaccept=1&nometa=1",
  "raw ct=arrow-type": "/array/soundings.raw?ct=application/vnd.apache.arrow.stream", "raw ct=text/plain": "/array/soundings.raw?ct=text/plain",
  "arrow route, raw body": "/array/soundings.arrow?body=raw", "raw route, arrow body": "/array/soundings.raw?body=arrow", "raw route, copied raw body": "/array/soundings.raw?body=rawcopy", "raw route, raw+648 zero bytes": "/array/soundings.raw?body=rawpad", "raw route, msgpack body": "/array/soundings.raw?body=msgpack" };
for (const [k, u] of Object.entries(variants)) {
  const t = await page.evaluate(async (u) => { const out = []; for (let i = 0; i < 6; i++) { const t0 = performance.now(); const b = await (await fetch(u, { cache: "no-store" })).arrayBuffer(); out.push(performance.now() - t0); } return out.slice(1); }, u);
  t.sort((a, b) => a - b); console.log(k.padEnd(22), "median ms", t[2].toFixed(1), "min", t[0].toFixed(1), "max", t[4].toFixed(1));
}
await browser.close(); server.kill("SIGTERM");
