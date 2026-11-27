"""What the server can offer for questions in words (`query_from_text`, the library's LiteLLM call): whether LiteLLM
is installed, which provider keys the environment holds (NAMES only, never values) and the models of a local Ollama
server (`OLLAMA_HOST` / `OLLAMA_API_BASE`, asked with a short timeout). Nothing here calls an LLM.
"""

import importlib.util
import json
import os
import urllib.parse
import urllib.request
from dataclasses import dataclass

# The default: the current Claude model (Anthropic API key needed); the library's own default is older.
DEFAULT_MODEL = "anthropic/claude-opus-5-5"
SUGGESTED = (
    "anthropic/claude-opus-5-5",
    "anthropic/claude-sonnet-5-5",
    "anthropic/claude-haiku-5-5",
)
KEY_VARIABLES = ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "MISTRAL_API_KEY")


@dataclass(frozen=True)
class Preset:
    """One provider of the model setting (design ask.md §2.3): its preset LiteLLM model and its key's variable."""

    provider: str
    label: str
    model: str
    env_key: str


# In the order the Ask tab tries them (design ask.md §2.1); the browser hard-codes no model name
PRESETS = (
    Preset("anthropic", "Claude", DEFAULT_MODEL, "ANTHROPIC_API_KEY"),
    Preset("openai", "OpenAI", "openai/gpt-5", "OPENAI_API_KEY"),
    Preset("gemini", "Gemini", "gemini/gemini-2.5-pro", "GEMINI_API_KEY"),
    Preset("mistral", "Mistral", "mistral/mistral-large-latest", "MISTRAL_API_KEY"),
)
OLLAMA_TIMEOUT = 1.5
MAX_OLLAMA_MODELS = 50


@dataclass(frozen=True)
class LlmInfo:
    litellm: bool
    env_keys: tuple[str, ...]
    ollama: bool
    models: tuple[str, ...]
    default_model: str
    ollama_address: str | None = None
    presets: tuple[Preset, ...] = PRESETS


def _ollama_base() -> str | None:
    host = os.environ.get("OLLAMA_API_BASE") or os.environ.get("OLLAMA_HOST")
    if not host:
        return None
    host = host.strip().rstrip("/")
    return host if host.startswith(("http://", "https://")) else f"http://{host}"


def ollama_address() -> str | None:
    """The Ollama server's address for display: scheme, host, port and path, without user, password, query or
    fragment (None when none is set)."""
    base = _ollama_base()
    if base is None:
        return None
    parts = urllib.parse.urlsplit(base)
    try:
        port = parts.port
    except ValueError:
        port = None
    host = parts.hostname or ""
    if ":" in host:  # IPv6
        host = f"[{host}]"
    netloc = host + (f":{port}" if port is not None else "")
    return urllib.parse.urlunsplit((parts.scheme, netloc, parts.path, "", ""))[:200] or None


def ollama_models() -> tuple[str, ...]:
    """`ollama/<name>` of every model the Ollama server lists (empty when none is set or it does not answer)."""
    base = _ollama_base()
    if base is None:
        return ()
    try:
        with urllib.request.urlopen(f"{base}/api/tags", timeout=OLLAMA_TIMEOUT) as response:
            data = json.loads(response.read(1_000_000))
        names = [m["name"] for m in data.get("models", []) if isinstance(m.get("name"), str)]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return ()
    return tuple(f"ollama/{n}" for n in names[:MAX_OLLAMA_MODELS])


def llm_info() -> LlmInfo:
    keys = tuple(k for k in KEY_VARIABLES if os.environ.get(k))
    local = ollama_models()
    default = DEFAULT_MODEL
    if "ANTHROPIC_API_KEY" not in keys and local:
        # a model that runs on the Ollama server itself first (`:cloud` models send the text on to Ollama's cloud)
        on_server = [m for m in local if not m.endswith(":cloud")]
        default = (on_server or list(local))[0]
    return LlmInfo(
        litellm=importlib.util.find_spec("litellm") is not None,
        env_keys=keys,
        ollama=_ollama_base() is not None,
        models=(*SUGGESTED, *local),
        default_model=default,
        ollama_address=ollama_address(),
    )
