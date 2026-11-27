"""HTTP tests for `GET /api/project/figure` (the library's own figure, rendered in a worker process).

Two kinds of tests: unit tests with a fake worker command (timeout, failure, caps, concurrency, cache, headers,
no leaks) and real-library tests (skipped when the sibling `integrate_module` examples are missing). The whole module
records every response: none may contain the tmp directory, library chatter or a traceback.

Real POST test: a POST file is 94 MB and references the DATA file by a relative name, so it is rendered by
running the route read-only directly against the examples folder (copying 100+ MB per run is not worth it); the
test compares the folder listing (size, mtime_ns) and the hashes of the involved files before and after.
"""

import asyncio
import hashlib
import json
import os
import shutil
import struct
import sys
import textwrap
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import h5_fixtures as fx
import h5py
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import render
from integrate_ui.adapter.render_worker import CALLS

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

URL = "/api/project/figure"
CHATTER = "WORKER-CHATTER-77b1"
EXAMPLES = Path(__file__).resolve().parents[3] / "integrate_module/examples"
EXAMPLE_PRIOR = EXAMPLES / "DAUGAARD_CMP_PRIOR_N1000.h5"
EXAMPLE_DATA = EXAMPLES / "DAUGAARD_AVG.h5"
EXAMPLE_POST = (
    EXAMPLES
    / "POST_generic_PRIOR_N10000_TX07_20231016_2x4_RC20-33_Nh280_Nf12_Nu100000000000_aT1.h5"
)
EXAMPLE_POST_PRIOR = EXAMPLES / "generic_PRIOR_N10000_TX07_20231016_2x4_RC20-33_Nh280_Nf12.h5"
EXAMPLE_POST_DATA = EXAMPLES / "DAUGAARD_AVG_kasper_log_corr_us0.03_cs0.05_cr30_gaussian.h5"
needs_examples = pytest.mark.skipif(
    not (EXAMPLE_PRIOR.is_file() and EXAMPLE_DATA.is_file()), reason="library examples not found"
)
needs_post_example = pytest.mark.skipif(
    not (EXAMPLE_POST.is_file() and EXAMPLE_POST_DATA.is_file() and EXAMPLE_POST_PRIOR.is_file()),
    reason="library POST example not found",
)
SECURITY_HEADER_NAMES = (
    "content-security-policy",
    "x-content-type-options",
    "referrer-policy",
    "x-frame-options",
)
PNG = b"\x89PNG\r\n\x1a\n"

FAKE_WORKER = textwrap.dedent(
    """
    import json, os, subprocess, sys, time, uuid
    mode, record, kind, file, out, root = sys.argv[1:7]
    png = b"\\x89PNG\\r\\n\\x1a\\n" + b"fake" * 10
    if mode == "record":
        with open(record + ".json", "w") as handle:
            json.dump({"env": dict(os.environ), "cwd": os.getcwd(), "argv": sys.argv[1:], "out": out}, handle)
    with open(record + ".count", "a") as handle:
        handle.write("x")
    print("CHATTER_TEXT")
    if mode == "fail":
        sys.exit(3)
    if mode == "hang":
        child = subprocess.Popen(["sleep", "60"])
        with open(record + ".pids", "w") as handle:
            handle.write("%d %d" % (os.getpid(), child.pid))
        time.sleep(60)
    if mode == "big":
        png += b"0" * 1000
    if mode == "notpng":
        png = b"GIF89a"
    if mode == "slow":
        marker = record + ".running"
        os.makedirs(marker, exist_ok=True)
        open(os.path.join(marker, str(os.getpid())), "w").close()
        # one file per render: appends from concurrent processes are not atomic on Windows
        with open("%s.peak.%d.%s" % (record, os.getpid(), uuid.uuid4().hex), "w") as handle:
            handle.write("%d" % len(os.listdir(marker)))
        time.sleep(0.6)
        os.remove(os.path.join(marker, str(os.getpid())))
    with open(out, "wb") as handle:
        handle.write(png)
    """
).replace("CHATTER_TEXT", CHATTER)


@pytest.fixture(autouse=True)
def no_secret_in_any_response(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    seen: list[httpx.Response] = []
    real_request = TestClient.request

    def recording(self: TestClient, *args: object, **kwargs: object) -> httpx.Response:
        response = real_request(self, *args, **kwargs)  # type: ignore[arg-type]
        seen.append(response)
        return response

    monkeypatch.setattr(TestClient, "request", recording)
    yield
    needles = {
        str(tmp_path),
        tmp_path.name,
        tmp_path.parent.name,
        CHATTER,
        "Traceback",
        str(EXAMPLES),
    }
    for response in seen:
        text = response.content.decode("latin-1")
        headers = "\n".join(f"{k}: {v}" for k, v in response.headers.items())
        for needle in needles:
            assert needle not in text, f"response body leaks {needle!r}"
            assert needle not in headers, f"response headers leak {needle!r}"


def manifest(root: Path) -> None:
    (root / "integrate_project.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "name": "demo",
                "created": datetime.now(UTC).isoformat(timespec="seconds"),
                "app_version": "0",
                "files": {},
            }
        )
    )


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
    manifest(root)
    fx.make_data(root / "data.h5")
    fx.make_prior(root / "prior.h5")
    fx.make_post(root / "post.h5")
    fx.make_unknown(root / "unknown.h5")
    (root / "notes.txt").write_text("hello")
    (root / "sub").mkdir()
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


class Fake:
    """Replace the worker command by `FAKE_WORKER` in the given mode; counts the processes started."""

    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.record = tmp_path / "rec"
        self.script = tmp_path / "fake_worker.py"
        self.script.write_text(FAKE_WORKER)
        self.mode = "ok"
        monkeypatch.setattr(render, "worker_argv", self.argv)

    def argv(
        self, kind: str, file: Path, out: Path, root: Path, selector: str | None = None
    ) -> list[str]:
        return [
            sys.executable,
            str(self.script),
            self.mode,
            str(self.record),
            kind,
            str(file),
            str(out),
            str(root),
            *([selector] if selector else []),
        ]

    @property
    def starts(self) -> int:
        counter = Path(f"{self.record}.count")
        return len(counter.read_text()) if counter.exists() else 0


@pytest.fixture
def fake(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Fake:
    return Fake(tmp_path, monkeypatch)


def figure(client: TestClient, path: str) -> httpx.Response:
    return client.get(URL, params={"path": path})


def figure_with(client: TestClient, path: str, **selectors: object) -> httpx.Response:
    return client.get(URL, params={"path": path, **selectors})


def png_size(data: bytes) -> tuple[int, int]:
    width, height = struct.unpack(">II", data[16:24])
    return width, height


# -- unit tests with a fake worker ---------------------------------------------------------------------


def test_ok_headers_and_png(opened: TestClient, fake: Fake):
    response = figure(opened, "data.h5")
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    assert response.content.startswith(PNG)
    assert response.headers["x-library-call"] == CALLS["DATA"]
    assert "plot_data" in CALLS["DATA"] and "/" not in CALLS["DATA"] and "<file>" in CALLS["DATA"]
    for name in SECURITY_HEADER_NAMES:
        assert name in response.headers
    assert response.headers["cache-control"] == "no-store"
    assert fake.starts == 1


@pytest.mark.parametrize(
    ("file", "kind"), [("data.h5", "DATA"), ("prior.h5", "PRIOR"), ("post.h5", "POST")]
)
def test_the_library_call_follows_the_file_type(
    opened: TestClient, fake: Fake, file: str, kind: str
):
    response = figure(opened, file)
    assert response.headers["x-library-call"] == CALLS[kind]
    assert CALLS[kind].isascii()


def test_the_worker_gets_a_scrubbed_environment_and_a_private_cwd(
    opened: TestClient, fake: Fake, folder: Path
):
    fake.mode = "record"
    assert figure(opened, "data.h5").status_code == 200
    seen = json.loads(Path(f"{fake.record}.json").read_text())
    allowed = {"PATH", "HOME", "LANG", "MPLBACKEND", "MPLCONFIGDIR", "LC_CTYPE"}
    allowed |= (
        {"SYSTEMROOT"} if sys.platform == "win32" else set()
    )  # Windows needs it to start Python
    assert set(seen["env"]) <= allowed
    assert {"MPLBACKEND", "MPLCONFIGDIR"} <= set(seen["env"])
    assert seen["env"]["MPLBACKEND"] == "Agg"
    cwd = Path(seen["cwd"])
    assert folder not in (cwd, *cwd.parents)
    assert not cwd.exists(), "the private directory is removed afterwards"
    assert not Path(seen["out"]).exists()


def test_the_worker_output_is_never_returned(opened: TestClient, fake: Fake):
    fake.mode = "fail"
    response = figure(opened, "data.h5")
    assert response.status_code == 409
    assert response.json() == {"detail": "figure could not be rendered"}


def test_a_failure_is_not_cached(opened: TestClient, fake: Fake):
    fake.mode = "fail"
    assert figure(opened, "data.h5").status_code == 409
    fake.mode = "ok"
    assert figure(opened, "data.h5").status_code == 200
    assert fake.starts == 2


@pytest.mark.parametrize("mode", ["big", "notpng"])
def test_oversized_or_invalid_output_is_409(
    opened: TestClient, fake: Fake, monkeypatch: pytest.MonkeyPatch, mode: str
):
    monkeypatch.setattr(render, "MAX_PNG_BYTES", 500)
    fake.mode = mode
    response = figure(opened, "data.h5")
    assert response.status_code == 409
    assert response.json() == {"detail": "figure could not be rendered"}


def gone(pid: int) -> bool:
    """Is `pid` dead (or a zombie waiting to be reaped)? Polls for up to 5 s."""
    for _ in range(100):
        try:
            state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
        except OSError:
            return True
        if state == "Z":
            return True
        time.sleep(0.05)
    return False


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="reads /proc")
@pytest.mark.posix_only
def test_timeout_is_504_and_the_process_group_is_killed(
    opened: TestClient, fake: Fake, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(render, "TIMEOUT_SECONDS", 1.5)
    fake.mode = "hang"
    response = figure(opened, "data.h5")
    assert response.status_code == 504
    assert response.json() == {"detail": "figure timed out"}
    pids = [int(p) for p in Path(f"{fake.record}.pids").read_text().split()]
    assert len(pids) == 2
    for pid in pids:
        assert gone(pid), "the worker and its child must be killed"


def test_a_second_request_is_served_from_the_cache(opened: TestClient, fake: Fake, folder: Path):
    first = figure(opened, "data.h5")
    second = figure(opened, "data.h5")
    assert first.content == second.content and second.headers["x-library-call"] == CALLS["DATA"]
    assert fake.starts == 1
    # a changed file (size or mtime) is a new key
    path = folder / "data.h5"
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    assert figure(opened, "data.h5").status_code == 200
    assert fake.starts == 2


def test_the_cache_keeps_eight_entries(opened: TestClient, fake: Fake, folder: Path):
    for index in range(9):
        shutil.copy(folder / "data.h5", folder / f"d{index}.h5")
        assert figure(opened, f"d{index}.h5").status_code == 200
    assert fake.starts == 9
    assert figure(opened, "d8.h5").status_code == 200 and fake.starts == 9  # newest: cached
    assert figure(opened, "d0.h5").status_code == 200 and fake.starts == 10  # oldest: evicted


def test_at_most_two_renders_run_at_a_time(
    make_app: MakeApp, folder: Path, fake: Fake, tmp_path: Path
):
    fake.mode = "slow"
    for index in range(5):
        shutil.copy(folder / "data.h5", folder / f"c{index}.h5")

    async def run() -> list[int]:
        transport = httpx.ASGITransport(app=make_app())
        async with httpx.AsyncClient(transport=transport, base_url="http://localhost") as client:
            assert (
                await client.post("/api/project/open", json={"path": str(folder)})
            ).status_code == 200
            responses = await asyncio.gather(
                *(client.get(URL, params={"path": f"c{index}.h5"}) for index in range(5))
            )
        return [r.status_code for r in responses]

    assert asyncio.run(run()) == [200] * 5
    peaks = [int(p.read_text()) for p in fake.record.parent.glob(f"{fake.record.name}.peak.*")]
    assert len(peaks) == 5 and max(peaks) == 2


def test_a_file_without_a_figure_is_415_and_starts_nothing(opened: TestClient, fake: Fake):
    response = figure(opened, "unknown.h5")
    assert response.status_code == 415
    assert response.json() == {"detail": "no figure for this file type"}
    assert fake.starts == 0


@pytest.mark.parametrize(
    ("path", "status", "detail"),
    [
        ("notes.txt", 415, "not an HDF5 file"),
        ("missing.h5", 404, "not found"),
        ("../x.h5", 400, "invalid path"),
        ("sub", 400, "invalid path"),
        ("", 400, "invalid path"),
    ],
)
def test_path_errors_are_the_constant_ones(
    opened: TestClient, fake: Fake, path: str, status: int, detail: str
):
    response = figure(opened, path)
    assert response.status_code == status
    assert response.json() == {"detail": detail}
    assert fake.starts == 0


def test_a_missing_path_parameter_is_the_constant_422(opened: TestClient):
    response = opened.get(URL)
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid request"}


def test_no_project_is_404(make_app: MakeApp, make_client: MakeClient):
    response = figure(make_client(make_app()), "data.h5")
    assert response.status_code == 404 and response.json() == {"detail": "no project is open"}


@pytest.mark.usefixtures("library_import_fails")
def test_library_unavailable_is_503(opened: TestClient, fake: Fake):
    response = figure(opened, "data.h5")
    assert response.status_code == 503
    assert response.json() == {"detail": "library unavailable"}
    assert fake.starts == 0


def test_the_contract_documents_the_png_and_the_call_header(make_app: MakeApp):
    spec = make_app().openapi()["paths"][URL]["get"]["responses"]
    ok = spec["200"]
    assert "image/png" in ok["content"]
    assert "X-Library-Call" in ok["headers"]
    assert {"400", "403", "404", "409", "415", "503", "504"} <= set(spec)


# -- the real library ----------------------------------------------------------------------------------


def snapshot(root: Path, hash_files: list[Path] | None = None) -> dict[str, object]:
    """File list with size and mtime_ns of everything under `root`, plus the hashes of `hash_files`."""
    listing = {
        path.relative_to(root).as_posix(): (path.stat().st_size, path.stat().st_mtime_ns)
        for path in sorted(root.rglob("*"))
        if path.is_file() and ".venv" not in path.parts
    }
    hashes = {
        path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in (hash_files or [])
    }
    return {"listing": listing, "hashes": hashes}


def check_figure(response: httpx.Response, kind: str) -> None:
    assert response.status_code == 200, response.text
    assert response.content.startswith(PNG)
    width, height = png_size(response.content)
    assert 200 < width <= render_limit() + 50 and 200 < height <= render_limit() + 50
    assert len(response.content) < render.MAX_PNG_BYTES
    assert response.headers["x-library-call"] == CALLS[kind]


def render_limit() -> int:
    from integrate_ui.adapter.render_worker import MAX_PIXELS

    return MAX_PIXELS


@pytest.fixture
def real_project(
    tmp_path: Path, make_app: MakeApp, make_client: MakeClient
) -> tuple[TestClient, Path]:
    root = tmp_path / "real"
    root.mkdir()
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(root)}).status_code == 200
    return client, root


@needs_examples
@pytest.mark.parametrize(
    ("source", "kind", "needle"),
    [
        (EXAMPLE_PRIOR, "PRIOR", "plot_prior_stats"),
        (EXAMPLE_DATA, "DATA", "plot_data"),
    ],
)
@pytest.mark.slow
def test_real_prior_and_data_figures(
    real_project: tuple[TestClient, Path], source: Path, kind: str, needle: str
):
    client, root = real_project
    shutil.copy(source, root / "file.h5")
    before = snapshot(root, [root / "file.h5"])
    response = figure(client, "file.h5")
    check_figure(response, kind)
    assert needle in response.headers["x-library-call"]
    assert snapshot(root, [root / "file.h5"]) == before, (
        "the project folder must stay byte-identical"
    )
    assert figure(client, "file.h5").content == response.content  # cache


@needs_post_example
@pytest.mark.slow
def test_real_post_figure_read_only_in_the_examples_folder(
    make_app: MakeApp, make_client: MakeClient
):
    involved = [EXAMPLE_POST, EXAMPLE_POST_DATA, EXAMPLE_POST_PRIOR]
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(EXAMPLES)}).status_code == 200
    before = snapshot(EXAMPLES, involved)
    response = figure(client, EXAMPLE_POST.name)
    check_figure(response, "POST")
    assert "plot_T_EV" in response.headers["x-library-call"]
    assert snapshot(EXAMPLES, involved) == before, "the examples folder must stay byte-identical"


def make_post_with_reference(path: Path, reference: str) -> None:
    fx.make_post(path)
    with h5py.File(path, "a") as handle:
        handle.attrs["f5_data"] = reference
        handle.attrs["f5_prior"] = reference


@pytest.mark.slow
def test_a_post_referencing_a_missing_or_outside_file_is_409(
    opened: TestClient, folder: Path, tmp_path: Path
):
    outside = tmp_path / "outside.h5"
    fx.make_data(outside)
    make_post_with_reference(folder / "gone.h5", "no_such_data.h5")
    make_post_with_reference(folder / "up.h5", "../outside.h5")
    make_post_with_reference(folder / "abs.h5", str(outside))
    for name in (
        "gone.h5",
        "up.h5",
        "abs.h5",
        "post.h5",
    ):  # post.h5 has no reference attribute at all
        response = figure(opened, name)
        assert response.status_code == 409, name
        assert response.json() == {"detail": "figure could not be rendered"}


def test_the_library_is_given_a_bare_name_not_the_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Some library titles print the path they are given (`plot_prior_stats`): the PNG must not show folders."""
    from integrate import integrate_plot
    from integrate_ui.adapter import render_worker

    source = fx.make_prior(tmp_path / "secret_folder_name.h5")
    work = tmp_path / "work"
    work.mkdir()
    given: list[str] = []

    def fake_plot(path: str, **kwargs: object) -> None:
        import matplotlib.pyplot as plt

        given.append(path)
        assert kwargs == {"hardcopy": False}
        assert Path(path).is_file()
        plt.figure(figsize=(30, 20))

    monkeypatch.chdir(work)
    monkeypatch.setattr(integrate_plot, "plot_prior_stats", fake_plot)
    out = tmp_path / "out.png"
    assert render_worker.main(["PRIOR", str(source), str(out), str(tmp_path)]) == 0
    assert given == ["secret_folder_name.h5"]
    width, height = png_size(out.read_bytes())
    assert max(width, height) <= render_worker.MAX_PIXELS + 50  # tight bbox padding


# -- selectors: model (PRIOR) and data_key (DATA) ------------------------------------------------------


def test_a_selector_reaches_the_worker_as_one_argv_value_and_the_header(
    opened: TestClient, fake: Fake
):
    fake.mode = "record"
    response = figure_with(opened, "prior.h5", model=2)
    assert response.status_code == 200
    recorded = json.loads(Path(f"{fake.record}.json").read_text())
    assert (
        recorded["argv"][-1] == "im=2" and len(recorded["argv"]) == 7
    )  # mode record kind file out root sel
    assert "im=2, hardcopy=False" in response.headers["x-library-call"]
    response = figure_with(opened, "data.h5", data_key="D2")
    assert (
        "plot_data(f_data_h5=<file>, Dkey=D2, hardcopy=False)" in response.headers["x-library-call"]
    )
    assert (
        figure(opened, "prior.h5").headers["x-library-call"] == CALLS["PRIOR"]
    )  # no selector, no argv value


def test_the_cache_tells_selectors_apart(opened: TestClient, fake: Fake):
    figure_with(opened, "prior.h5", model=1)
    figure_with(opened, "prior.h5", model=2)
    figure(opened, "prior.h5")
    assert fake.starts == 3
    figure_with(opened, "prior.h5", model=2)
    figure(opened, "prior.h5")
    assert fake.starts == 3


@pytest.mark.parametrize(
    ("file", "selectors"),
    [
        ("data.h5", {"model": 1}),
        ("post.h5", {"model": 1}),
        ("post.h5", {"data_key": "D1"}),
        ("prior.h5", {"data_key": "D1"}),
        ("prior.h5", {"model": 1, "data_key": "D1"}),
        ("prior.h5", {"sounding": 0}),
        ("post.h5", {"sounding": 0}),
        ("data.h5", {"model": 1, "sounding": 0}),
    ],
)
def test_a_selector_the_type_lacks_is_409_and_starts_nothing(
    opened: TestClient, fake: Fake, file: str, selectors: dict[str, object]
):
    response = figure_with(opened, file, **selectors)
    assert response.status_code == 409
    assert response.json() == {"detail": "figure could not be rendered"}
    assert fake.starts == 0


@pytest.mark.parametrize(
    "selectors",
    [
        {"model": 0},
        {"model": 100},
        {"model": -1},
        {"model": "a"},
        {"model": ""},
        {"model": "1;rm"},
        {"model": "9" * 400},
        {"data_key": "x"},
        {"data_key": "D"},
        {"data_key": "D1234"},
        {"data_key": "../D1"},
        {"data_key": "D1;rm"},
        {"data_key": "d1"},
        {"data_key": "D1\n"},
        {"data_key": "D" + "1" * 500},
        {"sounding": -1},
        {"sounding": "a"},
        {"sounding": ""},
        {"sounding": 1.5},
        {"sounding": 10_000_001},
        {"sounding": "9" * 400},
        {"sounding": "1;rm"},
        {"sounding": "0x10"},
    ],
)
def test_malformed_selectors_are_the_constant_422(
    opened: TestClient, fake: Fake, selectors: dict[str, object]
):
    response = figure_with(opened, "prior.h5", **selectors)
    assert response.status_code == 422
    assert response.json() == {"detail": "invalid request"}
    assert fake.starts == 0


@needs_examples
@pytest.mark.slow
def test_real_prior_models_differ_and_the_header_names_the_model(
    real_project: tuple[TestClient, Path],
):
    client, root = real_project
    shutil.copy(EXAMPLE_PRIOR, root / "prior.h5")
    before = snapshot(root, [root / "prior.h5"])
    images = {}
    for model in (1, 2, 3):
        response = figure_with(client, "prior.h5", model=model)
        assert response.status_code == 200, response.text
        assert response.headers["x-library-call"] == CALLS["PRIOR"].replace(
            "hardcopy=False", f"im={model}, hardcopy=False"
        )
        images[model] = response.content
    assert len({images[1], images[2], images[3]}) == 3
    scratch = os.environ.get("INTEGRATE_UI_KEEP_FIGURES")
    if scratch:
        for model, data in images.items():
            Path(scratch, f"model{model}.png").write_bytes(data)
    missing = figure_with(client, "prior.h5", model=4)
    assert missing.status_code == 409 and missing.json() == {
        "detail": "figure could not be rendered"
    }
    assert str(root) not in missing.text
    assert snapshot(root, [root / "prior.h5"]) == before


@needs_examples
@pytest.mark.slow
def test_real_data_key_selects_a_group_or_is_409_when_missing(
    real_project: tuple[TestClient, Path],
):
    client, root = real_project
    shutil.copy(EXAMPLE_DATA, root / "data.h5")  # the example has only /D1
    before = snapshot(root, [root / "data.h5"])
    default = figure(client, "data.h5")
    chosen = figure_with(client, "data.h5", data_key="D1")
    assert chosen.status_code == 200, chosen.text
    assert chosen.headers["x-library-call"] == CALLS["DATA"].replace(
        "hardcopy=False", "Dkey=D1, hardcopy=False"
    )
    assert chosen.content == default.content  # D1 is the only group, so the default draws the same
    missing = figure_with(client, "data.h5", data_key="D2")
    assert missing.status_code == 409 and missing.json() == {
        "detail": "figure could not be rendered"
    }
    assert str(root) not in missing.text
    assert snapshot(root, [root / "data.h5"]) == before


# -- selector: sounding (DATA) --------------------------------------------------------------------------


def test_a_sounding_reaches_the_worker_with_the_data_key_and_the_header(
    opened: TestClient, fake: Fake
):
    fake.mode = "record"
    response = figure_with(opened, "data.h5", sounding=500)
    assert response.status_code == 200
    assert json.loads(Path(f"{fake.record}.json").read_text())["argv"][-1] == "sounding=500"
    assert response.headers["x-library-call"] == CALLS["DATA"].replace(
        "hardcopy=False", "i_plot=range(max(0, 500-25), min(N, 500+26)), hardcopy=False"
    )
    both = figure_with(opened, "data.h5", sounding=0, data_key="D2")
    assert json.loads(Path(f"{fake.record}.json").read_text())["argv"][-1] == "Dkey=D2,sounding=0"
    assert (
        "Dkey=D2, i_plot=range(max(0, 0-25), min(N, 0+26)), hardcopy=False"
        in (both.headers["x-library-call"])
    )


def test_the_cache_tells_soundings_apart(opened: TestClient, fake: Fake):
    figure_with(opened, "data.h5", sounding=0)
    figure_with(opened, "data.h5", sounding=1)
    figure_with(opened, "data.h5", sounding=1, data_key="D1")
    figure(opened, "data.h5")
    assert fake.starts == 4
    figure_with(opened, "data.h5", sounding=1)
    figure_with(opened, "data.h5", sounding=0)
    assert fake.starts == 4


@needs_examples
@pytest.mark.slow
def test_real_sounding_selects_a_window_of_soundings(real_project: tuple[TestClient, Path]):
    client, root = real_project
    shutil.copy(
        EXAMPLE_DATA, root / "data.h5"
    )  # 11693 soundings (shape of /D1/d_obs is (11693, 40))
    before = snapshot(root, [root / "data.h5"])
    images = {}
    for sounding in (0, 500, 11692):
        response = figure_with(client, "data.h5", sounding=sounding)
        assert response.status_code == 200, response.text
        assert response.content.startswith(render.PNG_MAGIC)
        assert (
            f"i_plot=range(max(0, {sounding}-25), min(N, {sounding}+26)), hardcopy=False"
            in response.headers["x-library-call"]
        )
        images[sounding] = response.content
    assert len(set(images.values())) == 3
    assert images[500] != figure(client, "data.h5").content
    scratch = os.environ.get("INTEGRATE_UI_KEEP_FIGURES")
    if scratch:
        for sounding, data in images.items():
            Path(scratch, f"sounding{sounding}.png").write_bytes(data)
    with_key = figure_with(client, "data.h5", sounding=500, data_key="D1")
    assert with_key.status_code == 200 and with_key.content == images[500]
    for outside in (11693, 10_000_000):
        missing = figure_with(client, "data.h5", sounding=outside)
        assert missing.status_code == 409 and missing.json() == {
            "detail": "figure could not be rendered"
        }
        assert str(root) not in missing.text
    assert snapshot(root, [root / "data.h5"]) == before
