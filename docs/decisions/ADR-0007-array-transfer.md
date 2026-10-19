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
(max minus min over the median) of any `total` was 13 %.

- `wire`: response body bytes as sent (identity, or after `gzip` level 6), from the server's `/info`.
- `total`: `fetch()` start to the `Float32Array`s being ready (request, transfer, content decoding, parse,
  conversion). `decode`: the part after the body bytes (or, for JSON, the text) is in the page, so it is
  the CPU cost of getting typed arrays out of the payload. It does not include `response.text()` for JSON.
- `heap`: `performance.memory.usedJSHeapSize` right after decode with the result still referenced, minus the
  value after a forced GC before the request. It is not a peak (peak during decode was not sampled), and
  Chromium counts the 20 MB ArrayBuffer backing stores in it.

What this does not measure: network transfer time (loopback only: no bandwidth limit or latency, so the
gzip rows only show browser decompression cost, and the size columns are the proxy for a real link), server
encode time under load, any engine other than Chromium 145, a headed browser, peak JS heap, cold HTTP cache
on a real link, `float64` or integer arrays, mixed-type tables, or strings.

## Results

10^6 soundings x 5 float32 columns (20 MB of values), medians of 3 runs, milliseconds:

| Format | Encoding | Wire MB | total ms (min to max) | decode ms | heap delta MB |
|--------|----------|---------|-----------------------|-----------|---------------|
| raw | identity | 20.00 | 123.4 (121.1 to 126) | 0.2 | 20.1 |
| Arrow IPC | identity | 20.00 | 75.4 (75.1 to 75.9) | 4.7 | 20.2 |
| msgpack | identity | 25.00 | 524.7 (514.6 to 534) | 442.1 | 133.1 |
| JSON | identity | 99.03 | 852.8 (836.4 to 869.7) | 341.3 | 159.1 |
| raw | gzip | 18.58 | 174.5 (174.1 to 178) | 0.1 | 20.1 |
| Arrow IPC | gzip | 18.58 | 127.1 (125.1 to 130.9) | 4.9 | 20.2 |
| msgpack | gzip | 20.71 | 602.5 (599.3 to 603.9) | 440.3 | 133.1 |
| JSON | gzip | 39.32 | 878.8 (861.4 to 923.8) | 343.6 | 159.1 |

Section, 2000 x 100 float32 (0.8 MB of values):

| Format | Encoding | Wire MB | total ms (min to max) | decode ms | heap delta MB |
|--------|----------|---------|-----------------------|-----------|---------------|
| raw | identity | 0.80 | 10.2 (9.3 to 10.6) | 0.0 | 0.9 |
| Arrow IPC | identity | 0.80 | 14.6 (14.2 to 15.8) | 4.9 | 1.0 |
| msgpack | identity | 1.01 | 36.2 (35.8 to 39.3) | 25.0 | 8.7 |
| JSON | identity | 3.97 | 62.7 (60.9 to 63.5) | 27.9 | 10.9 |
| raw | gzip | 0.74 | 11.7 (11.6 to 12.1) | 0.1 | 0.9 |
| Arrow IPC | gzip | 0.74 | 16.4 (16.3 to 16.9) | 4.5 | 1.0 |
| msgpack | gzip | 0.83 | 42.4 (40.8 to 42.4) | 27.9 | 8.7 |
| JSON | gzip | 1.58 | 63.2 (63.0 to 65.6) | 27.8 | 10.9 |

Server-side encode time (Python, once, 10^6 x 5): JSON 3,024 ms, msgpack 417 ms, Arrow 220 ms, raw 2.6 ms.
Zero-copy: the raw view starts at byte offset 0 of its ArrayBuffer; the Arrow column view starts at byte offset
640 of the IPC buffer (a multiple of 8, so it is aligned for `Float32Array`; the padding rule was not checked against the Arrow specification); the msgpack
and JSON results are fresh 4 MB copies per column (`Float32Array.from`).

Raw versus Arrow total. Raw total (123 ms) is slower than Arrow total (75 ms) for the same 20 MB, although
decode is 0.2 ms against 4.7 ms. This was investigated with `spikes/s4-transfer/diag.mjs` (6 fetches per
variant, first discarded, `results/diag.txt`): it is not the header (`X-Array-Meta`, `Accept-Ranges` removed
separately), not the content type (raw bytes sent as `application/vnd.apache.arrow.stream` still 122 ms), not
the allocation (a copied `bytes` object, 124 ms), and not the data (the Arrow body sent on the raw route: 70 ms;
the raw body sent on the Arrow route: 126 ms). Appending 648 zero bytes to the raw body (20,000,648 bytes, the
Arrow size) brought it to 70 ms. So on this loopback setup a body of exactly 20,000,000 bytes was about 50 ms slower
to fetch than one of 20,000,648 bytes. The cause (server write chunking, Chromium network buffering, or
something else) was not found. Treat the raw 123 ms as an artefact of this payload size, the raw and Arrow fetch
time as equal within what loopback can resolve (about 70 ms for 20 MB), and the decode column as the real
difference. This is an observation, not a result that was reproduced with other payload sizes (not evaluated).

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
- `ETag` (a content hash) with `If-None-Match`: status 304 with an empty body. The `Cache-Control: public,
  max-age=31536000, immutable` header was sent, but whether Chromium served a repeat default fetch from its
  HTTP cache was NOT VERIFIED: the two repeat fetches of the 0.8 MB section took 8.5 and 7.4 ms, which a
  loopback refetch would also take, and no request log was compared.

### Ergonomics (step 3, tried against the repo's own generator versions)

`spikes/s4-transfer/ergonomics/` holds an OpenAPI snippet with a binary response, run through
`openapi-typescript` 7.13.0 (the version `src/web` uses), and two `tsc --strict` checks against `openapi-fetch`
0.17.0 (also `src/web`'s version):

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
nulls). JSON and msgpack are not used for arrays of more than a few thousand values.

Why. On 10^6 x 5, raw and Arrow IPC each need 20 MB on the wire and each give `Float32Array`s in 0.2 ms
and 4.7 ms of decode CPU, against 341 ms (JSON, 99 MB, plus 3.0 s of server encode) and 442 ms (msgpack, 25 MB,
plus 0.42 s of server encode), with 133 to 159 MB of extra JS heap. JSON and msgpack alone exceed the interaction
budget on the decode and the heap, and their wire size is 5 times and 1.25 times the raw size. Between raw and
Arrow the measured numbers do not separate them in transfer (see the fetch-time note above); raw wins on the axes
that the numbers do not show but the spike did observe: it needs no JS dependency (Arrow adds `apache-arrow` to
the bundle, size not measured separately, 474 KB for the spike bundle with msgpack and Arrow), no pyarrow on the
backend, and the zero-copy rule is trivially true (offset 0) rather than depending on the library's padding.

Endpoint conventions (apply when the endpoints are built; the spike server implements the raw route only to
the extent of the measurements above):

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
  and writes `array.tobytes()` (or a read-only buffer; raw encoding was 2.6 ms for 20 MB). Nothing else is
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
a binary route, browser HTTP cache behaviour with `immutable`, other payload sizes (the raw fetch-time anomaly),
`float64` and integer arrays, shortest-repr float32 JSON (JSON here is the naive widened `tolist()`, so the JSON
wire size is an upper bound; a float32 shortest-repr encoding would be smaller and was not evaluated), msgpack
with a binary extension type (would be near raw; not evaluated), and the desktop shell (the sidecar speaks the
same HTTP API, so no change is expected, not tried).

## Status

Proposed, 2026-10-19. Not Accepted because axes that would justify the choice were not measured: network
transfer time (loopback only), peak JS heap (only the heap after decode), the fetch-time gap between raw and
Arrow bodies is unexplained, browser cache behaviour is NOT VERIFIED, and the FastAPI/OpenAPI representation of
a binary route was not tried (the OpenAPI snippet was hand-written). What was measured is one-sided enough to
carry the main decision: JSON and msgpack cost 341 to 442 ms of decode and 133 to 159 MB of heap at 10^6 x 5
against 0.2 to 4.7 ms and 20 MB for raw and Arrow.

Owner decision needed: take raw bytes plus header (recommended) or Arrow IPC as the dense-array format.

Exact re-run: the commands in `spikes/s4-transfer/README.md` (`npm ci`, `node build.mjs`, `node run.mjs --reps
3`, `node diag.mjs`, and the three step 3 commands).
