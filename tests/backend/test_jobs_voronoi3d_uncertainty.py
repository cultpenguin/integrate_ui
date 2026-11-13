"""The `uncertainty_stat` option of the `voronoi3d` job: a second statistic per cell (the block `uncertainty`).

The library returns one statistic per `post_to_voronoi_columns` call, so the worker calls it a second time with
`ii` = the soundings of the first call's columns and `key` = the uncertainty statistic, and puts the values on the
rows of the first call by sounding (`results_io.align_uncertainty`; the second call leaves out a sounding that is all
NaN in that statistic: its row is NaN). `auto` is resolved after the first call (`is_discrete`, `log`, the
statistics in the file). Covered here: the request model, a named statistic the file does not hold (no second call,
no block, estimate and start agree), the estimate (bytes, transfer), the resolution of `auto`, the alignment and its
refusals (other layers, unknown soundings), the 7th block and the meta fields (ranges over the float32 cells where
value and uncertainty are both finite, null when none), a second call the library refuses (the first call's result
alone, with `uncertainty_note`; any other exception still fails the job), and that a job without the option serves
exactly what it served before (body and `X-Array-Meta`). Fixtures: `test_jobs_voronoi3d`.
"""

import importlib
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import h5_fixtures as fx
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter.library_calls import (
    resolve_uncertainty_stat,
    voronoi_call,
    voronoi_calls,
    voronoi_uncertainty_call,
)
from integrate_ui.adapter.post_arrays import meta_json
from integrate_ui.adapter.results_io import align_uncertainty, pack_voronoi
from integrate_ui.jobs.models import (
    VORONOI3D_BLOCKS,
    VORONOI3D_UNCERTAINTY_FIELDS,
    Voronoi3dJobRequest,
    Voronoi3dMeta,
    Voronoi3dParams,
)
from pydantic import ValidationError
from test_explore_api import (  # noqa: F401 - the autouse recorder fixture must be visible here
    manifest,
    no_secret_in_any_response,
)
from test_jobs_voronoi3d import (
    CONSTANT_422,
    NOT_POSTERIOR,
    N,
    body,
    library_columns,
    run,
    run_worker,
    small_columns,
    wait,
    worker_dir,
)

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    fx.make_voronoi_trio(root)
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    return open_client(make_app, make_client, folder)


# the meta keys of a job without the option (as before it existed; `n_not_inverted` only when > 0)
PLAIN_META_KEYS = {
    "endianness",
    "order",
    "byteAlignment",
    "n_columns",
    "n_vertices",
    "n_layers",
    "n_soundings",
    "stride",
    "iz_step",
    "r_max",
    "z_max",
    "origin",
    "z",
    "iz",
    "stat",
    "model",
    "log",
    "is_discrete",
    "clim",
    "lut",
    "value_range",
    "bounds",
    "blocks",
    "library_call",
}
CALL = (
    'ig.post_to_voronoi_columns(<POST>, ii=np.arange(12), im=1, key="Median", r_max=150.0, '
    "iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
)


def second_call(key: str, model: int = 1) -> str:
    return (
        f'ig.post_to_voronoi_columns(<POST>, ii=columns["sounding"], im={model}, key="{key}", '
        "r_max=150.0, iz_step=1, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )


def raw_blocks(response: Any) -> tuple[dict, list[bytes]]:
    """The meta and the raw bytes of each block, checked contiguous and 4-byte aligned."""
    assert response.status_code == 200, response.text
    meta = json.loads(response.headers["x-array-meta"])
    content, at, parts = response.content, 0, []
    for block in meta["blocks"]:
        assert block["offset_bytes"] == at and at % 4 == 0
        assert block["nbytes"] == 4 * int(np.prod(block["shape"]))
        parts.append(content[at : at + block["nbytes"]])
        at += block["nbytes"]
    assert at == len(content)
    return meta, parts


def as_array(part: bytes, block: dict) -> np.ndarray:
    dtype = {"float32": "<f4", "uint32": "<u4"}[block["dtype"]]
    return np.frombuffer(part, dtype).reshape(block["shape"])


def open_client(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def edit_post(folder: Path, change: Callable[[Any], None]) -> None:
    import h5py

    with h5py.File(folder / "post.h5", "a") as f:
        change(f)


# -- the request model -------------------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["Mean", "std", "Auto", "Median", "P", "", 1, True, ["Std"]])
def test_an_unknown_uncertainty_stat_is_the_constant_422(opened: TestClient, value: object):
    for route in ("/api/jobs/estimate", "/api/jobs"):
        response = opened.post(route, json=body(uncertainty_stat=value))
        assert response.status_code == 422
        assert response.json() == CONSTANT_422


@pytest.mark.parametrize("value", ["auto", "Entropy", "LogStd", "Std"])
def test_the_uncertainty_stats_are_valid_requests(value: str):
    request = Voronoi3dJobRequest.model_validate(body(uncertainty_stat=value))
    assert request.uncertainty_stat == value
    # only a statistic the user named is told (the web sends `auto` on every build)
    named = "" if value == "auto" else f", uncertainty {value}"
    assert request.describe() == f"3D M1 Median, every sounding{named}"
    assert Voronoi3dJobRequest.model_validate(body()).uncertainty_stat is None
    assert Voronoi3dJobRequest.model_validate(body(uncertainty_stat=None)).uncertainty_stat is None
    with pytest.raises(ValidationError):
        Voronoi3dParams(model=1, stat="Median", uncertainty_stat="Mean")  # type: ignore[arg-type]


def test_the_second_call_text_and_the_calls_of_a_job():
    params = Voronoi3dParams(
        model=2,
        stat="Mode",
        stride=5,
        iz_step=2,
        z_max=300.0,
        r_max=100.0,
        uncertainty_stat="Entropy",
    )
    assert voronoi_uncertainty_call(params, "Entropy").text() == (
        'ig.post_to_voronoi_columns(<POST>, ii=columns["sounding"], im=2, key="Entropy", r_max=100.0, '
        "iz_step=2, z_max=300.0, f_data_h5=<DATA>, f_prior_h5=<PRIOR>)"
    )
    first = voronoi_call(params, 66870).text()
    assert [c.text() for c in voronoi_calls(params, 66870, uncertainty="Entropy")] == [
        first,
        voronoi_uncertainty_call(params, "Entropy").text(),
    ]
    assert [c.text() for c in voronoi_calls(params, 66870)] == [first]  # missing or refused
    plain = Voronoi3dParams(model=1, stat="Median")
    assert [c.text() for c in voronoi_calls(plain, 12)] == [CALL]
    auto = Voronoi3dParams(model=1, stat="Median", uncertainty_stat="auto")
    assert [c.text() for c in voronoi_calls(auto, 12)] == [CALL]  # not resolved yet
    assert [c.text() for c in voronoi_calls(auto, 12, uncertainty="Std")] == [
        CALL,
        second_call("Std"),
    ]


@pytest.mark.parametrize(
    ("requested", "is_discrete", "log", "stats", "expected"),
    [
        (None, False, True, ["Median", "Std"], None),
        ("Std", True, False, ["Mode", "Std"], "Std"),  # named: as is when the file has it
        ("Std", True, False, ["Mode", "Entropy"], None),  # named, missing: no second call
        ("LogStd", False, True, ["Median", "Std"], None),
        ("auto", True, False, ["Mode", "Entropy", "Std"], "Entropy"),
        ("auto", True, False, ["Mode", "Std"], "Std"),
        ("auto", True, False, ["Mode", "P"], None),
        ("auto", False, True, ["Median", "LogStd", "Std"], "LogStd"),
        ("auto", False, False, ["Median", "LogStd", "Std"], "Std"),
        ("auto", False, True, ["Median", "Std"], "Std"),
        ("auto", False, True, ["Median", "Entropy"], None),
        ("auto", False, False, ["Median", "LogStd"], None),
        ("auto", False, True, [], None),
    ],
)
def test_auto_resolves_from_the_first_call(
    requested: str | None, is_discrete: bool, log: bool, stats: list[str], expected: str | None
):
    assert resolve_uncertainty_stat(requested, is_discrete, log, stats) == expected


# -- the estimate, and a named statistic the file does not hold -----------------------------------------------

MISSING = [
    {"uncertainty_stat": "LogStd"},  # M1 has Median, Mean, Std only
    {"uncertainty_stat": "Entropy"},
    {"model": 2, "stat": "Mode", "uncertainty_stat": "Std"},  # M2 has Mode, Entropy, P
]


@pytest.mark.parametrize("change", MISSING)
def test_a_named_uncertainty_stat_the_file_does_not_hold_is_not_refused_and_counts_nothing(
    opened: TestClient, change: dict
):
    plain_change = {k: v for k, v in change.items() if k != "uncertainty_stat"}
    plain = opened.post("/api/jobs/estimate", json=body(**plain_change)).json()
    response = opened.post("/api/jobs/estimate", json=body(**change))
    assert response.status_code == 200, response.text
    assert response.json() == plain  # no second array, no block: the estimate of the plain job
    # a missing `stat` is still the constant 409
    missing = opened.post("/api/jobs/estimate", json=body(stat="LogStd", uncertainty_stat="Std"))
    assert missing.status_code == 409 and missing.json() == NOT_POSTERIOR


@pytest.mark.slow
@pytest.mark.parametrize("change", MISSING)
def test_a_named_uncertainty_stat_the_file_does_not_hold_gives_no_block(
    opened: TestClient, change: dict
):
    status = run(opened, **change)  # the start agrees with the estimate: not refused
    assert status["state"] == "done", status
    model, stat = change.get("model", 1), change.get("stat", "Median")
    first = CALL.replace("im=1", f"im={model}").replace('"Median"', f'"{stat}"')
    assert status["library_calls"] == [first]  # no second call
    assert status["voronoi3d_params"]["uncertainty_stat"] == change["uncertainty_stat"]
    assert status["voronoi3d_result"]["uncertainty_note"] is None
    meta, parts = raw_blocks(opened.get(f"/api/jobs/{status['id']}/voronoi3d"))
    assert set(meta) == PLAIN_META_KEYS and len(parts) == 6
    assert meta["library_call"] == first


@pytest.mark.parametrize(
    ("change", "layers", "stat_bytes"),
    [
        ({"uncertainty_stat": "Std"}, 6, N * 6 * 8),
        ({"uncertainty_stat": "auto"}, 6, N * 6 * 8),
        ({"model": 2, "stat": "Mode", "uncertainty_stat": "Entropy"}, 3, N * 3 * 8),
        ({"model": 2, "stat": "Mode", "uncertainty_stat": "auto"}, 3, N * 3 * 8),
        ({"stat": "Std", "uncertainty_stat": "Std"}, 6, N * 6 * 8),  # allowed: nothing invented
    ],
)
def test_the_estimate_counts_the_second_array_and_block(
    opened: TestClient, change: dict, layers: int, stat_bytes: int
):
    plain_change = {k: v for k, v in change.items() if k != "uncertainty_stat"}
    plain = opened.post("/api/jobs/estimate", json=body(**plain_change)).json()
    response = opened.post("/api/jobs/estimate", json=body(**change))
    assert response.status_code == 200, response.text
    both = response.json()
    cells = N * layers
    assert both["voronoi3d"]["layer_cells"] == plain["voronoi3d"]["layer_cells"] == cells
    assert both["voronoi3d"]["transfer_bytes"] == plain["voronoi3d"]["transfer_bytes"] + 4 * cells
    assert plain["post_bytes"] == stat_bytes and both["post_bytes"] == 2 * stat_bytes
    assert both["seconds_min"] > plain["seconds_min"] and both["seconds_max"] > plain["seconds_max"]
    assert both["voronoi3d"]["suggested_stride"] == plain["voronoi3d"]["suggested_stride"]


def test_auto_without_an_uncertainty_statistic_is_not_refused_and_counts_nothing(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    edit_post(folder, lambda f: f.__delitem__("M1/Std"))
    client = open_client(make_app, make_client, folder)
    plain = client.post("/api/jobs/estimate", json=body()).json()
    auto = client.post("/api/jobs/estimate", json=body(uncertainty_stat="auto"))
    assert auto.status_code == 200, auto.text
    assert auto.json() == plain
    named = client.post("/api/jobs/estimate", json=body(uncertainty_stat="Std"))
    assert named.status_code == 200 and named.json() == plain


# -- the alignment -------------------------------------------------------------------------------------------


def second(sounding: list[int], values: list[list[float]], iz: list[int] | None = None) -> dict:
    return {
        "sounding": np.asarray(sounding),
        "iz": np.asarray([0, 1] if iz is None else iz),
        "values": np.asarray(values, dtype=float).reshape(len(sounding), -1 if sounding else 2),
    }


def test_alignment_puts_values_on_the_rows_of_the_first_call_by_sounding():
    columns = small_columns()  # soundings [0, 2], 2 layers
    aligned = align_uncertainty(columns, second([0, 2], [[0.1, 0.2], [0.3, np.nan]]))
    np.testing.assert_array_equal(aligned, [[0.1, 0.2], [0.3, np.nan]])
    # another order of the rows: still by sounding
    swapped = align_uncertainty(columns, second([2, 0], [[0.3, 0.4], [0.1, 0.2]]))
    np.testing.assert_array_equal(swapped, [[0.1, 0.2], [0.3, 0.4]])
    # the second call dropped sounding 0 (all NaN in that statistic): its row is NaN
    dropped = align_uncertainty(columns, second([2], [[0.3, 0.4]]))
    assert dropped.shape == (2, 2) and np.isnan(dropped[0]).all()
    np.testing.assert_array_equal(dropped[1], [0.3, 0.4])
    assert np.isnan(align_uncertainty(columns, second([], []))).all()


@pytest.mark.parametrize(
    "extra",
    [
        second([0, 2], [[0.1, 0.2], [0.3, 0.4]], iz=[0, 2]),  # other layers
        second([0, 2], [[0.1], [0.3]], iz=[0]),  # fewer layers
        second([0, 1], [[0.1, 0.2], [0.3, 0.4]]),  # a sounding without a column
        second([2, 2], [[0.1, 0.2], [0.3, 0.4]]),  # twice
        {"sounding": np.array([0, 2]), "iz": np.array([0, 1]), "values": np.zeros((2, 3))},
    ],
)
def test_alignment_refuses_columns_that_are_not_those_of_the_first_call(extra: dict):
    with pytest.raises(ValueError):
        align_uncertainty(small_columns(), extra)


def test_an_iz_mismatch_is_a_value_error_with_a_constant_text():
    with pytest.raises(ValueError, match="^the uncertainty layers are not those of the statistic$"):
        align_uncertainty(small_columns(), second([0, 2], [[1, 2], [3, 4]], iz=[1, 2]))


# -- the 7th block and the meta ------------------------------------------------------------------------------


def test_pack_appends_the_uncertainty_block_and_its_meta_fields():
    columns = small_columns()  # values [[1, 2], [3, NaN]]
    params = Voronoi3dParams(model=1, stat="Median", uncertainty_stat="auto")
    # cell [1, 1] has an uncertainty but no value: left out of the ranges; cell [1, 0] has a value only
    spread = np.array([[0.1, 0.2], [np.nan, 9.0]])
    blocks, meta, result = pack_voronoi(columns, params, 3, "ig.a()\nig.b()", 0, spread, "Std")
    assert [b["name"] for b in meta["blocks"]] == [*VORONOI3D_BLOCKS, "uncertainty"]
    last = meta["blocks"][-1]
    assert last["dtype"] == "float32" and last["shape"] == [2, 2] and last["nbytes"] == 16
    at = 0
    for block, array in zip(meta["blocks"], blocks, strict=True):
        assert block["offset_bytes"] == at and at % 4 == 0 and array.nbytes == block["nbytes"]
        at += block["nbytes"]
    assert result["body_bytes"] == at
    assert blocks[-1].dtype == np.dtype("<f4")
    np.testing.assert_array_equal(blocks[-1], spread.astype("f4"))  # sent whole, NaN kept
    assert meta["uncertainty_stat"] == "Std"  # resolved, never "auto"
    # over the float32 values as sent
    sent = [float(np.float32(0.1)), float(np.float32(0.2))]
    assert meta["uncertainty_range"] == sent
    assert meta["uncertainty_percentiles"] == pytest.approx(np.percentile(sent, [5, 95]))
    assert meta["library_call"] == "ig.a()\nig.b()"
    header = json.loads(meta_json(Voronoi3dMeta(**meta)))
    assert set(VORONOI3D_UNCERTAINTY_FIELDS) <= set(header)
    # the size summary (and so the .vtu) is that of the statistic: the uncertainty adds body bytes only
    plain_blocks, plain_meta, plain_result = pack_voronoi(
        columns, Voronoi3dParams(model=1, stat="Median"), 3, "ig.a()"
    )
    assert {**plain_result, "body_bytes": at} == result
    assert len(plain_blocks) == 6 and plain_result["body_bytes"] == at - 16
    for a, b in zip(plain_blocks, blocks[:6], strict=False):
        assert a.tobytes() == b.tobytes()
    plain_header = json.loads(meta_json(Voronoi3dMeta(**plain_meta)))
    assert set(plain_header) == PLAIN_META_KEYS
    assert {k: v for k, v in header.items() if k not in VORONOI3D_UNCERTAINTY_FIELDS} == {
        **plain_header,
        "library_call": "ig.a()\nig.b()",
        "blocks": header["blocks"],
    }


@pytest.mark.parametrize("flat", [0.1, 1 / 3, 123.456789, 1e-7])
def test_a_flat_uncertainty_range_equals_the_float32_cell_value_exactly(flat: float):
    columns = small_columns()  # values [[1, 2], [3, NaN]]
    params = Voronoi3dParams(model=1, stat="Median", uncertainty_stat="Std")
    spread = np.full((2, 2), flat)  # not representable in float32: float64 and float32 differ
    assert float(np.float32(flat)) != flat
    blocks, meta, _ = pack_voronoi(columns, params, 3, "ig.x()", 0, spread, "Std")
    cell = float(blocks[-1][0, 0])  # what the client reads
    assert meta["uncertainty_range"] == [cell, cell]
    assert meta["uncertainty_percentiles"] == [cell, cell]
    header = json.loads(meta_json(Voronoi3dMeta(**meta)))
    assert header["uncertainty_range"] == [cell, cell]  # the JSON round trip keeps it
    assert np.float32(header["uncertainty_range"][0]) == blocks[-1][0, 0]


def test_no_cell_with_both_values_gives_null_ranges_and_the_block_all_the_same():
    columns = small_columns()  # values [[1, 2], [3, NaN]]
    params = Voronoi3dParams(model=1, stat="Median", uncertainty_stat="Std")
    for spread in (np.full((2, 2), np.nan), np.array([[np.nan, np.nan], [np.nan, 0.7]])):
        blocks, meta, _ = pack_voronoi(columns, params, 3, "ig.x()", 0, spread, "Std")
        assert len(blocks) == 7 and meta["blocks"][-1]["name"] == "uncertainty"
        assert meta["uncertainty_range"] is None and meta["uncertainty_percentiles"] is None
        header = json.loads(meta_json(Voronoi3dMeta(**meta)))
        assert header["uncertainty_stat"] == "Std"
        assert header["uncertainty_range"] is None and header["uncertainty_percentiles"] is None


def test_pack_refuses_an_uncertainty_that_does_not_match():
    columns = small_columns()
    params = Voronoi3dParams(model=1, stat="Median", uncertainty_stat="Std")
    with pytest.raises(ValueError):  # the wrong shape
        pack_voronoi(columns, params, 3, "ig.x()", 0, np.zeros((2, 3)), "Std")
    with pytest.raises(ValueError):  # values without a statistic
        pack_voronoi(columns, params, 3, "ig.x()", 0, np.zeros((2, 2)))
    with pytest.raises(ValueError):  # not the statistic the request named
        pack_voronoi(columns, params, 3, "ig.x()", 0, np.zeros((2, 2)), "Entropy")
    with pytest.raises(ValueError):  # not asked for
        pack_voronoi(
            columns,
            Voronoi3dParams(model=1, stat="Median"),
            3,
            "ig.x()",
            0,
            np.zeros((2, 2)),
            "Std",
        )
    # `auto` that resolved to nothing: the plain result
    auto = Voronoi3dParams(model=1, stat="Median", uncertainty_stat="auto")
    blocks, meta, _ = pack_voronoi(columns, auto, 3, "ig.x()")
    assert len(blocks) == 6 and set(json.loads(meta_json(Voronoi3dMeta(**meta)))) == PLAIN_META_KEYS


def test_the_contract_of_the_uncertainty_fields():
    schema = Voronoi3dMeta.model_json_schema(mode="serialization")
    for name in VORONOI3D_UNCERTAINTY_FIELDS:
        assert name not in schema.get("required", [])
        assert "default" not in schema["properties"][name]
    stat = schema["properties"]["uncertainty_stat"]
    assert "anyOf" not in stat and set(stat["enum"]) == {
        "Entropy",
        "LogStd",
        "Std",
    }  # never null, never auto
    for name in ("uncertainty_range", "uncertainty_percentiles"):  # null: no cell has both values
        assert {"type": "null"} in schema["properties"][name]["anyOf"]
    block = Voronoi3dMeta.model_json_schema()["$defs"]["Voronoi3dBlock"]
    assert "uncertainty" in block["properties"]["name"]["enum"]
    request = Voronoi3dJobRequest.model_json_schema()["properties"]["uncertainty_stat"]
    assert request["anyOf"][0]["enum"] == ["auto", "Entropy", "LogStd", "Std"]


# -- the worker, end to end ----------------------------------------------------------------------------------


@pytest.mark.slow
def test_a_job_without_the_option_serves_what_it_served_before(opened: TestClient, folder: Path):
    plain = run(opened)
    assert plain["state"] == "done", plain
    response = opened.get(f"/api/jobs/{plain['id']}/voronoi3d")
    meta, parts = raw_blocks(response)
    assert set(meta) == PLAIN_META_KEYS  # no uncertainty field, not even null
    assert [b["name"] for b in meta["blocks"]] == list(VORONOI3D_BLOCKS)
    assert meta["library_call"] == CALL and plain["library_calls"] == [CALL]
    # the body is the six blocks of the library's columns, as packed before the option existed
    lib = library_columns(folder, ii=np.arange(N), im=1, key="Median", r_max=150.0, iz_step=1)
    origin = np.asarray(meta["origin"])
    expected = [
        (lib["xy"] - origin[:2]).astype("<f4"),
        (lib["elevation"] - origin[2]).astype("<f4"),
        lib["poly_offset"].astype("<u4"),
        (lib["poly_xy"] - origin[:2]).astype("<f4"),
        lib["values"].astype("<f4"),
        lib["sounding"].astype("<u4"),
    ]
    assert response.content == b"".join(a.tobytes() for a in expected)

    # with the option: the same six blocks byte for byte, then the uncertainty; the same meta otherwise
    both = run(opened, uncertainty_stat="auto")  # M1 is on a log scale without LogStd: Std
    assert both["state"] == "done", both
    assert both["library_calls"] == [CALL, second_call("Std")]
    assert both["voronoi3d_params"]["uncertainty_stat"] == "auto"
    meta2, parts2 = raw_blocks(opened.get(f"/api/jobs/{both['id']}/voronoi3d"))
    assert parts2[:6] == parts and len(parts2) == 7
    assert meta2["uncertainty_stat"] == "Std"
    rest = {k: v for k, v in meta2.items() if k not in VORONOI3D_UNCERTAINTY_FIELDS}
    assert rest == {
        **meta,
        "library_call": f"{CALL}\n{second_call('Std')}",
        "blocks": meta2["blocks"],
    }
    assert meta2["blocks"][:6] == meta["blocks"]
    assert both["voronoi3d_result"] == {
        **plain["voronoi3d_result"],
        "body_bytes": plain["voronoi3d_result"]["body_bytes"] + meta2["blocks"][6]["nbytes"],
    }


@pytest.mark.slow
def test_the_uncertainty_is_the_library_value_aligned_by_sounding(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    def drop_sounding_3(f: Any) -> None:
        std = f["M1/Std"][...]
        std[3, :] = np.nan  # the second call leaves sounding 3 out: its row is NaN
        f["M1/Std"][...] = std

    edit_post(folder, drop_sounding_3)
    client = open_client(make_app, make_client, folder)
    estimate = client.post("/api/jobs/estimate", json=body(uncertainty_stat="Std")).json()
    status = run(client, uncertainty_stat="Std")
    assert status["state"] == "done", status
    assert status["library_calls"] == [CALL, second_call("Std")]
    assert status["voronoi3d_params"]["uncertainty_stat"] == "Std"
    assert status["question_text"] == "3D M1 Median, every sounding, uncertainty Std"
    response = client.get(f"/api/jobs/{status['id']}/voronoi3d")
    meta, parts = raw_blocks(response)
    assert meta["library_call"] == f"{CALL}\n{second_call('Std')}"
    assert [b["name"] for b in meta["blocks"]] == [*VORONOI3D_BLOCKS, "uncertainty"]
    nc, nz = meta["n_columns"], meta["n_layers"]
    assert meta["blocks"][6]["shape"] == [nc, nz] and meta["blocks"][6]["dtype"] == "float32"
    assert len(response.content) <= estimate["voronoi3d"]["transfer_bytes"]
    sounding = as_array(parts[5], meta["blocks"][5])
    values = as_array(parts[4], meta["blocks"][4])
    spread = as_array(parts[6], meta["blocks"][6])

    # the golden: the library's two calls on the same files
    lib = library_columns(folder, ii=np.arange(N), im=1, key="Median", r_max=150.0, iz_step=1)
    std = library_columns(folder, ii=lib["sounding"], im=1, key="Std", r_max=150.0, iz_step=1)
    assert 3 in lib["sounding"] and 3 not in std["sounding"]  # dropped by the second call only
    assert sounding.tolist() == lib["sounding"].tolist()
    assert np.isnan(spread[sounding.tolist().index(3)]).all()
    for r, s in enumerate(sounding.tolist()):
        if s != 3:
            k = std["sounding"].tolist().index(s)
            np.testing.assert_array_equal(spread[r], std["values"][k].astype("f4"))
    both = np.isfinite(values) & np.isfinite(spread)
    expected = spread[both].astype(float)
    assert meta["uncertainty_stat"] == "Std"
    assert meta["uncertainty_range"] == pytest.approx([expected.min(), expected.max()])
    assert meta["uncertainty_percentiles"] == pytest.approx(
        np.percentile(expected, [5, 95]), rel=1e-6
    )

    # the .vtu stays that of the statistic: its calls and provenance do not name the second call
    vtu = client.post("/api/jobs", json={"kind": "voronoi3d_vtu", "parent": status["id"]})
    assert vtu.status_code == 200, vtu.text
    exported = wait(client, vtu.json()["id"])
    assert exported["state"] == "done", exported
    assert exported["library_calls"] == [CALL, "ig.voronoi_columns_to_grid(columns)"]
    download = client.get(f"/api/jobs/{exported['id']}/vtu")
    target = folder.parent / "u.vtu"
    target.write_bytes(download.content)
    grid = importlib.import_module("pyvista").read(str(target))
    provenance = json.loads(str(np.asarray(grid.field_data["integrate_ui_provenance"]).ravel()[0]))
    assert provenance["library_calls"] == [CALL, "ig.voronoi_columns_to_grid(columns)"]
    golden = importlib.import_module("integrate").voronoi_columns_to_grid(lib)
    np.testing.assert_allclose(np.sort(grid.cell_data["value"]), np.sort(golden.cell_data["value"]))


@pytest.mark.slow
@pytest.mark.parametrize(
    ("change", "expected"),
    [
        ({"model": 2, "stat": "Mode"}, "Entropy"),  # discrete
        ({}, "LogStd"),  # Median on a log scale, LogStd in the file
        ({"stat": "Std"}, "Std"),  # Std is not on a log scale
    ],
)
def test_auto_resolves_after_the_first_call(
    make_app: MakeApp, make_client: MakeClient, folder: Path, change: dict, expected: str
):
    edit_post(folder, lambda f: f.create_dataset("M1/LogStd", data=np.log10(f["M1/Std"][...])))
    client = open_client(make_app, make_client, folder)
    status = run(client, uncertainty_stat="auto", **change)
    assert status["state"] == "done", status
    model = change.get("model", 1)
    assert status["library_calls"][1] == second_call(expected, model)
    meta, _ = raw_blocks(client.get(f"/api/jobs/{status['id']}/voronoi3d"))
    assert meta["uncertainty_stat"] == expected
    assert meta["library_call"].split("\n") == status["library_calls"]


@pytest.mark.slow
def test_auto_without_a_statistic_serves_the_plain_result(
    make_app: MakeApp, make_client: MakeClient, folder: Path
):
    edit_post(folder, lambda f: f.__delitem__("M1/Std"))
    client = open_client(make_app, make_client, folder)
    status = run(client, uncertainty_stat="auto")
    assert status["state"] == "done", status
    assert status["library_calls"] == [CALL]
    meta, parts = raw_blocks(client.get(f"/api/jobs/{status['id']}/voronoi3d"))
    assert set(meta) == PLAIN_META_KEYS and len(parts) == 6


@pytest.mark.slow
@pytest.mark.parametrize("requested", ["Std", "auto"])
def test_an_all_nan_uncertainty_keeps_the_first_call_and_notes_the_library_message(
    make_app: MakeApp, make_client: MakeClient, folder: Path, requested: str
):
    def all_nan(f: Any) -> None:
        f["M1/Std"][...] = np.nan

    edit_post(folder, all_nan)
    client = open_client(make_app, make_client, folder)
    plain = run(client)
    status = run(client, uncertainty_stat=requested)
    assert status["state"] == "done", status  # the second call never fails the build
    assert status["error_code"] is None and status["error_detail"] is None
    assert status["library_calls"] == [CALL]  # the refused call is not listed
    result = status["voronoi3d_result"]
    assert result["uncertainty_note"] == (
        "ValueError: post_to_voronoi_columns: /M1/Std is NaN for all selected soundings"
    )
    assert {**result, "uncertainty_note": None} == plain["voronoi3d_result"]
    meta, parts = raw_blocks(client.get(f"/api/jobs/{status['id']}/voronoi3d"))
    plain_meta, plain_parts = raw_blocks(client.get(f"/api/jobs/{plain['id']}/voronoi3d"))
    assert set(meta) == PLAIN_META_KEYS and meta == plain_meta and parts == plain_parts


def worker_with_uncertainty(tmp_path: Path, folder: Path, requested: str = "Std") -> Path:
    """A worker directory of a job with `uncertainty_stat` (the statistics of M1 as the parent lists them)."""
    directory = worker_dir(tmp_path, folder)
    spec = json.loads((directory / "spec.json").read_text())
    spec["request"]["uncertainty_stat"] = requested
    spec["stats"] = ["Median", "Mean", "Std"]
    (directory / "spec.json").write_text(json.dumps(spec))
    return directory


def refusing(monkeypatch: pytest.MonkeyPatch, error: BaseException, keys: list[str]) -> None:
    """The library's `post_to_voronoi_columns`, raising `error` for the key `Std` (the second call)."""
    ig = importlib.import_module("integrate")
    real = ig.post_to_voronoi_columns

    def call(*args: Any, **kwargs: Any) -> dict:
        keys.append(kwargs["key"])
        if kwargs["key"] == "Std":
            raise error
        return real(*args, **kwargs)

    monkeypatch.setattr(ig, "post_to_voronoi_columns", call)


@pytest.mark.parametrize("requested", ["Std", "auto"])
@pytest.mark.parametrize(
    ("error", "note"),
    [
        (
            ValueError("post_to_voronoi_columns: /M1/Std is NaN for all selected soundings"),
            "ValueError: post_to_voronoi_columns: /M1/Std is NaN for all selected soundings",
        ),
        (KeyError("Std"), "KeyError: 'Std'"),
    ],
)
def test_the_worker_keeps_the_first_call_when_the_library_refuses_the_second(
    tmp_path: Path,
    folder: Path,
    monkeypatch: pytest.MonkeyPatch,
    requested: str,
    error: BaseException,
    note: str,
):
    from integrate_ui.adapter import query_worker

    keys: list[str] = []
    refusing(monkeypatch, error, keys)
    directory = worker_with_uncertainty(tmp_path, folder, requested)
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_OK
    assert keys == ["Median", "Std"]  # M1 is on a log scale without LogStd: auto is Std
    assert not (directory / "error.json").exists()
    written = json.loads((directory / query_worker.META).read_text())
    assert written["result"]["uncertainty_note"] == note
    header = json.loads(meta_json(Voronoi3dMeta(**written["meta"])))
    assert set(header) == PLAIN_META_KEYS  # no uncertainty field, one call
    assert header["library_call"] == CALL
    assert [b["name"] for b in header["blocks"]] == list(VORONOI3D_BLOCKS)
    body_bytes = (directory / query_worker.VORONOI_BODY).stat().st_size
    assert body_bytes == written["result"]["body_bytes"]


def test_the_note_is_one_short_line_without_a_path(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    from integrate_ui.adapter import query_worker
    from integrate_ui.jobs.models import MAX_UNCERTAINTY_NOTE

    refusing(monkeypatch, ValueError(f"cannot read {folder}/post.h5\n" + "x" * 1000), [])
    directory = worker_with_uncertainty(tmp_path, folder, "auto")
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_OK
    note = json.loads((directory / query_worker.META).read_text())["result"]["uncertainty_note"]
    assert note.startswith("ValueError: cannot read <path> x")
    assert len(note) <= MAX_UNCERTAINTY_NOTE and "\n" not in note and str(folder) not in note


def test_any_other_exception_of_the_second_call_still_fails_the_job(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    from integrate_ui.adapter import query_worker

    refusing(monkeypatch, RuntimeError("something else"), [])
    directory = worker_with_uncertainty(tmp_path, folder)
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_ERROR
    detail = json.loads((directory / "error.json").read_text())["detail"]
    assert detail == "RuntimeError: something else"
    assert not (directory / query_worker.META).exists()


def test_a_named_statistic_the_parent_did_not_list_makes_no_second_call(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    from integrate_ui.adapter import query_worker

    keys: list[str] = []
    refusing(monkeypatch, AssertionError("never called"), keys)
    directory = worker_with_uncertainty(tmp_path, folder, "LogStd")
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_OK
    assert keys == ["Median"]
    written = json.loads((directory / query_worker.META).read_text())
    assert "uncertainty_note" not in written["result"]
    assert written["meta"]["library_call"] == CALL


def test_the_worker_refuses_an_iz_mismatch_of_the_second_call(
    tmp_path: Path, folder: Path, monkeypatch: pytest.MonkeyPatch
):
    from integrate_ui.adapter import query_worker

    ig = importlib.import_module("integrate")
    real = ig.post_to_voronoi_columns
    keys: list[str] = []

    def shifted(*args: Any, **kwargs: Any) -> dict:
        keys.append(kwargs["key"])
        out = real(*args, **kwargs)
        if kwargs["key"] == "Std":
            out["iz"] = out["iz"] + 1
        return out

    monkeypatch.setattr(ig, "post_to_voronoi_columns", shifted)
    directory = worker_with_uncertainty(tmp_path, folder)
    assert run_worker(directory, monkeypatch) == query_worker.EXIT_ERROR
    assert keys == ["Median", "Std"]
    assert not (directory / "error.json").exists()  # the app's own check: no library detail
    assert not (directory / query_worker.VORONOI_BODY).exists()
    assert not (directory / query_worker.META).exists()
