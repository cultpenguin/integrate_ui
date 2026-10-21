"""Tests for `GET /api/project/python` (the runnable Python behind an inspect, scan or figure action).

The central test: for every file type and selector combination the figure call in the script is the call the render
worker makes (function name, first argument, keyword names and values, compared through `ast`). The file name is
user data: it must only ever be one string literal. Real-library tests run the script (skipped when the sibling
`integrate_module` examples are missing).
"""

import ast
import json
import subprocess
import sys
import types
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import h5_fixtures as fx
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import render_worker
from integrate_ui.adapter.pyexport import PROJECT_LINE, NotApplicable, build_export
from integrate_ui.adapter.render import NoFigure

MakeClient = Callable[..., TestClient]
MakeApp = Callable[..., FastAPI]

URL = "/api/project/python"
EXAMPLES = Path(__file__).resolve().parents[3] / "integrate_module/examples"
EXAMPLE_PRIOR = EXAMPLES / "DAUGAARD_CMP_PRIOR_N1000.h5"
EXAMPLE_DATA = EXAMPLES / "DAUGAARD_AVG.h5"
needs_examples = pytest.mark.skipif(
    not (EXAMPLE_PRIOR.is_file() and EXAMPLE_DATA.is_file()), reason="library examples not found"
)
SECURITY_HEADER_NAMES = (
    "content-security-policy",
    "x-content-type-options",
    "referrer-policy",
    "x-frame-options",
)
NASTY_NAMES = [
    "plain.h5",
    "sub dir/it's.h5",
    'say "hi".h5',
    "back\\slash\\.h5",
    'trip"""le.h5',
    "line\nbreak.h5",
    "tab\tand\rcr.h5",
    "unié中\U0001f600.h5",
    "nul\x00ctl\x1b\x7f.h5",
    "lone\ud800surrogate.h5",
    "'''.h5",
    "x'); import os; os.system('id') #.h5",
    '"; __import__("os").system("id"); "',
    "{N}{f}%s.h5",
]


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
    needles = {str(tmp_path), tmp_path.name, tmp_path.parent.name, "Traceback", str(EXAMPLES)}
    for response in seen:
        text = response.content.decode("latin-1")
        headers = "\n".join(f"{k}: {v}" for k, v in response.headers.items())
        for needle in needles:
            assert needle not in text, f"response body leaks {needle!r}"
            assert needle not in headers, f"response headers leak {needle!r}"


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    root = tmp_path / "proj"
    root.mkdir()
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
    fx.make_data(root / "data.h5")
    fx.make_prior(root / "prior.h5")
    fx.make_post(root / "post.h5")
    fx.make_unknown(root / "unknown.h5")
    (root / "notes.txt").write_text("hello")
    (root / "sub").mkdir()
    fx.make_prior(root / "sub" / "deep.h5")
    return root


@pytest.fixture
def opened(make_app: MakeApp, make_client: MakeClient, folder: Path) -> TestClient:
    client = make_client(make_app())
    assert client.post("/api/project/open", json={"path": str(folder)}).status_code == 200
    return client


def get(client: TestClient, action: str, path: str | None = None, **selectors: object):
    params: dict[str, object] = {"action": action, **selectors}
    if path is not None:
        params["path"] = path
    return client.get(URL, params=params)


# -- the script and the worker make the same call -----------------------------------------------------------

COMBINATIONS = [
    ("PRIOR", {}),
    ("PRIOR", {"model": 1}),
    ("PRIOR", {"model": 12}),
    ("DATA", {}),
    ("DATA", {"data_key": "D2"}),
    ("DATA", {"sounding": 0}),
    ("DATA", {"sounding": 500}),
    ("DATA", {"data_key": "D2", "sounding": 3}),
    ("POST", {}),
]
SELECTOR_NAMES = {"model": "im", "data_key": "Dkey", "sounding": "sounding"}


def figure_call(code: str) -> ast.Call:
    calls = [
        n
        for n in ast.walk(ast.parse(code))
        if isinstance(n, ast.Call)
        and isinstance(n.func, ast.Attribute)
        and isinstance(n.func.value, ast.Name)
        and n.func.value.id == "integrate_plot"
    ]
    assert len(calls) == 1
    return calls[0]


class FakePlot(types.ModuleType):
    """`integrate.integrate_plot` that records every call."""

    def __init__(self) -> None:
        super().__init__("integrate.integrate_plot")
        self.calls: list[tuple[str, tuple[object, ...], dict[str, object]]] = []

    def __getattr__(self, name: str):
        if name.startswith("__"):
            raise AttributeError(name)

        def record(*args: object, **kwargs: object) -> None:
            self.calls.append((name, args, kwargs))

        return record


@pytest.mark.parametrize(("kind", "selectors"), COMBINATIONS)
def test_the_script_calls_the_library_as_the_worker_does(
    kind: str,
    selectors: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    count = 700
    data = tmp_path / "w.h5"
    import h5py
    import numpy as np

    with h5py.File(data, "w") as handle:
        for key in ("D1", "D2"):
            handle[f"{key}/d_obs"] = np.ones((count, 2))
    monkeypatch.chdir(tmp_path)
    # the worker's call
    fake = FakePlot()
    package = types.ModuleType("integrate")
    package.integrate_plot = fake  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "integrate", package)
    monkeypatch.setitem(sys.modules, "integrate.integrate_plot", fake)
    pairs = {SELECTOR_NAMES[k]: str(v) for k, v in selectors.items()}
    render_worker._draw(kind, "w.h5", pairs)
    (name, args, worker_kwargs) = fake.calls[0]
    # the script's call
    selector = ",".join(f"{k}={v}" for k, v in pairs.items()) or None
    export = build_export(
        "figure",
        "w.h5",
        kind,  # type: ignore[arg-type]
        selectors.get("model"),  # type: ignore[arg-type]
        selectors.get("data_key"),  # type: ignore[arg-type]
        selectors.get("sounding"),  # type: ignore[arg-type]
    )
    call = figure_call(export.code)
    assert call.func.attr == name  # type: ignore[attr-defined]
    assert [ast.unparse(a) for a in call.args] == ["f"] and args == ("w.h5",)
    script_kwargs = {}
    for keyword in call.keywords:
        assert keyword.arg is not None
        expression = ast.Expression(keyword.value)
        ast.fix_missing_locations(expression)
        value = eval(compile(expression, "<snippet>", "eval"), {"N": count})
        script_kwargs[keyword.arg] = list(value) if isinstance(value, range) else value
    assert script_kwargs == worker_kwargs
    assert [k.arg for k in call.keywords] == list(worker_kwargs)  # the order too
    # the header text comes from the same spec
    assert export.library_call == render_worker.call_text(kind, selector)
    assert "plt.show()" in export.code and "hardcopy=False" in export.code


# -- one string literal, nothing else ----------------------------------------------------------------------


def literal_site(code: str, name: str) -> list[ast.Constant]:
    return [n for n in ast.walk(ast.parse(code)) if isinstance(n, ast.Constant) and n.value == name]


@pytest.mark.parametrize("name", NASTY_NAMES)
@pytest.mark.parametrize(
    ("action", "file_type", "kind_selectors"),
    [
        ("inspect", "PRIOR", {}),
        ("inspect", "DATA", {}),
        ("figure", "PRIOR", {}),
        ("figure", "POST", {}),
        ("figure", "DATA", {"sounding": 5}),
    ],
)
def test_a_file_name_is_only_a_string_literal(
    name: str, action: str, file_type: str, kind_selectors: dict[str, int]
):
    def make(relative: str) -> str:
        return build_export(action, relative, file_type, **kind_selectors).code  # type: ignore[arg-type]

    code = make(name)
    tree = ast.parse(code)  # valid Python whatever the name is
    sites = literal_site(tree, name)
    assert len(sites) == 1
    joins = [
        n
        for n in ast.walk(tree)
        if isinstance(n, ast.Call) and sites[0] in n.args and ast.unparse(n.func) == "os.path.join"
    ]
    assert len(joins) == 1 and joins[0].args[1] is sites[0]
    # replacing the name by a placeholder gives the identical program: the name changes nothing else
    reference = make("PLACEHOLDER.h5")
    assert ast.dump(ast.parse(reference)) == ast.dump(tree).replace(
        repr(name), repr("PLACEHOLDER.h5")
    )
    assert code.count(PROJECT_LINE) == 1 and "/home/" not in code


def test_no_absolute_path_and_the_set_me_line(tmp_path: Path):
    for action, type_ in (("inspect", "PRIOR"), ("figure", "DATA"), ("scan", None)):
        relative = None if action == "scan" else "a/b.h5"
        code = build_export(action, relative, type_).code  # type: ignore[arg-type]
        assert code.splitlines().count(PROJECT_LINE) == 1
        assert str(tmp_path) not in code
        ast.parse(code)


# -- the route ---------------------------------------------------------------------------------------------


def test_inspect_figure_and_scan_over_http(opened: TestClient):
    inspect = get(opened, "inspect", "prior.h5")
    assert inspect.status_code == 200
    body = inspect.json()
    assert set(body) == {"code", "library_call"}
    assert "ig.hdf5_info(f, verbose=False, load_data=False)" in body["code"]
    assert "ig.get_prior_model_info(f, im)" in body["code"]
    assert "f = os.path.join(project_dir, 'prior.h5')" in body["code"]
    assert "get_prior_model_info" not in get(opened, "inspect", "data.h5").json()["code"]
    for name in SECURITY_HEADER_NAMES:
        assert name in inspect.headers

    figure = get(opened, "figure", "sub/deep.h5", model=2)
    assert figure.status_code == 200
    assert "integrate_plot.plot_prior_stats(f, im=2, hardcopy=False)" in figure.json()["code"]
    assert "'sub/deep.h5'" in figure.json()["code"]
    assert figure.json()["library_call"] == (
        "integrate_plot.plot_prior_stats(f_prior_h5=<file>, im=2, hardcopy=False); "
        "first figure, PNG at dpi<=100"
    )

    data = get(opened, "figure", "data.h5", sounding=500, data_key="D1").json()
    assert "i_plot=range(max(0, 500-25), min(N, 500+26))" in data["code"]
    assert "Dkey='D1'" in data["code"]

    post = get(opened, "figure", "post.h5").json()
    assert "plot_T_EV(f, hardcopy=False)" in post["code"] and "f5_data" in post["code"]

    scan = get(opened, "scan")
    assert scan.status_code == 200
    assert "os.walk(project_dir)" in scan.json()["code"]
    assert "hdf5_info" in scan.json()["library_call"]


def test_the_figure_call_text_is_the_figure_routes(opened: TestClient):
    assert get(opened, "figure", "data.h5", data_key="D2").json()[
        "library_call"
    ] == render_worker.call_text("DATA", "Dkey=D2")


@pytest.mark.parametrize(
    ("params", "status"),
    [
        ({"action": "figure"}, 422),  # path missing
        ({"action": "inspect"}, 422),
        ({"action": "nope", "path": "prior.h5"}, 422),
        ({"path": "prior.h5"}, 422),  # action missing
        ({"action": "figure", "path": "prior.h5", "model": 0}, 422),
        ({"action": "figure", "path": "prior.h5", "model": "x"}, 422),
        ({"action": "figure", "path": "data.h5", "data_key": "X1"}, 422),
        ({"action": "figure", "path": "data.h5", "sounding": -1}, 422),
        ({"action": "figure", "path": "prior.h5", "data_key": "D1"}, 409),  # does not apply
        ({"action": "figure", "path": "data.h5", "model": 1}, 409),
        ({"action": "figure", "path": "post.h5", "sounding": 1}, 409),
        ({"action": "inspect", "path": "prior.h5", "model": 1}, 409),
        ({"action": "scan", "path": "prior.h5"}, 409),
        ({"action": "scan", "model": 1}, 409),
        ({"action": "figure", "path": "unknown.h5"}, 415),
        ({"action": "figure", "path": "notes.txt"}, 415),
        ({"action": "inspect", "path": "notes.txt"}, 415),
        ({"action": "inspect", "path": "missing.h5"}, 404),
        ({"action": "figure", "path": "../outside.h5"}, 400),
        ({"action": "inspect", "path": ""}, 400),
        ({"action": "inspect", "path": "sub"}, 400),
    ],
)
def test_errors_are_constant(opened: TestClient, params: dict[str, object], status: int):
    response = opened.get(URL, params=params)
    assert response.status_code == status, response.text
    assert set(response.json()) == {"detail"}


def test_symlinks_are_refused_and_no_project_is_404(
    opened: TestClient, folder: Path, make_app: MakeApp, make_client: MakeClient
):
    (folder / "link.h5").symlink_to(folder / "prior.h5")
    assert get(opened, "inspect", "link.h5").status_code == 400
    closed = make_client(make_app())
    assert get(closed, "inspect", "prior.h5").status_code == 404
    assert get(closed, "scan").status_code == 200  # a scan script needs no project


def test_unknown_selector_type_raises_in_the_adapter():
    with pytest.raises(NotApplicable):
        build_export("scan", "x.h5", "DATA")
    with pytest.raises(NoFigure):
        build_export("figure", "x.h5", "UNKNOWN")


# -- running the script with the real library --------------------------------------------------------------

RUNNER = """
import sys
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
plt.show = lambda *a, **k: None
code = open(sys.argv[1]).read()
exec(compile(code, "snippet.py", "exec"), {"__name__": "__main__"})
print("FIGURES", len(plt.get_fignums()))
"""


def run_snippet(code: str, project_dir: Path, tmp_path: Path) -> subprocess.CompletedProcess[str]:
    assert PROJECT_LINE in code
    code = code.replace(PROJECT_LINE, f"project_dir = {str(project_dir)!r}")
    work = tmp_path / "run"
    work.mkdir()
    (work / "snippet.py").write_text(code)
    (work / "runner.py").write_text(RUNNER)
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(work),
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": str(work / "mpl"),
    }
    return subprocess.run(  # noqa: PLW1510
        [sys.executable, str(work / "runner.py"), str(work / "snippet.py")],
        cwd=work,
        env=env,
        capture_output=True,
        text=True,
        timeout=240,
    )


@needs_examples
def test_the_prior_figure_script_runs(tmp_path: Path):
    export = build_export("figure", EXAMPLE_PRIOR.name, "PRIOR", model=2)
    done = run_snippet(export.code, EXAMPLES, tmp_path)
    assert done.returncode == 0, done.stderr[-2000:]
    assert "FIGURES" in done.stdout and "FIGURES 0" not in done.stdout


@needs_examples
def test_the_data_figure_script_runs_with_a_sounding(tmp_path: Path):
    export = build_export("figure", EXAMPLE_DATA.name, "DATA", sounding=500)
    done = run_snippet(export.code, EXAMPLES, tmp_path)
    assert done.returncode == 0, done.stderr[-2000:]
    assert "FIGURES 0" not in done.stdout


EXAMPLE_POST = (
    EXAMPLES
    / "POST_generic_PRIOR_N10000_TX07_20231016_2x4_RC20-33_Nh280_Nf12_Nu100000000000_aT1.h5"
)


@pytest.mark.skipif(
    not (EXAMPLE_POST.is_file() and EXAMPLE_DATA.is_file()), reason="library POST example not found"
)
def test_the_post_figure_script_runs(tmp_path: Path):
    export = build_export("figure", EXAMPLE_POST.name, "POST")
    done = run_snippet(export.code, EXAMPLES, tmp_path)
    assert done.returncode == 0, done.stderr[-2000:]


@needs_examples
def test_the_inspect_script_runs_and_prints_the_type(tmp_path: Path):
    export = build_export("inspect", EXAMPLE_PRIOR.name, "PRIOR")
    done = run_snippet(export.code, EXAMPLES, tmp_path)
    assert done.returncode == 0, done.stderr[-2000:]
    assert "file type: PRIOR" in done.stdout and "M1:" in done.stdout


@needs_examples
def test_the_scan_script_runs(tmp_path: Path):
    project = tmp_path / "proj"
    project.mkdir()
    (project / "a.h5").write_bytes(EXAMPLE_PRIOR.read_bytes())
    (project / "bad.h5").write_text("not hdf5")
    done = run_snippet(build_export("scan", None, None).code, project, tmp_path)
    assert done.returncode == 0, done.stderr[-2000:]
    assert "PRIOR a.h5" in done.stdout and "UNKNOWN bad.h5" in done.stdout
