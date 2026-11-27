"""`POST /api/decision/record`: the decision record (R80) assembled from finished jobs.

The record holds the question (constraints), the probability summary with a 20-bin histogram, the region, the
volumes, the provenance (app and library versions, FILE BASE NAMES, sizes, creation time in UTC) and the exact library
calls, plus a short Markdown report. Nothing is read from disk and no absolute path is ever in it. Constant errors:
`404` for an unknown or evicted job (or jobs off / no project), `409` for a job that is not finished or of the wrong
kind, `422` for jobs of different posteriors. This module never imports `integrate`.
"""

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from integrate_ui.adapter.llm import llm_info
from integrate_ui.api.jobs import Registry, _require_enabled
from integrate_ui.api.project import _INVALID_REQUEST, _PATH_ERRORS, _RESPONSES, _error, _mapped
from integrate_ui.contract import optional_in_contract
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


class LlmPreset(BaseModel):
    """A provider of the model setting and its preset model."""

    provider: Literal["anthropic", "openai", "gemini", "mistral"]
    label: str = Field(description="For display: `Claude`, `OpenAI`, `Gemini`, `Mistral`.")
    model: str = Field(description="The preset LiteLLM model string.")
    env_key: str = Field(
        description="The NAME of the environment variable of its key (in `env_keys` when the server has it)."
    )


class LlmInfo(BaseModel):
    """What the server offers for questions in words (`kind: text_query` jobs, the library's `query_from_text`)."""

    model_config = ConfigDict(json_schema_extra=optional_in_contract("ollama_address", "presets"))

    litellm: bool = Field(description="The LiteLLM package the library needs is installed.")
    env_keys: list[str] = Field(
        description="NAMES of the provider keys in the server's environment (never the values)."
    )
    ollama: bool = Field(description="`OLLAMA_HOST` or `OLLAMA_API_BASE` is set.")
    models: list[str] = Field(
        description="Suggested LiteLLM model strings: current Claude models and the local Ollama server's models."
    )
    default_model: str
    ollama_address: str | None = Field(
        description="The Ollama server's address for display, without user, password, query or fragment "
        "(null when `OLLAMA_HOST` / `OLLAMA_API_BASE` is not set)."
    )
    presets: list[LlmPreset] = Field(
        description="One preset model per provider, in the order the Ask tab tries them: Claude, OpenAI, "
        "Gemini, Mistral."
    )


def llm() -> LlmInfo:
    """Whether questions can be written in words, and with which models. Nothing is sent to any LLM here; the
    Ollama server (when set) is asked for its model list with a short timeout."""
    info = llm_info()
    return LlmInfo(
        litellm=info.litellm,
        env_keys=list(info.env_keys),
        ollama=info.ollama,
        models=list(info.models),
        default_model=info.default_model,
        ollama_address=info.ollama_address,
        presets=[
            LlmPreset(provider=p.provider, label=p.label, model=p.model, env_key=p.env_key)  # type: ignore[arg-type]
            for p in info.presets
        ],
    )


# `GET /api/llm` (ADR-0018: the Ask tab's app-wide model setting) and its alias `GET /api/decision/llm`: the same
# handler; both answer 404 when the job routes are off
llm_router = APIRouter(
    prefix="/llm",
    tags=["llm"],
    dependencies=[Depends(_require_enabled)],
    responses={**_RESPONSES, **_error(404, "Jobs are off (non-loopback bind).")},
)
llm_router.add_api_route("", llm, methods=["GET"], response_model=LlmInfo, name="llm")
router.add_api_route(
    "/llm",
    llm,
    methods=["GET"],
    response_model=LlmInfo,
    name="decision_llm",
    description="An alias of `GET /api/llm` (the same handler and answer).",
)
