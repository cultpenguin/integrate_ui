"""Helpers for the generated contract (AGENT.md rule 4).

`optional_in_contract(*names)` is a pydantic `json_schema_extra` that makes the fields `names` optional, without a
default, in the generated TypeScript (`name?`): openapi-typescript makes every field with a default required, which
would break web code (and test fixtures) written before the field existed. The server always sends them. Remove a
name once the web code sets it everywhere. (The same as `adapter.data_arrays.optional_in_contract`.)
"""

from collections.abc import Callable
from typing import Any


def optional_in_contract(*names: str) -> Callable[[dict[str, Any]], None]:
    def extra(schema: dict[str, Any]) -> None:
        schema["required"] = [name for name in schema.get("required", []) if name not in names]
        if not schema["required"]:
            del schema["required"]
        for name in names:
            schema["properties"][name].pop("default", None)

    return extra
