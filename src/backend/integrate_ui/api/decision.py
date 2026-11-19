"""`POST /api/decision/record`: the decision record (R80) assembled from finished jobs.

The record holds the question (constraints), the probability summary with a 20-bin histogram, the region, the
volumes, the provenance (app and library versions, FILE BASE NAMES, sizes, creation time in UTC) and the exact library
calls, plus a short Markdown report. Nothing is read from disk and no absolute path is ever in it. Constant errors:
`404` for an unknown or evicted job (or jobs off / no project), `409` for a job that is not finished or of the wrong
kind, `422` for jobs of different posteriors. This module never imports `integrate`.
"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from integrate_ui.adapter.llm import llm_info
from integrate_ui.api.jobs import Registry, _require_enabled
from integrate_ui.api.project import _INVALID_REQUEST, _PATH_ERRORS, _RESPONSES, _error, _mapped
from integrate_ui.jobs.models import DecisionRecord, RecordRequest
from integrate_ui.jobs.record import build_record

router = APIRouter(
    prefix="/decision",
    tags=["decision"],
    dependencies=[Depends(_require_enabled)],
    responses={**_RESPONSES, **_error(404, "No such job, or jobs are off (non-loopback bind).")},
)


@router.post(
    "/record",
    response_model=DecisionRecord,
    responses={
        **_PATH_ERRORS,
        **_INVALID_REQUEST,
        **_error(409, "A job is not finished, or not of the kind its role needs."),
    },
)
def decision_record(body: RecordRequest, registry: Registry) -> DecisionRecord:
    """The record of the finished query job `query_job` and, optionally, the finished region job `region_job`
    and volume job `volume_job` of the same posterior; `notes` (at most 2000 characters) are kept as written."""
    with _mapped():
        return build_record(registry, body)


class LlmInfo(BaseModel):
    """What the server offers for questions in words (`kind: text_query` jobs, the library's `query_from_text`)."""

    litellm: bool = Field(description="The LiteLLM package the library needs is installed.")
    env_keys: list[str] = Field(
        description="NAMES of the provider keys in the server's environment (never the values)."
    )
    ollama: bool = Field(description="`OLLAMA_HOST` or `OLLAMA_API_BASE` is set.")
    models: list[str] = Field(
        description="Suggested LiteLLM model strings: current Claude models and the local Ollama server's models."
    )
    default_model: str


@router.get("/llm", response_model=LlmInfo)
def decision_llm() -> LlmInfo:
    """Whether questions can be written in words, and with which models. Nothing is sent to any LLM here; the
    Ollama server (when set) is asked for its model list with a short timeout."""
    info = llm_info()
    return LlmInfo(
        litellm=info.litellm,
        env_keys=list(info.env_keys),
        ollama=info.ollama,
        models=list(info.models),
        default_model=info.default_model,
    )
