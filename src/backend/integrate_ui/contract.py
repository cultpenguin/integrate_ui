"""Helpers for the generated contract (AGENT.md rule 4).

`optional_in_contract(*names)` is a pydantic `json_schema_extra` that makes the fields `names` optional, without a
default, in the generated TypeScript (`name?`): openapi-typescript makes every field with a default required, which
would break web code (and test fixtures) written before the field existed. The server always sends them. Remove a
name once the web code sets it everywhere. (The same as `adapter.data_arrays.optional_in_contract`.)

`absent_when_none(*names, optional=...)` is the same for fields typed `X | None = None` that the server leaves out
of the JSON when they are None (never sends `null`): optional, and typed `X` (the `null` branch is dropped), plus
`optional_in_contract(*optional)`.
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


def absent_when_none(
    *names: str, optional: tuple[str, ...] = ()
) -> Callable[[dict[str, Any]], None]:
    plain = optional_in_contract(*names, *optional)

    def extra(schema: dict[str, Any]) -> None:
        plain(schema)
        for name in names:
            field = schema["properties"][name]
            branches = [b for b in field.get("anyOf", []) if b != {"type": "null"}]
            if len(branches) == 1:
                del field["anyOf"]
                field.update(branches[0])

    return extra
