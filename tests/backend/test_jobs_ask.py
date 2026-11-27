# ruff: noqa: F811 - the fixtures `app`, `opened` and `folder` of test_jobs_decision are imported, then requested
"""The backend of the Ask tab (ADR-0018, design ask.md §11): `llm_test` and `percentile` jobs, `GET /api/llm`, the
field errors of a malformed `query` or `percentile` body, and what a `text_query` answer carries for the tab.

`llm_test`: the worker is the real one and the library's real `query_test_llm` runs, with `litellm.completion`
replaced by a stand-in that records what it was given (no provider is called). `percentile`: the real worker and the
real library on the 9 x 7 grid of `test_jobs_decision` (hand-computable percentiles). The recorder fixture of
`test_explore_api` (no path, library or traceback text in any response) is active.
"""

import importlib
import json
import os
from collections.abc import Callable
from pathlib import Path

import h5py
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import llm, query_job
from integrate_ui.adapter.query_job import COST, _loop_seconds, _range, metric_meaning
from integrate_ui.jobs.models import QueryMetric
from test_explore_api import no_secret_in_any_response  # noqa: F401 - autouse recorder fixture
from test_jobs_decision import (  # noqa: F401 - fixtures and helpers of the decision jobs
    CONSTANT_422,
    HIGH,
    JSON,
    METRIC,
    PCT,
    N,
    app,
    done,
    finish,
    folder,
    opened,
    query_job_of,
    submit,
)
from test_jobs_query import wait
from test_jobs_text_query import STAND_IN, body

SECRET = "sk-test-0123456789-secret"
MakeApp = Callable[..., FastAPI]
MakeClient = Callable[..., TestClient]

# the library's real `query_test_llm`, with LiteLLM's call replaced
LITELLM_STAND_IN = """
import types
import litellm

def completion(model=None, messages=None, api_key=None, max_tokens=None, **kw):
    (d / 'captured.json').write_text(json.dumps({
        'model': model, 'api_key': api_key, 'env_has_key': 'INTEGRATE_UI_LLM_KEY' in os.environ,
        'prompt': messages[0]['content'],
    }))
    if model == 'anthropic/refused':
        raise RuntimeError('AuthenticationError: invalid x-api-key ' + str(api_key))
    content = 'not json' if model == 'anthropic/chatty' else '{"status": "ok"}'
    return types.SimpleNamespace(choices=[types.SimpleNamespace(message=types.SimpleNamespace(content=content))])

litellm.completion = completion
from integrate_ui.adapter.query_worker import main
sys.exit(main(sys.argv[1:]))
"""
NO_LITELLM = """
sys.modules['litellm'] = None  # `import litellm` raises ImportError
from integrate_ui.adapter.query_worker import main
sys.exit(main(sys.argv[1:]))
"""


def llm_body(model: str = "anthropic/claude-opus-5-5", **kw: object) -> dict:
    return {"kind": "llm_test", "model": model, **kw}


def no_key_anywhere(app: FastAPI, client: TestClient, status: dict) -> None:
    """The key is in no status, no answer, no file of the job but the stand-in's record (not the log either)."""
    job = app.state.jobs._jobs[status["id"]]
    assert job.llm_key is None
    for path in job.private.rglob("*"):
        if path.is_file() and path.name != "captured.json":
            assert SECRET.encode() not in path.read_bytes(), path.name
    assert SECRET not in json.dumps(status)
    assert SECRET not in client.get(f"/api/jobs/{status['id']}").text


# -- llm_test ------------------------------------------------------------------------------------------------------


@pytest.mark.slow
def test_a_working_model_passes_the_test(opened: TestClient, app: FastAPI, fake):
    fake(LITELLM_STAND_IN)
    status = finish(opened, llm_body(api_key=SECRET))
    assert status["state"] == "done", status
    assert status["kind"] == "llm_test" and status["n_soundings"] == 0
    assert status["progress"]["indeterminate"] is True
    assert status["question_text"] == "LLM connection test: anthropic/claude-opus-5-5"
    assert status["library_calls"] == [
        'ig.query_test_llm(model="anthropic/claude-opus-5-5", api_key=<key>, verbose=0)'
    ]
    assert status["llm_test_result"] == {
        "ok": True,
        "model": "anthropic/claude-opus-5-5",
        "error": None,
    }
    got = json.loads((app.state.jobs._jobs[status["id"]].private / "captured.json").read_text())
    # the key reached LiteLLM through the library, and nothing else
    assert got["api_key"] == SECRET and got["env_has_key"] is False
    assert got["model"] == "anthropic/claude-opus-5-5" and '{"status": "ok"}' in got["prompt"]
    no_key_anywhere(app, opened, status)


@pytest.mark.slow
def test_a_refused_key_fails_the_test_and_never_shows_the_key(
    opened: TestClient, app: FastAPI, fake
):
    fake(LITELLM_STAND_IN)
    status = finish(opened, llm_body("anthropic/refused", api_key=SECRET))
    assert status["state"] == "done" and status["error_code"] is None
    assert status["llm_test_result"] == {
        "ok": False,
        "model": "anthropic/refused",
        "error": "AuthenticationError: invalid x-api-key <key>",
    }
    no_key_anywhere(app, opened, status)
    # an answer that is not JSON: the library's own message
    chatty = finish(opened, llm_body("anthropic/chatty"))["llm_test_result"]
    assert chatty["ok"] is False and chatty["error"].startswith("Expecting value")


@pytest.mark.slow
def test_without_litellm_the_test_says_so(opened: TestClient, fake):
    fake(NO_LITELLM)
    status = finish(opened, llm_body(api_key=SECRET))
    assert status["state"] == "done", status
    assert status["llm_test_result"] == {
        "ok": False,
        "model": "anthropic/claude-opus-5-5",
        "error": "LiteLLM is not installed on the server (pip install litellm)",
    }


def test_the_llm_test_needs_no_project_and_has_a_fixed_estimate(
    make_app: MakeApp, make_client: MakeClient, fake
):
    fake(LITELLM_STAND_IN)
    client = make_client(make_app())  # no project open
    estimate = client.post("/api/jobs/estimate", json=llm_body(api_key=SECRET))
    assert estimate.status_code == 200 and SECRET not in estimate.text
    e = estimate.json()
    assert (e["seconds_min"], e["seconds_max"]) == query_job.LLM_TEST_SECONDS
    assert e["n_soundings"] == e["prior_bytes"] == e["post_bytes"] == 0
    response = client.post("/api/jobs", json=llm_body())
    assert response.status_code == 200, response.text
    assert wait(client, response.json()["id"], 120)["llm_test_result"]["ok"] is True


def test_llm_test_requests_are_validated(opened: TestClient):
    for bad in (
        llm_body("bad model"),
        llm_body(""),
        llm_body(api_key=5),
        llm_body(api_key="k" * 501),
        {**llm_body(), "path": "post.h5"},
    ):
        response = opened.post("/api/jobs", content=json.dumps(bad), headers=JSON)
        assert response.status_code == 422 and response.json() == CONSTANT_422, bad


def test_a_cancelled_llm_test_is_cancelled(opened: TestClient, fake):
    fake("time.sleep(60)\n")
    job = submit(opened, llm_body(api_key=SECRET)).json()["id"]
    cancelled = opened.delete(f"/api/jobs/{job}", headers=JSON).json()
    assert cancelled["state"] == "cancelled" and SECRET not in json.dumps(cancelled)


# -- percentile ----------------------------------------------------------------------------------------------------


def pct_body(**kw: object) -> dict:
    return {"kind": "percentile", "path": "post.h5", "metric": METRIC, **kw}


def column(client: TestClient, job_id: str, percentile: float) -> tuple[dict, np.ndarray]:
    served = client.get(f"/api/jobs/{job_id}/map", params={"percentile": percentile})
    assert served.status_code == 200, served.text
    assert served.headers["cache-control"] == "no-store"
    meta = json.loads(served.headers["x-array-meta"])
    return meta, np.frombuffer(served.content, "<f4").reshape(meta["shape"])


@pytest.mark.slow
def test_percentiles_per_sounding_and_one_map_per_percentile(opened: TestClient):
    status = done(opened, pct_body())
    assert status["kind"] == "percentile" and status["percentiles"] == [5.0, 50.0, 95.0]
    assert status["metric"]["classes"] == [2]
    assert status["question_text"] == ("P5, P50, P95 of M2 class 2: cumulative thickness in 0-30 m")
    assert status["library_calls"] == [
        (
            'ig.query(<POST>, query_dict={"metric": {"im": 2, "classes": [2], "thickness_mode": "cumulative", '
            '"depth_min": 0.0, "depth_max": 30.0}, "percentiles": [5.0, 50.0, 95.0]})'
        )
    ]
    assert status["progress"]["done"] == N and not status["progress"]["indeterminate"]
    result = status["percentile_result"]
    # a HIGH sounding has thicknesses 0, 10, 20, 30 m in its realizations (PCT), a LOW one 0 m
    assert result == {
        "n": N,
        "percentiles": [5.0, 50.0, 95.0],
        "quantity": "thickness",
        "unit": "m",
        "label": "M2 class 2: cumulative thickness in 0-30 m",
        "stats": [
            {
                "percentile": p,
                "min": 0.0,
                "max": pytest.approx(PCT[j]),
                "mean": pytest.approx(len(HIGH) * PCT[j] / N),
                "median": 0.0,
            }
            for j, p in enumerate([5.0, 50.0, 95.0])
        ],
        "clim": [0.0, 30.0],
        "n_not_inverted": 0,
    }
    for j, p in enumerate([5, 50, 95]):
        meta, data = column(opened, status["id"], p)
        expected = np.where(np.isin(np.arange(N), HIGH), PCT[j], 0.0)
        np.testing.assert_allclose(data[2], expected, rtol=1e-6)
        assert meta["clim"] == [0.0, 30.0] and meta["cmap"] == "viridis" and meta["log"] is False
        assert meta["colour_source"].startswith("query_percentile_plot: cmap='viridis'")
        assert meta["label"] == f"P{p} of M2 class 2: cumulative thickness in 0-30 m [m]"
        assert meta["stride"] == 1 and meta["n_total"] == N
    viridis = importlib.import_module("matplotlib").colormaps["viridis"]
    red, green, blue = (round(255 * c) for c in viridis(0.0)[:3])
    assert meta["lut"][0] == f"#{red:02x}{green:02x}{blue:02x}"


@pytest.mark.slow
def test_the_map_of_a_percentile_job_needs_one_of_its_percentiles(opened: TestClient):
    job = done(opened, pct_body(percentiles=[10, 90]))["id"]
    assert opened.get(f"/api/jobs/{job}/map", params={"percentile": 50}).json() == {
        "detail": "not found"
    }
    assert opened.get(f"/api/jobs/{job}/map").json() == CONSTANT_422
    for bad in (-1, 101, "x"):
        assert opened.get(f"/api/jobs/{job}/map", params={"percentile": bad}).status_code == 422
    assert column(opened, job, 90.0)[0]["label"].startswith("P90 of ")
    # a query job has no percentiles
    query = query_job_of(opened)
    assert opened.get(f"/api/jobs/{query}/map", params={"percentile": 50}).json() == (CONSTANT_422)
    meta = json.loads(opened.get(f"/api/jobs/{query}/map").headers["x-array-meta"])
    assert meta["colour_source"] == "query_plot: cmap='hot_r', clim (0, 1)"


def test_the_percentile_estimate_is_the_volume_cost_without_the_scaffold(opened: TestClient):
    response = opened.post("/api/jobs/estimate", json=pct_body())
    assert response.status_code == 200, response.text
    e = response.json()
    nbytes = e["prior_bytes"] + e["post_bytes"]
    model = _loop_seconds(N, e["n_post"], e["n_layers"], nbytes, 1, 0) + N * COST["per_percentile"]
    assert (e["seconds_min"], e["seconds_max"]) == pytest.approx(_range(model))
    assert e["n_soundings"] == N and e["n_not_inverted"] == 0


def test_bad_percentiles_are_refused_with_their_field(opened: TestClient, app: FastAPI):
    for bad, loc in (
        ([], ["percentiles"]),
        ([101], ["percentiles", 0]),
        ([5, -1], ["percentiles", 1]),
        (list(range(1, 11)), ["percentiles"]),
        ([50, 5], ["percentiles"]),
        ([5, 5], ["percentiles"]),
        (["5"], ["percentiles", 0]),
    ):
        for route in ("/api/jobs", "/api/jobs/estimate"):
            response = opened.post(route, json=pct_body(percentiles=bad))
            answer = response.json()
            assert response.status_code == 422 and answer["detail"] == "invalid request", bad
            assert [e["loc"] for e in answer["errors"]] == [loc], (bad, answer)
    assert not app.state.jobs._jobs
    # nine percentiles are allowed
    nine = opened.post("/api/jobs/estimate", json=pct_body(percentiles=list(range(10, 100, 10))))
    assert nine.status_code == 200


def test_what_a_metric_measures(tmp_path: Path):
    prior = tmp_path / "prior.h5"
    with h5py.File(prior, "w") as f:
        f["M1"] = np.ones((3, 4))
        f["M1"].attrs["x"] = np.arange(4.0)
        f["M3"] = np.ones((3, 1))
        f["M3"].attrs["x"] = np.array([0.0])
        f["M3"].attrs["name"] = "Depth to water"
        f["M3"].attrs["unit"] = "m"
        f["M4"] = np.ones((3, 1))
        f["M4"].attrs["x"] = np.array([0.0])
    depth = QueryMetric(im=1, value_comparison="<", value_threshold=30.0)
    assert metric_meaning(prior, depth).quantity == "thickness"
    assert metric_meaning(prior, depth).unit == "m"
    value = metric_meaning(prior, QueryMetric(im=3, value_comparison=">", value_threshold=0.0))
    assert (value.quantity, value.unit, value.label) == ("value", "m", "M3 Depth to water")
    bare = metric_meaning(prior, QueryMetric(im=4, value_comparison=">", value_threshold=0.0))
    assert (bare.quantity, bare.unit, bare.label) == ("value", None, "M4")


# -- 422 with field paths ------------------------------------------------------------------------------------------


def test_a_malformed_query_names_its_fields_never_its_values(opened: TestClient):
    sentinel = "SENTINEL-/home/someone/secret.h5"
    query = {
        "constraints": [
            {"im": 0, "classes": [2], "thickness_threshold": -1.0},
            {"im": 2, "value_comparison": sentinel, "value_threshold": 1.0},
        ]
    }
    response = opened.post(
        "/api/jobs", json={"kind": "query", "path": "post.h5", "query": query, sentinel: 1}
    )
    assert response.status_code == 422 and sentinel not in response.text
    answer = response.json()
    assert answer["detail"] == "invalid request"
    errors = {tuple(e["loc"]): e for e in answer["errors"]}
    assert set(errors) == {
        ("query", "constraints", 0, "im"),
        ("query", "constraints", 0, "thickness_threshold"),
        ("query", "constraints", 1, "value_comparison"),
        ("<key>",),
    }
    assert errors[("query", "constraints", 0, "im")]["type"] == "greater_than_equal"
    assert errors[("<key>",)]["type"] == "extra_forbidden"
    assert all(set(e) == {"loc", "msg", "type"} for e in answer["errors"])
    metric = opened.post("/api/jobs", json=pct_body(metric={**METRIC, "im": 100})).json()
    assert [e["loc"] for e in metric["errors"]] == [["metric", "im"]]
    # other kinds keep the constant body
    other = opened.post("/api/jobs", json={"kind": "region", "parent": "x", "p_min": 2})
    assert other.json() == CONSTANT_422


@pytest.mark.slow
def test_a_query_file_saved_by_the_library_runs_as_is(opened: TestClient, tmp_path: Path):
    ig = importlib.import_module("integrate")
    probability = {
        "constraints": [
            {"im": 2, "classes": [2], "thickness_comparison": ">", "thickness_threshold": 5}
        ]
    }
    percentile = {"metric": {"im": 2, "classes": [2], "depth_max": 30}, "percentiles": [5, 50, 95]}
    ig.save_query(probability, str(tmp_path / "p.json"))
    ig.save_query(percentile, str(tmp_path / "m.json"))
    loaded = json.loads((tmp_path / "p.json").read_text())
    assert done(opened, {"kind": "query", "path": "post.h5", "query": loaded})["result"]["n"] == N
    loaded = json.loads((tmp_path / "m.json").read_text())
    assert done(opened, {"kind": "percentile", "path": "post.h5", **loaded})["percentile_result"]


# -- text_query: what the Ask tab needs ------------------------------------------------------------------------------

ANSWERS = """
import integrate.integrate_query as q

def stand_in(text, f_prior_h5, model=None, api_key=None, **kw):
    if text == 'unsupported':
        raise ValueError('Query cannot be expressed with the current schema: no porosity model ' + str(api_key))
    if text == 'not json':
        raise ValueError('LLM response could not be parsed as JSON after retry: Expecting value')
    if text == 'offline':
        raise ConnectionError('APIConnectionError: cannot reach the provider')
    if text == 'bad json':
        return ({'constraints': [{'im': 2, 'classes': [2], 'thickness_threshold': -5}]}, 'x', 'prompt')
    return ({'metric': {'im': 2, 'classes': [2], 'depth_max': 30}, 'percentiles': [10, 50, 90]},
            'P10/P50/P90 of class 2', 'the prompt for ' + str(api_key) + chr(10) + 'PRIOR: /home/someone/PRIOR.h5')

q.query_from_text = stand_in
from integrate_ui.adapter.query_worker import main
sys.exit(main(sys.argv[1:]))
"""


def test_an_answer_carries_its_query_json_and_on_request_the_prompt(opened: TestClient, fake):
    fake(STAND_IN)
    result = finish(opened, body())["text_query_result"]
    assert result["system_prompt"] is None and result["percentiles"] is None
    sent = json.loads(result["query_json"])
    given = {k: v for k, v in result["query"]["constraints"][0].items() if v is not None}
    assert sent == {"constraints": [given]}  # the checked query, every field explicit
    assert result["query_json"] == json.dumps(sent, indent=2)  # the `save_query` format
    assert sent["constraints"][0]["thickness_threshold"] == 10.0
    assert "value_threshold" not in sent["constraints"][0]  # as sent to `ig.query`: no nulls
    fake(ANSWERS)
    status = finish(opened, body("percentile", api_key=SECRET, include_system_prompt=True))
    result = status["text_query_result"]
    assert result["query_type"] == "percentile" and result["percentiles"] == [10.0, 50.0, 90.0]
    assert json.loads(result["query_json"]) == {
        "metric": {"im": 2, "classes": [2], "thickness_mode": "cumulative", "depth_max": 30.0},
        "percentiles": [10.0, 50.0, 90.0],
    }
    assert result["system_prompt"] == "the prompt for <key>\nPRIOR: <path>"
    assert SECRET not in json.dumps(status)


@pytest.mark.parametrize(
    ("text", "failure"),
    [
        (
            "unsupported",
            {"kind": "unsupported", "reason": "no porosity model <key>", "answer_json": None},
        ),
        (
            "not json",
            {
                "kind": "invalid_answer",
                "reason": "LLM response could not be parsed as JSON after retry: Expecting value",
                "answer_json": None,
            },
        ),
        (
            "offline",
            {
                "kind": "provider",
                "reason": "APIConnectionError: cannot reach the provider",
                "answer_json": None,
            },
        ),
    ],
)
def test_a_failed_translation_says_what_failed(opened: TestClient, fake, text: str, failure):
    fake(ANSWERS)
    status = finish(opened, body(text, api_key=SECRET))
    assert status["state"] == "failed" and status["error_code"] == "library_error"
    assert status["text_query_failure"] == failure
    assert SECRET not in json.dumps(status)


def test_an_answer_that_fails_the_check_comes_back_as_json(opened: TestClient, fake):
    fake(ANSWERS)
    failure = finish(opened, body("bad json"))["text_query_failure"]
    assert failure["kind"] == "invalid_answer"
    assert failure["reason"].startswith("the answer is not a valid query")
    assert json.loads(failure["answer_json"]) == {
        "constraints": [{"im": 2, "classes": [2], "thickness_threshold": -5}]
    }


# -- GET /api/llm --------------------------------------------------------------------------------------------------


def test_api_llm_and_its_alias(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("OLLAMA_HOST", "https://user:pw@ollama.example:11434/base?token=t#f")
    monkeypatch.setattr(llm, "ollama_models", lambda: ("ollama/qwen3.6:latest",))
    main = opened.get("/api/llm")
    assert main.status_code == 200
    assert main.json() == opened.get("/api/decision/llm").json()
    info = main.json()
    assert info["ollama_address"] == "https://ollama.example:11434/base"
    assert "pw" not in main.text and "token" not in main.text
    assert [(p["provider"], p["env_key"]) for p in info["presets"]] == [
        ("anthropic", "ANTHROPIC_API_KEY"),
        ("openai", "OPENAI_API_KEY"),
        ("gemini", "GEMINI_API_KEY"),
        ("mistral", "MISTRAL_API_KEY"),
    ]
    assert info["presets"][0]["model"] == llm.DEFAULT_MODEL
    monkeypatch.delenv("OLLAMA_HOST")
    monkeypatch.delenv("OLLAMA_API_BASE", raising=False)
    assert opened.get("/api/llm").json()["ollama_address"] is None


def test_api_llm_is_off_with_the_jobs(make_app: MakeApp, make_client: MakeClient):
    client = make_client(make_app(enable_jobs=False))
    for route in ("/api/llm", "/api/decision/llm"):
        assert client.get(route).status_code == 404
    assert client.post("/api/jobs", json=llm_body()).status_code == 404


def test_the_worker_environment_of_an_llm_test_has_the_provider_settings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "from-env")
    env = query_job.worker_environment(tmp_path, SECRET, llm=True)
    assert env["ANTHROPIC_API_KEY"] == "from-env" and env[query_job.LLM_KEY_VARIABLE] == SECRET
    assert "ANTHROPIC_API_KEY" not in query_job.worker_environment(tmp_path)
    assert os.environ["ANTHROPIC_API_KEY"] == "from-env"
