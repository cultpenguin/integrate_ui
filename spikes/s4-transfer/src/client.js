import { decode } from "@msgpack/msgpack";
import { tableFromIPC } from "apache-arrow";

const ms = () => performance.now();

// Each decoder returns { cols: Float32Array[] } (soundings: 5 columns of 1e6; section: 1 array of 2000*100).
async function load(name, fmt, gz) {
  const url = `/array/${name}.${fmt}${gz ? "?gzip=1" : ""}`;
  const t0 = ms();
  const res = await fetch(url, { cache: "no-store" });
  let out, tFetch;
  if (fmt === "json") {
    const text = await res.text(); // network + gunzip + utf8 decode
    tFetch = ms();
    const j = JSON.parse(text);
    out = name === "soundings" ? j.data.map((c) => Float32Array.from(c)) : [Float32Array.from(j.data.flat())];
  } else if (fmt === "msgpack") {
    const buf = await res.arrayBuffer();
    tFetch = ms();
    const j = decode(new Uint8Array(buf));
    out = name === "soundings" ? j.data.map((c) => Float32Array.from(c)) : [Float32Array.from(j.data.flat())];
  } else if (fmt === "arrow") {
    const buf = await res.arrayBuffer();
    tFetch = ms();
    const t = tableFromIPC(new Uint8Array(buf));
    if (name === "soundings") out = t.schema.fields.map((_, i) => t.getChildAt(i).toArray());
    else out = [t.getChildAt(0).getChildAt(0).toArray()]; // FixedSizeList -> flat float32 child
  } else {
    const meta = JSON.parse(res.headers.get("X-Array-Meta"));
    const buf = await res.arrayBuffer();
    tFetch = ms();
    if (meta.endianness !== "little") throw new Error("big-endian payload not supported");
    const n = meta.shape.reduce((a, b) => a * b, 1);
    const all = new Float32Array(buf, 0, n); // zero-copy view
    out = name === "soundings" ? meta.shape[0] === 5 && Array.from({ length: 5 }, (_, i) => all.subarray(i * meta.shape[1], (i + 1) * meta.shape[1])) : [all];
  }
  const t1 = ms();
  return { cols: out, fetch_ms: tFetch - t0, decode_ms: t1 - tFetch, total_ms: t1 - t0, wire_bytes_hint: res.headers.get("content-length") };
}

function checksum(cols) {
  let s0 = 0, s = 0;
  for (let c = 0; c < cols.length; c++) { const a = cols[c]; for (let i = 0; i < a.length; i++) { s += a[i]; if (c === 0) s0 += a[i]; } }
  const first = cols[0][0], lastA = cols[cols.length - 1], last = lastA[lastA.length - 1];
  return { first, last, sum64: s, col0_sum64: s0, n: cols.reduce((a, c) => a + c.length, 0) };
}

async function gc() { if (globalThis.gc) { globalThis.gc(); await new Promise((r) => setTimeout(r, 50)); globalThis.gc(); } }
const heap = () => (performance.memory ? performance.memory.usedJSHeapSize : null);

// One measured run in this (fresh) page.
globalThis.runOne = async (name, fmt, gz) => {
  await gc();
  const h0 = heap();
  const r = await load(name, fmt, gz);
  const h1 = heap(); // right after decode, result still referenced (not a true peak)
  const cs = checksum(r.cols);
  const raw0 = r.cols[0];
  return { ...r, cols: undefined, heap_before: h0, heap_after_decode: h1, cs, view_offset0: raw0.byteOffset, view_buffer_bytes: raw0.buffer.byteLength, view_len: raw0.length };
};
globalThis.runSlices = async () => {
  const out = {};
  const full = await (await fetch("/array/section.raw", { cache: "no-store" })).arrayBuffer();
  const fa = new Float32Array(full);
  // viewport query: rows=500:700
  const r1 = await fetch("/array/section.raw?rows=500:700");
  const m1 = JSON.parse(r1.headers.get("X-Array-Meta"));
  const s1 = new Float32Array(await r1.arrayBuffer());
  out.rows_ok = s1.length === 200 * 100 && s1.every((v, i) => v === fa[500 * 100 + i]);
  out.rows_meta = m1;
  // HTTP Range: bytes of row 10 (floats 1000..1099)
  const r2 = await fetch("/array/section.raw", { headers: { Range: `bytes=${1000 * 4}-${1100 * 4 - 1}` }, cache: "no-store" });
  const s2 = new Float32Array(await r2.arrayBuffer());
  out.range_status = r2.status; out.range_content_range = r2.headers.get("content-range");
  out.range_ok = s2.length === 100 && s2.every((v, i) => v === fa[1000 + i]);
  // conditional: ETag + If-None-Match
  const r3 = await fetch("/array/section.raw", { cache: "no-store" });
  const etag = r3.headers.get("etag");
  const r4 = await fetch("/array/section.raw", { headers: { "If-None-Match": etag }, cache: "no-store" });
  out.etag = etag; out.cache_control = r3.headers.get("cache-control"); out.inm_status = r4.status;
  // browser HTTP cache honours immutable: second default-cache fetch should not hit the server
  const t = performance.now(); await (await fetch("/array/section.raw")).arrayBuffer();
  const t2 = performance.now(); await (await fetch("/array/section.raw")).arrayBuffer();
  out.default_cache_ms = [t2 - t, performance.now() - t2];
  // unaligned view: a slice at a non-multiple-of-4 byte offset cannot be a Float32Array
  try { new Float32Array(full, 2, 10); out.unaligned = "ok"; } catch (e) { out.unaligned = String(e.name + ": " + e.message); }
  return out;
};
globalThis.ready = true;
