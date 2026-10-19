"""Spike S4 server: the same seeded float32 payloads as JSON, msgpack, Arrow IPC and raw bytes.

Run from the repo root:
  uv run --with msgpack --with pyarrow python spikes/s4-transfer/server.py [--port 8765]
Payloads are generated at start-up from a seed (nothing is stored) and encoded once into memory, so
request time is only transfer + (for gzip) nothing: compression is precomputed too.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import sys
import time
from pathlib import Path

import msgpack
import numpy as np
import pyarrow as pa
import uvicorn
from pyarrow import ipc
from starlette.applications import Starlette
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

SEED = 20261019
HERE = Path(__file__).parent
DATASETS = {
    "soundings": (5, 1_000_000),
    "section": (2000, 100),
}  # name -> shape (soundings: columns x rows)
FORMATS = ("json", "msgpack", "arrow", "raw")
CTYPE = {
    "json": "application/json",
    "msgpack": "application/msgpack",
    "arrow": "application/vnd.apache.arrow.stream",
    "raw": "application/octet-stream",
}


def make(name: str) -> np.ndarray:
    rng = np.random.default_rng(SEED + (0 if name == "soundings" else 1))
    # Normal-ish float32 values with full mantissas (worst case for text formats).
    return rng.standard_normal(DATASETS[name], dtype=np.float32) * np.float32(100.0)


ARR: dict[str, np.ndarray] = {}
BODY: dict[tuple[str, str, str], bytes] = {}  # (dataset, format, "identity"|"gzip")
ETAG: dict[str, str] = {}
ENC_MS: dict[str, dict[str, float]] = {}


def encode(name: str, fmt: str) -> bytes:
    a = ARR[name]
    if fmt == "json":
        # Columnar for soundings (list of 5 columns), rows for section. float32 -> python float (naive tolist).
        return json.dumps({"shape": list(a.shape), "dtype": "float32", "data": a.tolist()}).encode()
    if fmt == "msgpack":
        return msgpack.packb(
            {"shape": list(a.shape), "dtype": "float32", "data": a.tolist()}, use_single_float=True
        )
    if fmt == "arrow":
        # One float32 column per row of `a` (soundings: 5 columns; section: 2000 columns of 100).
        table = (
            pa.table({f"c{i}": pa.array(a[i]) for i in range(a.shape[0])})
            if name == "soundings"
            else pa.table({"v": pa.FixedSizeListArray.from_arrays(pa.array(a.ravel()), a.shape[1])})
        )
        sink = pa.BufferOutputStream()
        with ipc.new_stream(sink, table.schema) as w:
            w.write_table(table)
        return sink.getvalue().to_pybytes()
    if fmt == "raw":
        return np.ascontiguousarray(a).astype("<f4", copy=False).tobytes()
    raise ValueError(fmt)


def raw_header(name: str) -> dict:
    a = ARR[name]
    return {
        "dtype": "float32",
        "endianness": "little",
        "shape": list(a.shape),
        "order": "C",
        "byteAlignment": 4,
    }


for n in DATASETS:
    ARR[n] = make(n)
    ENC_MS[n] = {}
    for f in FORMATS:
        t = time.perf_counter()
        b = encode(n, f)
        ENC_MS[n][f] = (time.perf_counter() - t) * 1000
        BODY[(n, f, "identity")] = b
        BODY[(n, f, "gzip")] = gzip.compress(b, compresslevel=6)
    BODY[(n, "rawcopy", "identity")] = bytes(
        bytearray(BODY[(n, "raw", "identity")])
    )  # diagnostic copy
    BODY[(n, "rawpad", "identity")] = BODY[(n, "raw", "identity")] + bytes(
        648
    )  # diagnostic: size effect
    ETAG[n] = '"' + hashlib.sha256(BODY[(n, "raw", "identity")]).hexdigest()[:32] + '"'
print("ready", {k: len(v) for k, v in BODY.items()}, file=sys.stderr, flush=True)


async def array(request):
    name, fmt = request.path_params["name"], request.path_params["fmt"]
    if name not in DATASETS or fmt not in FORMATS:
        return JSONResponse({"error": "not found"}, status_code=404)
    enc = "gzip" if request.query_params.get("gzip") == "1" else "identity"
    headers = {
        "ETag": ETAG[name] + ("-gz" if enc == "gzip" else ""),
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Expose-Headers": "X-Array-Meta",
    }
    if enc == "gzip":
        headers["Content-Encoding"] = "gzip"
    if fmt == "raw":
        headers["X-Array-Meta"] = json.dumps(raw_header(name), separators=(",", ":"))
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    body = BODY[
        (name, request.query_params.get("body", fmt), enc)
    ]  # ?body=<fmt> is a diagnostic (ADR-0007)
    pad = request.query_params.get(
        "pad"
    )  # diagnostic: raw body padded (N>0) or trimmed (N<0) by |N| bytes
    if fmt == "raw" and pad is not None and not request.query_params.get("rows"):
        key = (name, "pad" + pad, enc)
        if key not in BODY:
            r0 = BODY[(name, "raw", "identity")]
            r1 = r0 + bytes(int(pad)) if int(pad) >= 0 else r0[: int(pad)]
            BODY[key] = gzip.compress(r1, compresslevel=6) if enc == "gzip" else r1
        body = BODY[key]
    # Viewport query on raw bytes: ?rows=a:b slices the last-axis-major rows of the C-order array
    # (section: sounding rows a..b of the [2000,100] array; soundings: column-major, so rows slice every column
    # via a different endpoint shape, not tried here). Only identity encoding.
    rows = request.query_params.get("rows")
    if fmt == "raw" and rows and enc == "identity" and name == "section":
        a, b = (int(x) for x in rows.split(":"))
        sl = ARR[name][a:b]
        h = raw_header(name) | {"shape": list(sl.shape), "offsetRows": a}
        headers["X-Array-Meta"] = json.dumps(h, separators=(",", ":"))
        headers["ETag"] = ETAG[name][:-1] + f'-r{a}-{b}"'
        return Response(
            np.ascontiguousarray(sl).astype("<f4").tobytes(), media_type=CTYPE[fmt], headers=headers
        )
    # HTTP Range on raw bytes (single range).
    rng = request.headers.get("range")
    if fmt == "raw" and rng and rng.startswith("bytes=") and enc == "identity":
        s, e = rng[6:].split("-")
        s = int(s)
        e = int(e) if e else len(body) - 1
        part = body[s : e + 1]
        headers["Content-Range"] = f"bytes {s}-{e}/{len(body)}"
        headers["Accept-Ranges"] = "bytes"
        return Response(part, status_code=206, media_type=CTYPE[fmt], headers=headers)
    qp = request.query_params
    if fmt == "raw" and qp.get("noaccept") != "1":
        headers["Accept-Ranges"] = "bytes"
    if fmt == "raw" and qp.get("nometa") == "1":
        headers.pop("X-Array-Meta", None)
    # ?ct=... overrides the content type (diagnostic for the raw-vs-arrow timing gap, see ADR-0007).
    return Response(body, media_type=qp.get("ct", CTYPE[fmt]), headers=headers)


async def info(request):
    out = {}
    for n, a in ARR.items():
        flat = a.ravel()
        out[n] = {
            "shape": list(a.shape),
            "first": float(flat[0]),
            "last": float(flat[-1]),
            "sum64": float(flat.astype(np.float64).sum()),
            "col0_sum64": float(a[0].astype(np.float64).sum()),
            "sizes": {
                f"{f}_{e}": len(BODY[(n, f, e)]) for f in FORMATS for e in ("identity", "gzip")
            },
            "server_encode_ms": ENC_MS[n],
            "etag": ETAG[n],
        }
    out["seed"] = SEED
    out["versions"] = {
        "numpy": np.__version__,
        "pyarrow": pa.__version__,
        "msgpack": ".".join(map(str, msgpack.version)),
    }
    return JSONResponse(out)


async def index(request):
    return FileResponse(HERE / "src" / "index.html")


app = Starlette(
    routes=[
        Route("/", index),
        Route("/info", info),
        Route("/array/{name}.{fmt}", array),
        Mount("/dist", StaticFiles(directory=HERE / "dist", check_dir=False)),
    ]
)

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8765)
    uvicorn.run(app, host="127.0.0.1", port=p.parse_args().port, log_level="warning")
