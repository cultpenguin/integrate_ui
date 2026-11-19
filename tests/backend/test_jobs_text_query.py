# ruff: noqa: F811 - the fixtures `app` and `opened` of test_jobs_decision are imported, then requested by name
"""`kind: text_query` jobs: a question in words translated into a query by the library's `query_from_text` (an LLM).

The worker is the real one (`query_worker.main`) with `integrate.integrate_query.query_from_text` replaced by a
stand-in that records what it was given, so no LLM is called. Checked: the PRIOR of the POST is passed, the key of a
request reaches the library and nothing else (not the spec file, not the status, not the worker's environment, not
an error text), the answer is checked against the app's query schema, and `GET /api/decision/llm` names keys only.
"""

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from integrate_ui.adapter import llm
from test_jobs_decision import (  # noqa: F401 - fixtures and helpers of the decision jobs
    CONSTANT_422,
    JSON,
    app,
    finish,
    folder,
    opened,
    submit,
)

SECRET = "sk-test-0123456789-secret"

STAND_IN = """
import integrate.integrate_query as q

def stand_in(text, f_prior_h5, model=None, api_key=None, **kw):
    (d / 'captured.json').write_text(json.dumps({
        'text': text, 'prior': f_prior_h5, 'model': model, 'api_key': api_key,
        'env_has_key': 'INTEGRATE_UI_LLM_KEY' in os.environ, 'kw': sorted(kw),
    }))
    if text == 'boom':
        raise RuntimeError('provider refused the key ' + str(api_key))
    if text == 'not a query':
        return ({'constraints': [{'im': 2}]}, 'nothing', 'prompt')
    if text == 'percentile':
        return ({'metric': {'im': 2, 'classes': [2], 'thickness_mode': 'cumulative', 'depth_min': 0.0},
                 'percentiles': [5, 50, 95]}, 'P5/P50/P95 of class 2', 'prompt')
    return ({'constraints': [{'im': 2, 'classes': [2], 'thickness_mode': 'cumulative', 'thickness_comparison': '>',
             'thickness_threshold': 10, 'depth_min': 0.0, 'depth_max': 30.0, 'negate': False}]},
            'Probability that class 2 is thicker than 10 m in 0-30 m.\\n', 'prompt')

q.query_from_text = stand_in
from integrate_ui.adapter.query_worker import main
sys.exit(main(sys.argv[1:]))
"""


def body(text: str = "clay thicker than 10 m in the top 30 m", **kw: object) -> dict:
    return {
        "kind": "text_query",
        "path": "post.h5",
        "text": text,
        "model": "ollama/qwen3.6:latest",
        **kw,
    }


def captured(app: FastAPI, job_id: str) -> dict:
    return json.loads((app.state.jobs._jobs[job_id].private / "captured.json").read_text())


def test_a_question_in_words_becomes_a_checked_query_and_a_metric(
    opened: TestClient,
    app: FastAPI,
    fake,
):
    fake(STAND_IN)
    status = finish(opened, body(api_key=SECRET))
    assert status["state"] == "done", status
    assert status["progress"]["indeterminate"] is True
    assert status["question_text"] == "question in words: clay thicker than 10 m in the top 30 m"
    assert status["library_calls"] == [
        'ig.query_from_text(<text>, <PRIOR>, model="ollama/qwen3.6:latest", api_key=<key>)'
    ]
    result = status["text_query_result"]
    assert result["query_type"] == "probability"
    assert result["interpretation"] == "Probability that class 2 is thicker than 10 m in 0-30 m."

    def given(d: dict) -> dict:
        return {k: v for k, v in d.items() if v is not None}

    assert given(result["query"]["constraints"][0]) == {
        "im": 2,
        "classes": [2],
        "thickness_mode": "cumulative",
        "thickness_comparison": ">",
        "thickness_threshold": 10.0,
        "depth_min": 0.0,
        "depth_max": 30.0,
        "negate": False,
    }
    # the volume's metric: the first constraint without its comparison
    assert given(result["metric"]) == {
        "im": 2,
        "classes": [2],
        "thickness_mode": "cumulative",
        "depth_min": 0.0,
        "depth_max": 30.0,
    }
    got = captured(app, status["id"])
    assert got["text"] == "clay thicker than 10 m in the top 30 m"
    assert got["prior"].endswith("prior.h5") and got["model"] == "ollama/qwen3.6:latest"
    # the key reached the library, and nothing else
    assert got["api_key"] == SECRET and got["env_has_key"] is False
    job = app.state.jobs._jobs[status["id"]]
    assert job.llm_key is None
    for path in job.private.rglob("*"):
        if path.is_file() and path.name != "captured.json":
            assert SECRET.encode() not in path.read_bytes(), path.name
    assert SECRET not in json.dumps(status)
    assert SECRET not in opened.get(f"/api/jobs/{status['id']}").text


def test_without_a_key_the_environment_is_used(opened: TestClient, app: FastAPI, fake):
    fake(STAND_IN)
    status = finish(opened, body())
    assert status["state"] == "done"
    assert captured(app, status["id"])["api_key"] is None


def test_a_percentile_answer_has_a_metric_and_no_question(opened: TestClient, fake):
    fake(STAND_IN)
    result = finish(opened, body("percentile"))["text_query_result"]
    assert result["query_type"] == "percentile" and result["query"] is None
    assert result["metric"]["classes"] == [2]


def test_an_answer_that_is_no_query_fails_with_the_reason(opened: TestClient, fake):
    fake(STAND_IN)
    status = finish(opened, body("not a query"))
    assert status["state"] == "failed" and status["error_code"] == "library_error"
    assert status["error_detail"].startswith("AnswerNotUsable: the answer is not a valid query")


def test_a_provider_error_never_shows_the_key(opened: TestClient, fake):
    fake(STAND_IN)
    status = finish(opened, body("boom", api_key=SECRET))
    assert status["state"] == "failed" and status["error_code"] == "library_error"
    assert status["error_detail"] == "RuntimeError: provider refused the key <key>"


def test_text_query_requests_are_validated(opened: TestClient):
    bad = [
        body(""),
        body("x" * 2001),
        body(model="bad model"),
        body(model=""),
        body(api_key=5),
        body(api_key="k" * 501),
        {**body(), "extra": 1},
    ]
    for b in bad:
        response = opened.post("/api/jobs", content=json.dumps(b), headers=JSON)
        assert response.status_code == 422 and response.json() == CONSTANT_422, str(b)[:80]
    assert submit(opened, body() | {"path": "missing.h5"}).status_code == 404
    estimate = opened.post("/api/jobs/estimate", json=body(api_key=SECRET))
    assert estimate.status_code == 200 and SECRET not in estimate.text


def test_llm_info_names_keys_never_values(opened: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", SECRET)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(llm, "ollama_models", lambda: ("ollama/qwen3.6:latest",))
    response = opened.get("/api/decision/llm")
    assert response.status_code == 200 and SECRET not in response.text
    info = response.json()
    assert "ANTHROPIC_API_KEY" in info["env_keys"] and "OPENAI_API_KEY" not in info["env_keys"]
    assert info["default_model"] == "anthropic/claude-opus-5-5"
    assert "ollama/qwen3.6:latest" in info["models"]
    # no Anthropic key, a local Ollama model: that one first
    monkeypatch.delenv("ANTHROPIC_API_KEY")
    assert opened.get("/api/decision/llm").json()["default_model"] == "ollama/qwen3.6:latest"


def test_ollama_models_without_a_server(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("OLLAMA_HOST", raising=False)
    monkeypatch.delenv("OLLAMA_API_BASE", raising=False)
    assert llm.ollama_models() == ()
    monkeypatch.setenv("OLLAMA_HOST", "127.0.0.1:9")  # nothing listens there
    assert llm.ollama_models() == ()
