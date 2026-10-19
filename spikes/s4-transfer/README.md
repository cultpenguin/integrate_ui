# Spike S4: binary array transfer (throwaway)

Evidence for `docs/decisions/ADR-0007-array-transfer.md`. Not product code; exempt from the `integrate`
import boundary check (nothing here imports `integrate`).

Question: how do large float32 arrays (10^6 soundings x 5 columns, a 2000 x 100 section) get from Python to
a typed array in the browser: JSON, msgpack, Arrow IPC, or raw bytes plus a small JSON header?

- `server.py`: Starlette app. Generates both payloads at start-up from a seed (nothing stored), encodes each
  once per format (and gzip once), serves `/array/{soundings|section}.{json|msgpack|arrow|raw}` (`?gzip=1`
  for `Content-Encoding: gzip`), `/info` (seed checksums, sizes, server encode times). Raw also supports
  `?rows=a:b` (section) and HTTP `Range`, plus `ETag` / `If-None-Match`. A few `?ct=`, `?body=`,
  `?noaccept=1`, `?nometa=1` switches exist only for `diag.mjs`.
- `src/client.js`: in-page loaders (fetch + decode to `Float32Array`) and checksums, bundled by `build.mjs`.
- `run.mjs`: starts the server, runs headless Chromium, 1 discarded warm-up + `--reps` (3) measured runs per
  configuration, each in a fresh browser context, reports median / min / max, asserts sanity (first and last
  value and the float64 sum equal the seed's, checksums equal across formats and repetitions, range /
  rows / 304 behaviour, unaligned `Float32Array` view throws) and exits non-zero on failure.
- `diag.mjs`, `diag2.mjs`: diagnostics for the raw-vs-Arrow fetch gap (see ADR-0007); `diag2` pads or trims the raw body by N bytes (`?pad=N`) to show the step at 20,000,000 decoded bytes.
- `ergonomics/`: OpenAPI snippet, the `openapi-typescript` output and two `tsc` checks (step 3).

Machine, browser: see `results/results.json` (`browser`, `info.versions`); loopback only, headless, so
network transfer time is NOT measured.

## Run

```bash
cd spikes/s4-transfer
npm ci                      # pinned versions, installs only into this directory (no sudo, no browser download)
node build.mjs              # bundles src/client.js into dist/ (git-ignored)
node run.mjs --reps 3       # about 90 s; starts and stops the server (uv run --with msgpack --with pyarrow), writes results/results.json
node diag.mjs               # about 30 s; raw vs Arrow timing diagnostic (output saved in results/diag.txt)
node diag2.mjs              # about 40 s; body-size sweep (output saved in results/diag2.txt)
# step 3 checks (no server needed)
npx openapi-typescript ergonomics/openapi-binary.json -o ergonomics/schema.d.ts
npx tsc --noEmit --strict --skipLibCheck --module esnext --moduleResolution bundler --target es2022 --lib es2022,dom ergonomics/client-check.ts   # exit 0
npx tsc --noEmit --strict --skipLibCheck --module esnext --moduleResolution bundler --target es2022 --lib es2022,dom ergonomics/neg-check.ts      # expected: two TS2322 errors
```

The Python dependencies (`msgpack`, `pyarrow`) come from `uv run --with`; nothing is added to the repo's
`pyproject.toml` or `src/web/package.json`. Chromium is the Playwright build already cached in
`~/.cache/ms-playwright` (`chromium-1208`, `channel: "chromium"`), as in `spikes/s2-render/`.
