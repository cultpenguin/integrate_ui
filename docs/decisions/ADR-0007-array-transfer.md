# ADR-0007: Array transfer from Python to the browser

## Context

The Tier-2 views (ADR-0005, custom WebGL2 on typed arrays, selection as typed-array masks) need large dense
numeric arrays in the browser as `Float32Array`: per-sounding columns (up to 10^6 soundings x a handful of
columns) and sections (2000 soundings x 100 depth cells). AGENT.md section 3 rule 4 makes the HTTP API
contract-first (`ModuleSpec` to JSON Schema to OpenAPI to a generated TS client), rule 8 makes the project
folder and its files the state, and section 6 sets a first usable paint under 2 s on a 10^5-sounding project.
Phase 0 spike S4 (`spikes/s4-transfer/`, throwaway, not product code) compared four wire formats for the same
seeded float32 payloads, generated at run time (`numpy.random.default_rng(20261019)` and `+1`,
`standard_normal * 100`, full mantissas), nothing committed:

| Format | How it was produced (server) | How it was decoded (browser) |
|--------|------------------------------|------------------------------|
| JSON | `json.dumps` of `array.tolist()` (float32 widened to Python float, so every value is printed as a float64 repr, about 18 characters); columnar for soundings (5 lists of 10^6), a list of rows for the section | `response.text()`, `JSON.parse`, `Float32Array.from` per column |
| msgpack | `msgpack` 1.2.3 `packb(..., use_single_float=True)` of the same lists (5 bytes per value) | `@msgpack/msgpack` 3.1.3 `decode`, `Float32Array.from` per column |
| Arrow IPC | `pyarrow` 26.0.0 stream, 5 float32 columns (soundings) or one `FixedSizeList<float32>[100]` column (section) | `apache-arrow` 21.2.0 `tableFromIPC`, `Column.toArray()` |
| raw | little-endian C-order bytes of the `[5, 10^6]` or `[2000, 100]` array; shape, dtype, endianness, order and alignment in a JSON response header `X-Array-Meta` | `new Float32Array(buffer, 0, n)` (zero-copy view), `subarray` per column |

Soundings are stored column-major (`shape [5, 1000000]`) in all four, so a renderer gets one contiguous
`Float32Array` per attribute. Both encodings of every body (identity and gzip level 6) are computed once at
server start-up and served from memory, so request time contains no server-side encoding.

Machine and software, all on this one Linux machine on 2026-10-19 (same as ADR-0005): AMD Ryzen 7 PRO 6860Z,
16 threads, 30 GB; Node 22.23.2; Chromium 145.0.7632.6 (Playwright `chromium-1208`, `channel: "chromium"`,
`headless: true`, launched with `--enable-precise-memory-info --js-flags=--expose-gc`); `playwright` 1.58.2 and
the packages above installed only inside `spikes/s4-transfer/` (exact pins in its `package.json`); Python deps
from `uv run --with msgpack --with pyarrow` (numpy 2.5.4), nothing added to the repo's `pyproject.toml` or
`src/web/package.json`. No sudo, no system package, no browser download.

How it was measured. Per configuration (dataset x format x encoding): 1 discarded warm-up run and 3 measured
runs, every run in a fresh browser context and page, against a server on `127.0.0.1`. Reported value is the
median over the 3 runs; min and max are in `spikes/s4-transfer/results/results.json`. The widest spread
(max minus min over the median) of any `total` was 12 %.

- `wire`: response body bytes as sent (identity, or after `gzip` level 6), from the server's `/info`.
- `total`: `fetch()` start to the `Float32Array`s being ready (request, transfer, content decoding, parse,
  conversion). `decode`: the part after the body bytes (or, for JSON, the text) is in the page, so it is
  the CPU cost of getting typed arrays out of the payload. It does not include `response.text()` for JSON.
- `heap`: `performance.memory.usedJSHeapSize` right after decode with the result still referenced, minus the
  value after a forced GC before the request; no GC ran after the decode. It therefore includes uncollected
  intermediates (the 99 MB JSON string, parsed doubles, msgpack's JS arrays), not memory retained by the result:
  what the four results retain is about 20 MB of typed arrays each (the 133 and 159 MB figures are what was
  live at that instant, not what stays). It is not a peak (peak during decode was not sampled), and Chromium
  counts the 20 MB ArrayBuffer backing stores in it.

What this does not measure: network transfer time (loopback only: no bandwidth limit or latency, so the
gzip rows only show browser decompression cost, and the size columns are the proxy for a real link), server
encode time under load, any engine other than Chromium 145, a headed browser, peak JS heap, cold HTTP cache
on a real link, `float64` or integer arrays, mixed-type tables, or strings.

## Results

10^6 soundings x 5 float32 columns (20 MB of values), medians of 3 runs, milliseconds:

| Format | Encoding | Wire MB | total ms (min to max) | decode ms | heap delta MB (uncollected intermediates included; retained about 20 MB) |
|--------|----------|---------|-----------------------|-----------|---------------|
| raw | identity | 20.00 | 124.4 (121.4 to 124.4) | 0.1 | 20.1 |
| Arrow IPC | identity | 20.00 | 74.7 (74.4 to 76.4) | 4.6 | 20.2 |
| msgpack | identity | 25.00 | 526.2 (524.7 to 527.1) | 442.4 | 133.1 |
| JSON | identity | 99.03 | 858.3 (850 to 861.5) | 337.9 | 159.1 |
| raw | gzip | 18.58 | 173.9 (171.4 to 176) | 0.1 | 20.1 |
| Arrow IPC | gzip | 18.58 | 126.1 (125.9 to 130.7) | 4.7 | 20.2 |
| msgpack | gzip | 20.71 | 602 (597 to 612.1) | 439.5 | 133.1 |
| JSON | gzip | 39.32 | 861 (850.6 to 911.8) | 338.1 | 159.1 |

Section, 2000 x 100 float32 (0.8 MB of values):

| Format | Encoding | Wire MB | total ms (min to max) | decode ms | heap delta MB (uncollected intermediates included) |
|--------|----------|---------|-----------------------|-----------|---------------|
| raw | identity | 0.80 | 10.1 (9.9 to 10.8) | 0 | 0.9 |
| Arrow IPC | identity | 0.80 | 14.6 (14.4 to 14.9) | 4.6 | 1 |
| msgpack | identity | 1.01 | 35.6 (35.6 to 39.8) | 24.2 | 8.7 |
| JSON | identity | 3.97 | 61.1 (61 to 62) | 27.3 | 10.9 |
| raw | gzip | 0.74 | 12.1 (12 to 12.3) | 0 | 0.9 |
| Arrow IPC | gzip | 0.74 | 16.8 (16.3 to 17.6) | 4.5 | 1 |
| msgpack | gzip | 0.83 | 39.5 (39.3 to 43.1) | 24.6 | 8.7 |
| JSON | gzip | 1.58 | 65.8 (62.4 to 66.5) | 27.6 | 10.9 |

Server-side encode time (Python, once, 10^6 x 5): JSON 3,044 ms, msgpack 419 ms, Arrow 221 ms, raw 2.4 ms.
Zero-copy: the raw view starts at byte offset 0 of its ArrayBuffer; the Arrow column view starts at byte offset
640 of the IPC buffer (a multiple of 8, so it is aligned for `Float32Array`; the padding rule was not checked against the Arrow specification); the msgpack
and JSON results are fresh 4 MB copies per column (`Float32Array.from`).

Raw versus Arrow total: an unexplained size-dependent slowdown. Raw total (124 ms) is slower than Arrow total
(75 ms) for the same 20 MB although decode is 0.1 ms against 4.6 ms; the gzip rows show the same gap (raw 174 ms,
Arrow 126 ms, at wire sizes 295 bytes apart). Investigated with `spikes/s4-transfer/diag.mjs`
(`results/diag.txt`; 6 fetches per variant, first discarded, median of 5): it is not the header (`X-Array-Meta`,
`Accept-Ranges` removed separately), not the content type (raw bytes sent as `application/vnd.apache.arrow.stream`
still 122 ms), not the allocation (a copied `bytes` object, 124 ms), and not the data (the Arrow body sent on the
raw route: 70 ms; the raw body sent on the Arrow route: 126 ms). A second check, `diag2.mjs`
(`results/diag2.txt`, same method, fix round 1), trimmed or padded the raw soundings body by N bytes through one
code path, identity and gzip. The cost steps down at a decoded body size of 20,000,001 bytes:

| Decoded body bytes | 10,000,000 | 15,000,000 | 19,000,000 | 19,999,996 | 20,000,000 | 20,000,001 | 20,000,648 | 21,000,000 | 25,000,000 |
|--------------------|-----------:|-----------:|-----------:|-----------:|-----------:|-----------:|-----------:|-----------:|-----------:|
| raw identity, ms   | 61.7 | 88.4 | 112.2 | 122.3 | 117.4 | 65.7 | 66.9 | 69.4 | 79.5 |
| raw gzip, ms       | 88.5 | 127.2 | 162.8 | 169.1 | 168.8 | 117.4 | 119.4 | 124.8 | 135.3 |

(For gzip the wire size is about 7 % smaller; the step follows the decoded size, so the Arrow gzip row at
20,000,648 decoded bytes is on the fast side and the raw gzip row at 20,000,000 on the slow side.) So on this
loopback setup a body of at most 20,000,000 bytes cost about 6 ms per MB to fetch and one a byte larger about
3 ms per MB. The cause (Chromium body handling, server write chunking, or something else) was not found and not
investigated further; other payload sizes between the points above, other browsers and other servers were not
evaluated. A float32 array of 10^6 x 5 is exactly 20,000,000 bytes, so product payloads may land on the slow
side regularly. The table rows above are as measured, not corrected for this. This was not a measurement-order
effect: an earlier full run with the order reversed (JSON, msgpack, Arrow, raw last) gave raw 123.3 ms and Arrow
75.5 ms identity, raw 180.7 ms and Arrow 127.9 ms gzip, against 124.4 / 74.7 and 173.9 / 126.1 in the default
order (that run's output was not kept, only the console figures). Fetch time does NOT favour raw in the measured
10^6 x 5 rows; for the 0.8 MB section raw is faster (10.1 ms against 14.6 ms) because
Arrow's decode (4.6 ms) is not hidden.

Other observations (all in `results/results.json`, `slices`):

- Sanity assertions: first value, last value and float64 sum of every decoded payload equal the numpy values in
  `/info`, checksums are identical across all formats, encodings and repetitions, and a `Float32Array` view at
  a byte offset that is not a multiple of 4 throws `RangeError`. `node run.mjs` exits non-zero if any fails.
- Gzip of dense float32 saves 7 % (20.00 to 18.58 MB) and costs about 50 ms more on loopback (decompression, no
  bandwidth gain to pay for it). JSON gzips to 40 % of its size and is still twice the raw size.
- Viewport query on the raw route (`?rows=500:700`, section): 200 x 100 floats returned with a header with
  `shape [200,100]` and `offsetRows 500`; values equal the rows of the full array. HTTP `Range: bytes=4000-4399`
  on the raw route: status 206, `Content-Range: bytes 4000-4399/800000`, values equal the full array's. Both
  are implemented in the spike server only, not in a FastAPI route of the product.
- `ETag` (a content hash) with `If-None-Match`: status 304 (only the status was asserted; that the body is empty was not checked). The `Cache-Control: public,
  max-age=31536000, immutable` header was sent, but whether Chromium served a repeat default fetch from its
  HTTP cache was NOT VERIFIED: the two further default-cache fetches (the results file lists two default-cache fetches; whether the first of them was already a repeat of an earlier request for the same URL was not checked) of the 0.8 MB section took 8.9 and 8.7 ms, which a
  loopback refetch would also take, and no request log was compared.

### Ergonomics (step 3, tried against the repo's own generator versions)

`spikes/s4-transfer/ergonomics/` holds an OpenAPI snippet with a binary response, run through
`openapi-typescript` 7.13.0 (the spike pins this exactly; `src/web/package.json` has the caret range
`^7.13.0`, so the version `src/web` installs is the same only while the lockfile holds), and two `tsc --strict` checks against `openapi-fetch`
0.17.0 (also pinned exactly in the spike; `src/web` has `^0.17.0`):

- A 200 response with `content: application/octet-stream: schema: {type: string, format: binary}` generates
  `content: { "application/octet-stream": string }`: the generated type says `string`, which is wrong at run
  time. A plain `api.GET(...)` therefore types `data` as `string | undefined` (confirmed: assigning it to
  `ArrayBuffer | undefined` is a TS2322 error).
- Passing `parseAs: "arrayBuffer"` to `openapi-fetch` types `data` as `ArrayBuffer | undefined` (confirmed by
  `tsc`: it compiles as `ArrayBuffer`, and assigning it to `string | undefined` is a TS2322 error). That is a
  per-call promise by the caller, not derived from the schema, so a typed wrapper (one function, `fetchArray`)
  has to own it; nothing in the generated types stops a caller omitting `parseAs`.
- A response header declared in the OpenAPI document is generated as `"X-Array-Meta"?: string` inside the
  operation's `responses` type, but `openapi-fetch` returns the plain `Response`, so the header is read with
  `response.headers.get(...)` and parsed as JSON; it is not typed by the client. The JSON shape `ArrayMeta` is
  typed when it is a component schema (and returned by a separate `.../meta` JSON endpoint), and the wrapper casts
  the parsed header to `components["schemas"]["ArrayMeta"]`.
- Not evaluated: what FastAPI emits for a `Response` route with `responses={200: {"content":
  {"application/octet-stream": {...}}}}` (the snippet was hand-written, not generated from FastAPI); how the
  generated client handles 206 or 304; the Python side of the `ArrayMeta` pydantic model.

## Decision

Dense numeric arrays go over the wire as raw little-endian typed-array bytes with the metadata in a JSON
header; everything that is not a dense array (project, lineage, file listings, array metadata, parameter forms)
stays JSON. Arrow IPC is the fallback for mixed-type tables (not needed today, not evaluated for strings or
nulls). Policy, not a measurement: JSON and msgpack are not used for arrays of more than a few thousand values.

Why. What the numbers support: on 10^6 x 5, raw and Arrow IPC each need 20 MB on the wire and give `Float32Array`s
after 0.1 ms and 4.6 ms of decode CPU, against 338 ms (JSON, 99 MB, plus 3.0 s of server encode) and 442 ms
(msgpack, 25 MB, plus 0.42 s of server encode); JSON and msgpack hold 159 and 133 MB of JS heap at the end of the
decode against 20 MB (uncollected intermediates included; all four retain about 20 MB afterwards, so the heap
column is a transient cost, not a retained one). Total time to usable arrays at 10^6 x 5 is 858 ms (JSON), 526 ms
(msgpack), 124 ms (raw) and 75 ms (Arrow): 4 to 11 times more for the text and msgpack formats, not enough on its
own to break the 2 s first-paint budget. At the 0.8 MB section the measured totals are 61 ms (JSON) and 36 ms
(msgpack) against 10 ms (raw) and 15 ms (Arrow), all under 100 ms, so the measurements alone do not rule JSON or
msgpack out at that size. The "few thousand values" limit above is therefore a policy chosen from the decode difference (73 to 96
times Arrow's decode, over 1,000 times raw's), the server encode cost (3.0 s for JSON) and the 5 times wire size, not something that the
spike showed to be a budget violation.

Why raw over Arrow, split by evidence. Measured: decode 0.1 against 4.6 ms; server encode 2.4 against 221 ms; the
raw view is at byte offset 0 of its buffer while Arrow's is at 640 (aligned here, but depends on the library's
padding); total fetch time does not favour raw (124 against 75 ms at 10^6 x 5, see the slowdown note above; raw is
10.1 against 14.6 ms at the section). Observed but not measured as a number: raw needs no JS dependency (Arrow adds
`apache-arrow` to the bundle; the spike bundle with msgpack and Arrow is 474 KB, unminified (`minify: false` in `build.mjs`); the Arrow share was not measured)
and no `pyarrow` on the backend. The choice of raw rests on decode time, server encode time, zero-copy simplicity and
dependencies, and it would be reconsidered if the fetch-time slowdown turns out to be a property of raw bodies in
the product rather than of the 20,000,000 byte size.

Endpoint conventions (apply when the endpoints are built; the spike server implements the raw route only to
the extent of the measurements above). Which fields of convention 2 the spike actually exercised: the spike
server's `X-Array-Meta` header carries `dtype`, `endianness`, `shape`, `order` and `byteAlignment`, plus
`offsetRows` for a row slice; it does NOT send `hash` (the content hash is only the `ETag`), and the
hand-written OpenAPI `ArrayMeta` in `spikes/s4-transfer/ergonomics/` requires `hash` and omits
`byteAlignment` and `offsetRows`, so the spike's header and its OpenAPI schema disagree. The two must be
reconciled when core-dev writes the real model. Unmeasured and unexercised: `cols=` slicing for soundings
(a column-major `[5, N]` array has no contiguous byte range for a window of soundings, so the `rows`
verification covers the section only).

1. URL shape. `GET /api/projects/{pid}/arrays/{name}` returns the bytes with `Content-Type:
   application/octet-stream`. `GET /api/projects/{pid}/arrays/{name}/meta` returns `ArrayMeta` as JSON (a
   component schema, so it is typed in the generated client). `name` is the stable array identifier in the
   project (an h5 path such as `/M1` or a derived-array name), never a filesystem path.
2. Header. `X-Array-Meta` carries the same `ArrayMeta` JSON, compact: `dtype` (`float32`, `float64`, `int32`,
   `uint32`, `uint8`), `endianness` (always `little`; a client that sees anything else refuses), `shape`
   (integers), `order` (always `C`), `byteAlignment` (the dtype's item size), `hash` (see 6) and, for a slice,
   the slice window (`offsetRows`). `Access-Control-Expose-Headers: X-Array-Meta` is set. One array per response.
3. Layout. Per-sounding data are column-major, shape `[columns, soundings]`, so each attribute is one
   contiguous, aligned run and a renderer takes `new Float32Array(buf, 0, n).subarray(i * n_soundings,
   (i + 1) * n_soundings)` without a copy. Sections are `[soundings, depth]` row-major.
4. Alignment rule for zero-copy views. The body starts at byte 0 of its `ArrayBuffer`; every segment a client
   views starts at a multiple of the dtype's item size (4 for float32, 8 for float64). Slices and ranges must
   start and end on item boundaries; a view at an unaligned offset throws `RangeError` (observed), so the
   client copies in that case rather than guessing.
5. Compression. No `Content-Encoding` for numeric array bodies (7 % saving on random float32, slower on
   loopback; masks and quantised integer arrays, which compress well, were not evaluated, so this may change
   per dtype). JSON responses use the server's normal gzip. Server compression time was not measured.
6. Caching. `ETag` is a content hash (spike: first 32 hex characters of the SHA-256 of the bytes, computed once);
   the product should derive it from the source file's hash plus the selection, so unchanged files are never
   re-hashed; `If-None-Match` returns 304 (verified). Whether a content-hashed URL
   (`?v=<hash>`) with `Cache-Control: immutable` is served by the browser cache without a request is NOT
   VERIFIED; the projects already treat files as immutable outputs (AGENT.md rule 8), which is why it is the
   proposed policy.
7. Viewport and ranges. Slow-axis slices by query (`rows=a:b`, and `cols=` for soundings), answered with a
   header that states the shape and offset of the slice (verified for `rows`); HTTP `Range` on the raw route
   is supported for byte-exact partial reads (206, verified) but is not the primary API, because a client
   would have to compute byte offsets and the OpenAPI document cannot express them.
8. Client. One typed wrapper, `fetchArray(pid, name, query)` in `src/web/src/api/`, calls `openapi-fetch` with
   `parseAs: "arrayBuffer"`, parses and validates `X-Array-Meta`, and returns `{ meta, data: TypedArray }`.
   UI code never calls `api.GET` on an array route directly.

## Consequences

`src/backend/`:

- Array routes are `Response` objects (not pydantic response models), so the OpenAPI document needs an explicit
  `responses` entry per route; the `ArrayMeta` model is a pydantic component schema shared with the header.
- The adapter produces `numpy` arrays; the route makes them C-contiguous, `<f4` or the dtype in the header,
  and writes `array.tobytes()` (or a read-only buffer; raw encoding was 2.4 ms for 20 MB). Nothing else is
  needed: no new dependency (`pyarrow` and `msgpack` stay out of the backend's required dependencies).
- Hashes and metadata are computed once per file and kept with the project (cache of file hash to `ArrayMeta`).
- Large arrays should be streamed from the h5 file without building a Python list; the spike never did this
  (its payloads are in memory), so the h5-read cost of a 10^6 x 5 array is not known (not evaluated).

`src/web/`:

- The viz renderers (ADR-0005) get typed arrays without copying: the `ArrayBuffer` from `fetchArray` is wrapped
  once, columns are `subarray` views, and the same views go to `gl.bufferData` and the CPU selection code. No
  `Array`, `JSON.parse` or `Float32Array.from` is on the path for arrays.
- The generated client types a binary route as `string` unless `parseAs` is given, so a lint rule or a code
  review item is needed to keep array routes behind `fetchArray`.
- `X-Array-Meta` is not typed by the client; the wrapper validates it at run time against the schema.
- Memory: a 10^6 x 5 payload is 20 MB of ArrayBuffer held for the life of the view; a viewport query (rows)
  avoids holding the whole array when only a window is shown. A pyramid or decimated representation was not
  evaluated.
- A 10^5-sounding project is a tenth of the measured payload (2 MB for 5 float32 columns); it was not measured
  separately.

What stays open: network transfer time on a real link, heap peak, h5 read cost, the FastAPI-generated OpenAPI for
a binary route, browser HTTP cache behaviour with `immutable`, payload sizes other than those in the slowdown table and the cause of that slowdown,
`float64` and integer arrays, shortest-repr float32 JSON (JSON here is the naive widened `tolist()`, so the JSON
wire size is an upper bound; a float32 shortest-repr encoding would be smaller and was not evaluated), msgpack
with a binary extension type (would be near raw; not evaluated), and the desktop shell (the sidecar speaks the
same HTTP API, so no change is expected, not tried).

## Status

Proposed, 2026-10-19. Not Accepted because axes that would justify the choice were not measured: network
transfer time (loopback only), peak JS heap (only the heap after decode, with uncollected intermediates), the
fetch-time slowdown at decoded sizes of 20,000,000 bytes or less (raw 124 ms against Arrow 75 ms) is unexplained, browser cache behaviour is NOT VERIFIED, and the FastAPI/OpenAPI representation of
a binary route was not tried (the OpenAPI snippet was hand-written). What was measured is one-sided enough to
carry the main decision: JSON and msgpack cost 338 to 442 ms of decode at 10^6 x 5 against 0.1 to 4.6 ms for raw and
Arrow, and hold 133 to 159 MB of JS heap at the end of the decode against 20 MB (transient: uncollected intermediates
included; all four retain about 20 MB). That does not by itself decide raw against Arrow: total fetch time at
10^6 x 5 favours Arrow in the measured rows (see the slowdown note).

Owner decision needed: take raw bytes plus header (recommended) or Arrow IPC as the dense-array format.

Exact re-run: the commands in `spikes/s4-transfer/README.md` (`npm ci`, `node build.mjs`, `node run.mjs --reps
3`, `node diag.mjs`, `node diag2.mjs`, and the three step 3 commands).
