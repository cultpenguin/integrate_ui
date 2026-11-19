"""`inspect_h5`: metadata-only HDF5 inspection through the library (plan "HDF5 inspector, slice 1", Review Focus 1-4).

Fixtures are tiny HDF5 files generated with h5py in `tmp_path`. Nothing in an output or an exception may carry a
path, library text or captured stdout/stderr.
"""

import importlib
import json
import os
import socket
import sys
import threading
from pathlib import Path
from typing import Any

import h5py
import numpy as np
import pytest
from integrate_ui.adapter import h5 as h5_module
from integrate_ui.adapter.h5 import (
    MAX_ATTRS,
    MAX_DATASETS,
    H5Inspection,
    LibraryUnavailable,
    NotHdf5,
    UnreadableHdf5,
    inspect_h5,
    json_safe,
)

EXAMPLE_PRIOR = (
    Path(__file__).resolve().parents[3] / "integrate_module/examples/DAUGAARD_CMP_PRIOR_N1000.h5"
)
SIGNATURE = b"\x89HDF\r\n\x1a\n"
OUTSIDE_NAME = "distinctive_outside_dataset_xyzzy"


def _assert_clean(text: str, tmp_path: Path) -> None:
    assert str(tmp_path) not in text
    assert str(tmp_path.parent) not in text
    assert tmp_path.name not in text


def _assert_model_clean(model: H5Inspection, tmp_path: Path) -> None:
    dumped = model.model_dump_json()
    _assert_clean(dumped, tmp_path)
    assert "NaN" not in dumped and "Infinity" not in dumped
    json.loads(dumped, parse_constant=lambda token: pytest.fail(f"non-JSON token {token}"))


@pytest.fixture
def data_h5(tmp_path: Path) -> Path:
    path = tmp_path / "data.h5"
    with h5py.File(path, "w") as f:
        for name in ("UTMX", "UTMY", "ELEVATION", "LINE"):
            f[name] = np.arange(5, dtype="f8")
        f["D1/d_obs"] = np.ones((5, 3))
        f["D1"].attrs["noise_model"] = "gaussian"
        f.attrs["title"] = "demo"
    return path


@pytest.fixture
def prior_h5(tmp_path: Path) -> Path:
    path = tmp_path / "prior.h5"
    with h5py.File(path, "w") as f:
        m1 = f.create_dataset("M1", data=np.ones((10, 5)))
        m1.attrs["name"] = "Resistivity"
        m1.attrs["is_discrete"] = 0
        m1.attrs["x"] = np.array([0.0, 10.0, 20.0, 30.0, 40.0, 50.0])
        m2 = f.create_dataset("M2", data=np.ones((10, 3)))
        m2.attrs["name"] = "Lithology"
        m2.attrs["is_discrete"] = 1
        m2.attrs["x"] = np.array([0.0, 5.0, 10.0, 15.0])
        m2.attrs["class_id"] = np.array([1, 2])
        m2.attrs["class_name"] = np.array(["Sand", "Clay"], dtype=h5py.string_dtype())
        f["M10"] = np.ones((10, 1))  # model index 10 sorts after 2
        f["M10"].attrs["x"] = np.array([0.0, 1.0])
        f["D1"] = np.ones((10, 4))
    return path


@pytest.fixture
def post_h5(tmp_path: Path) -> Path:
    path = tmp_path / "post.h5"
    with h5py.File(path, "w") as f:
        f["i_use"] = np.zeros((4, 2), dtype="i4")
        f["T"] = np.zeros(4)
        f["EV"] = np.zeros(4)
    return path


def test_data_file(data_h5: Path, tmp_path: Path):
    result = inspect_h5(data_h5)

    assert result.file_name == "data.h5"
    assert result.file_type == "DATA"
    assert result.size_bytes == data_h5.stat().st_size
    assert result.root_attributes == {"title": "demo"}
    by_name = {d.name: d for d in result.datasets}
    assert set(by_name) == {"UTMX", "UTMY", "ELEVATION", "LINE", "D1/d_obs"}
    assert by_name["D1/d_obs"].shape == [5, 3]
    assert by_name["D1/d_obs"].dtype == "float64"
    assert by_name["UTMX"].attributes == {}
    assert result.truncated is False
    assert result.prior_models is None
    assert result.source["file_type"] == "integrate.integrate_io.hdf5_info"
    _assert_model_clean(result, tmp_path)


def test_prior_file_models_come_from_the_library(prior_h5: Path, tmp_path: Path):
    result = inspect_h5(prior_h5)

    assert result.file_type == "PRIOR"
    assert result.prior_models is not None
    assert [m.index for m in result.prior_models] == [1, 2, 10]
    first, second, third = result.prior_models
    assert (first.name, first.is_discrete) == ("Resistivity", False)
    assert (first.depth_min, first.depth_max, first.n_layers) == (0.0, 50.0, 5)
    assert first.class_names is None
    assert second.is_discrete is True
    assert second.class_names == ["Sand", "Clay"]
    assert (second.depth_max, second.n_layers) == (15.0, 3)
    assert third.name == "M10"  # no `name` attribute: the library's own default
    assert result.source["prior_models"] == "integrate.integrate_query.get_prior_model_info"
    _assert_model_clean(result, tmp_path)


def test_prior_model_without_x_degrades(tmp_path: Path):
    path = tmp_path / "prior_nox.h5"
    with h5py.File(path, "w") as f:
        f["M1"] = np.ones((3, 2))
        f["M2"] = np.ones((3, 2))
        f["M2"].attrs["x"] = np.array([0.0, 1.0, 2.0])
    result = inspect_h5(path)

    assert result.file_type == "PRIOR"
    assert result.prior_models is not None
    broken, fine = result.prior_models
    assert broken.index == 1 and broken.name == "M1"
    assert broken.is_discrete is None and broken.depth_min is None
    assert broken.depth_max is None and broken.n_layers is None and broken.class_names is None
    assert (fine.depth_max, fine.n_layers) == (2.0, 2)


def test_post_unknown_and_empty(post_h5: Path, tmp_path: Path):
    assert inspect_h5(post_h5).file_type == "POST"

    unknown = tmp_path / "unknown.h5"
    with h5py.File(unknown, "w") as f:
        f["something"] = np.arange(3)
    result = inspect_h5(unknown)
    assert result.file_type == "UNKNOWN" and result.prior_models is None

    empty = tmp_path / "empty.h5"
    with h5py.File(empty, "w"):
        pass
    result = inspect_h5(empty)
    assert result.file_type == "UNKNOWN" and result.datasets == []
    assert result.root_attributes == {} and result.truncated is False


def test_attribute_values_are_json_safe(tmp_path: Path):
    path = tmp_path / "attrs.h5"
    with h5py.File(path, "w") as f:
        # POST-like: the library decodes dataset attributes of an UNKNOWN file as UTF-8 and fails on bad bytes
        ds = f.create_dataset("i_use", data=np.zeros((4, 2), dtype="i4"))
        f["T"] = np.zeros(4)
        f["EV"] = np.zeros(4)
        a = ds.attrs
        a["fixed_bytes"] = np.bytes_(b"abc")
        a["non_utf8_fixed"] = np.bytes_(b"ab\xff\xfecd")
        a["control"] = "tab\there\x1besc\x07bell"
        a["huge"] = "x" * 1_000_000
        a["nan"] = np.float64("nan")
        a["inf"] = np.float32("inf")
        a["f32"] = np.float32(1.5)
        a["u8"] = np.uint8(200)
        a["flag"] = np.bool_(True)
        a["small"] = np.array([1.0, np.nan, 3.0])
        a["large"] = np.arange(100.0)
        a["two_d"] = np.zeros((10, 10), dtype="i2")
        a["strings"] = np.array(["a", "b"], dtype=h5py.string_dtype())
        a["compound"] = np.zeros(2, dtype=[("x", "f4"), ("y", "i4")])
        a["vlen"] = np.array([np.arange(3), np.arange(2)], dtype=h5py.vlen_dtype(np.int32))
        a["objref"] = ds.ref
        a["regref"] = ds.regionref[0:2]
        a["enum"] = np.array(1, dtype=h5py.enum_dtype({"A": 0, "B": 1}, basetype="i1"))
        a["empty"] = h5py.Empty("f8")
        a["opaque"] = np.void(b"\x01\x02")
        f.attrs["rootbig"] = np.arange(1000)

    result = inspect_h5(path)

    assert result.file_type == "POST"
    attrs = {d.name: d for d in result.datasets}["i_use"].attributes
    assert attrs["fixed_bytes"] == "abc"
    assert "�" in attrs["non_utf8_fixed"]
    assert "\x00" not in attrs["control"] and "\x07" not in attrs["control"]
    assert isinstance(attrs["huge"], str) and len(attrs["huge"]) <= 500
    assert attrs["nan"] is None and attrs["inf"] is None
    assert attrs["f32"] == 1.5 and attrs["u8"] == 200 and attrs["flag"] is True
    assert attrs["small"] == [1.0, None, 3.0]
    assert attrs["large"] == {"array": True, "shape": [100], "dtype": "float64"}
    assert attrs["two_d"] == {"array": True, "shape": [10, 10], "dtype": "int16"}
    assert attrs["strings"] == ["a", "b"]
    for key in ("compound", "vlen", "objref", "regref", "opaque"):
        assert set(attrs[key]) == {"unsupported"}, key
    assert attrs["enum"] == 1
    assert attrs["empty"] is None
    assert result.root_attributes["rootbig"]["array"] is True
    _assert_model_clean(result, tmp_path)


def test_json_safe_direct():
    assert json_safe(b"\xff\xfeok") == "��ok"
    assert json_safe(np.int64(7)) == 7 and type(json_safe(np.int64(7))) is int
    assert json_safe(float("-inf")) is None
    assert json_safe([1, [2, float("nan")]]) == [1, [2, None]]
    assert json_safe(object()) == {"unsupported": "object"}
    assert json_safe(1 + 2j) == {"unsupported": "complex"}
    assert json_safe(np.arange(65)) == {"array": True, "shape": [65], "dtype": "int64"}
    assert len(json_safe("é" * 600)) == 500
    deep: Any = []
    for _ in range(50):
        deep = [deep]
    json.dumps(json_safe(deep))  # bounded nesting: never a RecursionError


def test_attribute_cap(tmp_path: Path):
    path = tmp_path / "manyattrs.h5"
    with h5py.File(path, "w") as f:
        for i in range(MAX_ATTRS + 50):
            f.attrs[f"a{i:04d}"] = i
        f["d"] = np.zeros(1)
        for i in range(MAX_ATTRS + 5):
            f["d"].attrs[f"b{i:04d}"] = i
    result = inspect_h5(path)

    assert len(result.root_attributes) == MAX_ATTRS
    assert len(result.datasets[0].attributes) == MAX_ATTRS


def test_names_are_sanitised(tmp_path: Path):
    path = tmp_path / "names.h5"
    with h5py.File(path, "w") as f:
        f["grp\x07/ds\x01"] = np.zeros(1)
        f["d"] = np.zeros(1)
        f["d"].attrs["k\x01ey"] = 1
    result = inspect_h5(path)

    for dataset in result.datasets:
        assert not any(ord(c) < 32 for c in dataset.name)
        assert not any(ord(c) < 32 for key in dataset.attributes for c in key)
    assert len(result.datasets) == 2


@pytest.mark.slow
def test_dataset_cap(tmp_path: Path):
    path = tmp_path / "many.h5"
    with h5py.File(path, "w") as f:
        for i in range(MAX_DATASETS + 1000):
            f.create_dataset(f"d{i:05d}", data=0)
    result = inspect_h5(path)

    assert len(result.datasets) == MAX_DATASETS
    assert result.truncated is True


def test_deep_nesting_does_not_recurse(tmp_path: Path):
    path = tmp_path / "deep.h5"
    with h5py.File(path, "w") as f:
        group = f
        for i in range(150):
            group = group.create_group(f"g{i}")
        group["leaf"] = np.zeros(1)
        f["shallow"] = np.zeros(1)
    old = sys.getrecursionlimit()
    sys.setrecursionlimit(200)  # a recursive walk could not survive this
    try:
        result = inspect_h5(path)
    finally:
        sys.setrecursionlimit(old)

    assert result.truncated is True  # the 150-deep leaf is beyond the depth bound
    assert [d.name for d in result.datasets] == ["shallow"]


def _outside_file(tmp_path: Path) -> Path:
    outside = tmp_path / "outside" / "other.h5"
    outside.parent.mkdir()
    with h5py.File(outside, "w") as f:
        f[OUTSIDE_NAME] = np.arange(3)
        f.create_group("grp")[OUTSIDE_NAME + "_inner"] = np.arange(3)
    return outside


@pytest.mark.parametrize("target", ["/", "/" + OUTSIDE_NAME, "/grp"])
def test_external_links_are_refused_and_never_followed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    target: str,
):
    outside = _outside_file(tmp_path)
    inside = tmp_path / "project" / "linked.h5"
    inside.parent.mkdir()
    with h5py.File(inside, "w") as f:
        f["real"] = np.zeros(2)
        f["ext"] = h5py.ExternalLink(str(outside), target)
    calls = _spies(monkeypatch)
    opened: list[str] = []
    real_file = h5py.File

    def tracking(name: Any, *args: Any, **kwargs: Any) -> Any:
        opened.append(str(name))
        return real_file(name, *args, **kwargs)

    monkeypatch.setattr(h5py, "File", tracking)

    with (
        caplog.at_level("DEBUG", logger="integrate_ui.adapter"),
        pytest.raises(UnreadableHdf5) as info,
    ):
        inspect_h5(inside)

    assert "hdf5_info" not in calls  # the library (which follows links itself) never saw the file
    assert opened == [str(inside)]  # only the file itself was opened, never the link target
    text = str(info.value) + repr(info.value.args) + caplog.text
    assert OUTSIDE_NAME not in text and "other.h5" not in text and str(outside.parent) not in text


def test_soft_links_are_not_listed_or_followed(tmp_path: Path):
    path = tmp_path / "soft.h5"
    with h5py.File(path, "w") as f:
        f["real"] = np.zeros(2)
        f["soft"] = h5py.SoftLink("/real")

    result = inspect_h5(path)

    assert [d.name for d in result.datasets] == ["real"]


def test_hard_link_cycles_terminate(tmp_path: Path):
    path = tmp_path / "cycle.h5"
    with h5py.File(path, "w") as f:
        f["M1"] = np.zeros(
            (2, 2)
        )  # PRIOR-like: the library's UNKNOWN analysis recurses forever on a cycle
        group = f.create_group("g")
        group["leaf"] = np.zeros(1)
        group["again"] = group  # a hard link back to its own group

    result = inspect_h5(path)

    assert [d.name for d in result.datasets] == ["M1", "g/leaf"]


def test_unreadable_signature_valid_file(tmp_path: Path, caplog: pytest.LogCaptureFixture):
    path = tmp_path / "trunc.h5"
    path.write_bytes(SIGNATURE + b"\x00" * 20)

    with (
        caplog.at_level("WARNING", logger="integrate_ui.adapter"),
        pytest.raises(UnreadableHdf5) as info,
    ):
        inspect_h5(path)

    assert str(info.value) == "unreadable HDF5 file"
    _assert_clean(repr(info.value) + str(info.value.__cause__), tmp_path)
    assert info.value.__cause__ is None and info.value.__suppress_context__
    assert caplog.records, "the failure detail goes to the log"


def test_truncated_real_file_is_unreadable(data_h5: Path):
    raw = data_h5.read_bytes()
    data_h5.write_bytes(raw[: len(raw) // 3])

    with pytest.raises(UnreadableHdf5):
        inspect_h5(data_h5)


def _spies(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []
    library = importlib.import_module("integrate.integrate_io")
    real_info, real_file = library.hdf5_info, h5py.File

    def info(*args: Any, **kwargs: Any) -> Any:
        calls.append("hdf5_info")
        return real_info(*args, **kwargs)

    def file(*args: Any, **kwargs: Any) -> Any:
        calls.append("h5py.File")
        return real_file(*args, **kwargs)

    monkeypatch.setattr(library, "hdf5_info", info)
    monkeypatch.setattr(h5py, "File", file)
    return calls


def test_non_hdf5_inputs_never_reach_the_library(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    calls = _spies(monkeypatch)
    text = tmp_path / "notes.h5"
    text.write_text("hello, not hdf5\n")
    empty = tmp_path / "empty.h5"
    empty.write_bytes(b"")
    short = tmp_path / "short.h5"
    short.write_bytes(SIGNATURE[:5])
    userblock = tmp_path / "userblock.h5"  # signature only at offset 512: refused, documented
    userblock.write_bytes(b"\x00" * 512 + SIGNATURE + b"\x00" * 100)
    folder = tmp_path / "folder"
    folder.mkdir()
    targets = [text, empty, short, userblock, folder]
    if hasattr(os, "mkfifo"):
        fifo = tmp_path / "fifo"
        os.mkfifo(fifo)
        targets.append(fifo)

    for target in targets:
        with pytest.raises(NotHdf5) as info:
            inspect_h5(target)
        assert str(info.value) == "not an HDF5 file"
        _assert_clean(repr(info.value), tmp_path)

    assert calls == []


def test_missing_file_and_symlink(tmp_path: Path, data_h5: Path, monkeypatch: pytest.MonkeyPatch):
    calls = _spies(monkeypatch)
    with pytest.raises(FileNotFoundError) as info:
        inspect_h5(tmp_path / "nope.h5")
    _assert_clean(str(info.value) + repr(info.value.args), tmp_path)

    link = tmp_path / "link.h5"
    try:
        link.symlink_to(data_h5)
    except (OSError, NotImplementedError):
        pytest.skip("cannot create symlinks here")
    with pytest.raises(NotHdf5):  # the adapter itself never follows a final symlink
        inspect_h5(link)
    assert calls == []


@pytest.mark.usefixtures("library_import_fails")
def test_library_unavailable(data_h5: Path, monkeypatch: pytest.MonkeyPatch):
    calls = _spies_without_library(monkeypatch)
    with pytest.raises(LibraryUnavailable) as info:
        inspect_h5(data_h5)

    assert str(info.value) == "library unavailable"
    assert calls == []


def _spies_without_library(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []
    real_file = h5py.File

    def file(*args: Any, **kwargs: Any) -> Any:
        calls.append("h5py.File")
        return real_file(*args, **kwargs)

    monkeypatch.setattr(h5py, "File", file)
    return calls


def test_library_text_never_reaches_the_process_streams(
    data_h5: Path, capfd: pytest.CaptureFixture[str], caplog: pytest.LogCaptureFixture
):
    inspect_h5(data_h5)
    bad = data_h5.with_name("bad.h5")
    bad.write_bytes(SIGNATURE + b"\x00" * 40)
    with caplog.at_level("WARNING", logger="integrate_ui.adapter"), pytest.raises(UnreadableHdf5):
        inspect_h5(bad)  # the library prints "ERROR analyzing file" plus a traceback

    captured = capfd.readouterr()
    assert captured.out == "" and captured.err == ""


def test_redirects_are_restored_after_an_exception(
    data_h5: Path, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
):
    library = importlib.import_module("integrate.integrate_io")

    def boom(*args: Any, **kwargs: Any) -> Any:
        print("noise on stdout")
        raise RuntimeError(f"boom at {data_h5}")

    monkeypatch.setattr(library, "hdf5_info", boom)
    before = (sys.stdout, sys.stderr)

    with pytest.raises(UnreadableHdf5) as info:
        inspect_h5(data_h5)

    assert (sys.stdout, sys.stderr) == before
    assert str(info.value) == "unreadable HDF5 file"
    assert capfd.readouterr() == ("", "")


def test_concurrent_calls_are_independent(data_h5: Path, prior_h5: Path, post_h5: Path):
    expected = {data_h5: "DATA", prior_h5: "PRIOR", post_h5: "POST"}
    errors: list[BaseException] = []
    results: list[tuple[Path, str]] = []

    def work(path: Path) -> None:
        try:
            for _ in range(5):
                results.append((path, inspect_h5(path).file_type))
        except BaseException as exc:  # noqa: BLE001 - collected for the main thread
            errors.append(exc)

    threads = [threading.Thread(target=work, args=(p,)) for p in expected for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert errors == []
    assert len(results) == 30
    assert all(expected[path] == kind for path, kind in results)


def test_one_lock_serialises_library_use(data_h5: Path, monkeypatch: pytest.MonkeyPatch):
    library = importlib.import_module("integrate.integrate_io")
    real = library.hdf5_info
    state = {"inside": 0, "max": 0}
    guard = threading.Lock()

    def slow(*args: Any, **kwargs: Any) -> Any:
        with guard:
            state["inside"] += 1
            state["max"] = max(state["max"], state["inside"])
        try:
            threading.Event().wait(0.05)
            return real(*args, **kwargs)
        finally:
            with guard:
                state["inside"] -= 1

    monkeypatch.setattr(library, "hdf5_info", slow)
    threads = [threading.Thread(target=inspect_h5, args=(data_h5,)) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)

    assert state["max"] == 1


@pytest.mark.skipif(not Path("/proc/self/fd").is_dir(), reason="needs /proc/self/fd")
def test_no_descriptor_leak(data_h5: Path, prior_h5: Path, tmp_path: Path):
    bad = tmp_path / "bad.h5"
    bad.write_bytes(SIGNATURE + b"\x00" * 40)
    inspect_h5(data_h5)  # warm up lazy imports

    before = len(os.listdir("/proc/self/fd"))
    for _ in range(20):
        inspect_h5(prior_h5)
        inspect_h5(data_h5)
        with pytest.raises(UnreadableHdf5):
            inspect_h5(bad)
        with pytest.raises(NotHdf5):
            inspect_h5(tmp_path)
    after = len(os.listdir("/proc/self/fd"))

    assert after <= before


def test_models_import_without_the_library():
    import subprocess

    code = (
        "import integrate_ui.adapter.h5 as m, sys; "
        "assert 'integrate' not in sys.modules and 'h5py' not in sys.modules; "
        "m.H5Inspection.model_json_schema()"
    )
    result = subprocess.run(
        [sys.executable, "-I", "-c", code], check=False, capture_output=True, text=True
    )
    assert result.returncode == 0, result.stderr


def test_no_dataset_contents_are_read(data_h5: Path, monkeypatch: pytest.MonkeyPatch):
    def refuse(self: Any, *args: Any, **kwargs: Any) -> Any:
        pytest.fail("dataset contents were read")

    monkeypatch.setattr(h5py.Dataset, "__getitem__", refuse)
    monkeypatch.setattr(h5py.Dataset, "read_direct", refuse)
    monkeypatch.setattr(h5py.Dataset, "__array__", refuse)

    assert inspect_h5(data_h5).file_type == "DATA"


@pytest.mark.skipif(not EXAMPLE_PRIOR.is_file(), reason="sibling integrate_module checkout absent")
def test_real_example_prior(tmp_path: Path):
    result = inspect_h5(EXAMPLE_PRIOR)

    assert result.file_type == "PRIOR"
    assert result.prior_models
    dumped = result.model_dump_json()
    assert "/home" not in dumped and str(EXAMPLE_PRIOR.parent) not in dumped
    assert result.file_name == EXAMPLE_PRIOR.name
    _assert_model_clean(result, tmp_path)


def test_module_symbols():
    assert h5_module.MAX_DATASETS == 2000 and h5_module.MAX_ATTRS == 100


@pytest.mark.posix_only
def test_a_socket_is_refused_like_a_fifo(tmp_path: Path):
    # a socket-bound path (not a regular file) is refused like a FIFO
    path = tmp_path / "s.sock"
    sock = socket.socket(socket.AF_UNIX)
    try:
        try:
            sock.bind(str(path))
        except OSError:
            pytest.skip("cannot bind a unix socket here")
        with pytest.raises(NotHdf5):
            inspect_h5(path)
    finally:
        sock.close()
