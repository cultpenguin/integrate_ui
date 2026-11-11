"""The `ModuleSpec` contract (ADR-0006 with its "Amendment 2026-11-10"): pydantic -> JSON Schema with the `x-*`
vocabulary, and the parameter checks that the browser repeats.

- A module's parameters are a pydantic model whose fields carry the vocabulary through `param(...)`. `build_spec`
  turns it into the served `ModuleSpec`: `params_schema` is the model's JSON Schema with each property's `title` set
  to the library argument name, `x-source` added (`integrate.<fn>(<arg>)`, never on `x-app` fields), and every
  `anyOf` with `null` that pydantic emits for an optional field flattened into ONE type plus `x-nullable: true`
  (null = "not sent": the library default applies; for an `x-app` field the app's own default). The root carries
  `x-source`, `x-presets` and `x-preview`; cross-field rules live only in `ModuleSpec.rules` (no `x-rules`).
- `check_params(spec, values)` is THE server check (authoritative); the web evaluator has the same semantics and
  both pass the shared vectors `tests/backend/module_rule_vectors.json`:
  1. a key that is not a property is an error (`Unknown parameter.`) on that key;
  2. each property takes the sent value, else its `default`;
  3. a property whose `x-visible-if` `{field, in}` does not hold (the controlling field's value, after step 2, is not
     in `in`) is hidden: not checked and not sent;
     A property whose controlling field is itself hidden is hidden too (visibility chains, e.g. `T_base` behind
     `autoT` behind `per_type_T`);
  4. `null` on an `x-nullable` property is not sent; on any other property it is `Required.`;
  5. type and range: `integer` (a whole JSON number, not a boolean), `number` (finite, not a boolean), `boolean`,
     `string`, `enum` (exact member); `minimum` / `exclusiveMinimum` / `maximum` / `exclusiveMaximum`;
     `array` (ADR-0006 amendment 2026-11-11): a JSON list (`Enter a list.`), `minItems` (`Choose at least one.` for 1,
     else `Choose at least {n}.`), `maxItems` (`At most {n} values.`), `uniqueItems` (`Each value only once.`), and
     every item against `items` with the checks of step 5; an item's message is prefixed with `Value {k}: ` (1-based);
  6. rules (`le`: a <= b, `lt`: a < b) only when both fields are sent and valid; the message goes to field b, with
     `{a}` replaced by the value of field a. Per-type lists (`x-per-type: {source: "data_types", field: <f>}`): when
     the field `<f>` (the data types in use) and the list are both sent and valid, the lengths must agree, else the
     list gets `One value per data type in use ({n}).`
  Numbers in messages: whole values with thousands separators (`2,000,000`), others as Python's `format(x, ",")`.

No `integrate` import here (the specs are written from the parity inventory, not read from the library).
"""

import json
import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field

GROUPS = (
    # prior generators
    "Layers",
    "Depth grid",
    "Resistivity",
    "Regularization",
    "Size and output",
    # integrate_rejection
    "Inputs",
    "Data types",
    "Soundings",
    "Sampling",
    "Temperature",
    "Compute",
    "Output",
)
ModuleGroup = Literal["prior", "inversion"]
OutputRole = Literal["PRIOR", "POST"]
UNKNOWN = "Unknown parameter."
REQUIRED = "Required."


class ModuleRule(BaseModel):
    """A cross-field rule: `le` means fields[0] <= fields[1], `lt` fields[0] < fields[1]; the message is shown on
    fields[1], with `{a}` replaced by the value of fields[0]. Not evaluated while either field is hidden or null."""

    id: str
    kind: Literal["le", "lt"]
    fields: list[str] = Field(min_length=2, max_length=2)
    message: str


class ModuleSpec(BaseModel):
    """One library function as a form (ADR-0006: one spec per function)."""

    id: str = Field(description="The library function name, e.g. `prior_model_layered`.")
    title: str = Field(description="The heading of the form (the library function name).")
    source: str = Field(description="The library function: `integrate.<fn>`.")
    description: str = Field(description="The docstring's first sentence.")
    group: ModuleGroup = Field(description="The product module (`AGENT.md` section 2).")
    output_role: OutputRole = Field(description="The kind of file a run writes.")
    params_schema: dict[str, Any] = Field(
        description="JSON Schema of the parameters with the ADR-0006 `x-*` vocabulary (`x-source`, `x-unit`, "
        "`x-advanced`, `x-visible-if`, `x-nullable`, `x-group`, `x-via-kwargs`, `x-app`, `x-widget`, `x-file`, "
        "`x-per-type`, `x-argument`; root: `x-source`, `x-presets`, `x-preview`)."
    )
    rules: list[ModuleRule] = Field(description="Cross-field rules (the only place they live).")


class ModuleSummary(BaseModel):
    id: str
    title: str
    source: str
    description: str
    group: ModuleGroup


class ModuleList(BaseModel):
    modules: list[ModuleSummary]


class FieldError(BaseModel):
    """One refused parameter: the field it belongs to and the constant text of `docs/design/module-form.md` §3."""

    field: str
    message: str


@dataclass(frozen=True)
class Preset:
    id: str
    title: str
    source: str  # the library example: `examples/gallery/90_other/integrate_esbjerg.py:51`
    n: int | None  # the N of that example (shown, never applied)
    values: dict[str, Any]


@dataclass(frozen=True)
class Definition:
    """What a module is made of before it is served."""

    id: str
    function: str  # top-level `integrate` export
    description: str
    model: type[BaseModel]
    rules: tuple[ModuleRule, ...] = ()
    presets: tuple[Preset, ...] = ()
    preview: dict[str, Any] = field(default_factory=dict)
    group: ModuleGroup = "prior"
    output_role: OutputRole = "PRIOR"


def param(
    default: Any,
    help: str,
    group: str,
    *,
    unit: str | None = None,
    advanced: bool = False,
    visible_if: tuple[str, list[Any]] | None = None,
    via_kwargs: bool = False,
    app: bool = False,
    extra: dict[str, Any] | None = None,
    **constraints: Any,
) -> Any:
    """A pydantic `Field` with the ADR-0006 vocabulary (`ge`/`gt`/`le`/`lt` become the JSON Schema ranges)."""
    if group not in GROUPS:
        raise ValueError(f"unknown group {group!r}")
    vocabulary: dict[str, Any] = {"x-group": group}
    if unit:
        vocabulary["x-unit"] = unit
    if advanced:
        vocabulary["x-advanced"] = True
    if visible_if is not None:
        vocabulary["x-visible-if"] = {"field": visible_if[0], "in": list(visible_if[1])}
    if via_kwargs:
        vocabulary["x-via-kwargs"] = True
    if app:
        vocabulary["x-app"] = True
    vocabulary.update(extra or {})
    return Field(default, description=help, json_schema_extra=vocabulary, **constraints)


def _flatten(prop: dict[str, Any]) -> dict[str, Any]:
    """`anyOf: [{...}, {type: null}]` -> the one non-null branch merged into the property, plus `x-nullable`."""
    branches = prop.get("anyOf")
    if not branches:
        return prop
    kept = [b for b in branches if b.get("type") != "null"]
    if len(kept) != 1 or len(kept) == len(branches):
        raise ValueError("only `<type> | None` unions are supported")
    flat = dict(kept[0])  # the property's own keys (description, x-*, an `items` override) win
    flat.update({k: v for k, v in prop.items() if k != "anyOf"})
    flat["x-nullable"] = True
    return flat


def build_spec(definition: Definition) -> ModuleSpec:
    """The served spec of `definition` (deterministic: the same input gives the same JSON)."""
    schema = definition.model.model_json_schema(mode="validation")
    if "$defs" in schema:
        raise ValueError("nested models are not part of the vocabulary")
    properties: dict[str, Any] = {}
    for name, raw in schema["properties"].items():
        prop = _flatten(dict(raw))
        prop["title"] = name
        if not prop.get(
            "x-app"
        ):  # `x-argument`: the library argument a differently named field fills
            argument = prop.get("x-argument", name)
            prop["x-source"] = f"integrate.{definition.function}({argument})"
        properties[name] = prop
    names = set(properties)
    for rule in definition.rules:
        if not set(rule.fields) <= names:
            raise ValueError(f"rule {rule.id} names an unknown field")
    for preset in definition.presets:
        if not set(preset.values) <= names:
            raise ValueError(f"preset {preset.id} names an unknown field")
    for name, prop in properties.items():
        condition = prop.get("x-visible-if")
        if condition and condition["field"] not in names:
            raise ValueError(f"{name}: x-visible-if names an unknown field")
        per_type = prop.get("x-per-type")
        if per_type and (prop.get("type") != "array" or per_type.get("field") not in names):
            raise ValueError(f"{name}: x-per-type needs an array and a known field")
    params_schema: dict[str, Any] = {
        "type": "object",
        "title": definition.function,
        "description": definition.description,
        "additionalProperties": False,
        "properties": properties,
        "x-source": f"integrate.{definition.function}",
        "x-presets": [
            {"id": p.id, "title": p.title, "from": p.source, "n": p.n, "values": p.values}
            for p in definition.presets
        ],
        "x-preview": definition.preview,
    }
    required = schema.get("required")
    if required:
        params_schema["required"] = list(required)
    spec = ModuleSpec(
        id=definition.id,
        title=definition.function,
        source=f"integrate.{definition.function}",
        description=definition.description,
        group=definition.group,
        output_role=definition.output_role,
        params_schema=params_schema,
        rules=list(definition.rules),
    )
    for preset in definition.presets:  # a preset must pass the spec's own checks
        check = check_params(spec, preset.values)
        if [
            e for e in check.errors if e.message != REQUIRED
        ]:  # a preset never sets the input files
            raise ValueError(f"preset {preset.id} is not valid: {check.errors}")
    return spec


# -- the checks ---------------------------------------------------------------------------------------


def format_number(value: float) -> str:
    """Numbers in messages: whole values grouped (`2,000,000`), others `format(x, ",")` (`0.001`)."""
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, int) or (isinstance(value, float) and value.is_integer()):
        return f"{int(value):,}"
    return format(value, ",")


def _is_number(value: Any) -> bool:
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _scalar_type_error(prop: Mapping[str, Any], value: Any) -> str | None:
    if "enum" in prop:
        ok = any(type(value) is type(m) and value == m for m in prop["enum"])
        return None if ok else "Choose one of the listed values."
    kind = prop.get("type")
    if kind == "integer":
        if not _is_number(value):
            return "Enter a whole number."
        if isinstance(value, float) and not value.is_integer():
            return "Enter a whole number."
    elif kind == "number":
        if not _is_number(value):
            return "Enter a number."
    elif kind == "boolean":
        if not isinstance(value, bool):
            return "Enter true or false."
    elif kind == "string":
        if not isinstance(value, str):
            return "Enter a text."
    else:  # a property the vocabulary does not have: refuse rather than guess
        return "Enter a valid value."
    return None


def _range_error(prop: Mapping[str, Any], value: Any) -> str | None:
    if not _is_number(value):
        return None
    if "minimum" in prop and value < prop["minimum"]:
        return f"Must be at least {format_number(prop['minimum'])}."
    if "exclusiveMinimum" in prop and value <= prop["exclusiveMinimum"]:
        return f"Must be greater than {format_number(prop['exclusiveMinimum'])}."
    if "maximum" in prop and value > prop["maximum"]:
        return f"Must be at most {format_number(prop['maximum'])}."
    if "exclusiveMaximum" in prop and value >= prop["exclusiveMaximum"]:
        return f"Must be less than {format_number(prop['exclusiveMaximum'])}."
    return None


def _array_error(prop: Mapping[str, Any], value: Any) -> str | None:
    if not isinstance(value, list):
        return "Enter a list."
    low, high = prop.get("minItems"), prop.get("maxItems")
    if low is not None and len(value) < low:
        return "Choose at least one." if low == 1 else f"Choose at least {format_number(low)}."
    if high is not None and len(value) > high:
        return f"At most {format_number(high)} values."
    items = prop.get("items", {})
    for k, item in enumerate(value, start=1):
        message = _scalar_type_error(items, item) or _range_error(items, item)
        if message:
            return f"Value {k}: {message}"
    if prop.get("uniqueItems") and len({json.dumps(v) for v in value}) != len(value):
        return "Each value only once."
    return None


def _value_error(prop: Mapping[str, Any], value: Any) -> str | None:
    if prop.get("type") == "array":
        return _array_error(prop, value)
    return _scalar_type_error(prop, value) or _range_error(prop, value)


def _normalized(prop: Mapping[str, Any], value: Any) -> Any:
    """Whole floats of integer properties (and items) as int."""
    if prop.get("type") == "integer" and isinstance(value, float):
        return int(value)
    if prop.get("type") == "array" and prop.get("items", {}).get("type") == "integer":
        return [int(v) if isinstance(v, float) else v for v in value]
    return value


_MISSING = object()


@dataclass(frozen=True)
class ParamCheck:
    """The outcome of `check_params`: the values to send (visible, not null, valid; schema order) and errors."""

    sent: dict[str, Any]
    errors: list[FieldError]
    hidden: tuple[str, ...]

    @property
    def valid(self) -> bool:
        return not self.errors


def visible(schema: Mapping[str, Any], name: str, values: Mapping[str, Any]) -> bool:
    """Does the `x-visible-if` of property `name` hold for `values` (defaults filled), and is its controlling field
    visible too (chains)?"""
    seen: set[str] = set()
    while True:
        condition = schema["properties"][name].get("x-visible-if")
        if not condition:
            return True
        current = values.get(condition["field"])
        if not any(type(current) is type(m) and current == m for m in condition["in"]):
            return False
        name = condition["field"]
        if name in seen:  # a cycle: refuse rather than loop
            return False
        seen.add(name)


def check_params(spec: ModuleSpec, values: Mapping[str, Any]) -> ParamCheck:
    """Check `values` (a JSON object as sent) against `spec` (see the module docstring for the steps)."""
    schema = spec.params_schema
    properties: dict[str, Any] = schema["properties"]
    required = set(schema.get("required", []))
    errors: list[FieldError] = [
        FieldError(field=key, message=UNKNOWN) for key in values if key not in properties
    ]
    filled = {
        name: values[name] if name in values else prop.get("default", _MISSING)
        for name, prop in properties.items()
    }
    sent: dict[str, Any] = {}
    hidden: list[str] = []
    bad: set[str] = set()
    for name, prop in properties.items():
        if not visible(schema, name, filled):
            hidden.append(name)
            continue
        value = filled[name]
        if value is _MISSING:
            if name in required:
                errors.append(FieldError(field=name, message=REQUIRED))
                bad.add(name)
            continue
        if value is None:
            if not prop.get("x-nullable"):
                errors.append(FieldError(field=name, message=REQUIRED))
                bad.add(name)
            continue
        message = _value_error(prop, value)
        if message:
            errors.append(FieldError(field=name, message=message))
            bad.add(name)
            continue
        sent[name] = _normalized(prop, value)
    for rule in spec.rules:
        a, b = rule.fields
        if a not in sent or b not in sent or a in bad or b in bad:
            continue
        holds = sent[a] <= sent[b] if rule.kind == "le" else sent[a] < sent[b]
        if not holds:
            errors.append(
                FieldError(field=b, message=rule.message.replace("{a}", format_number(sent[a])))
            )
    for name, prop in properties.items():
        per_type = prop.get("x-per-type")
        if not per_type or name not in sent:
            continue
        types = per_type.get("field")
        if types in sent and len(sent[types]) != len(sent[name]):
            errors.append(
                FieldError(
                    field=name,
                    message=f"One value per data type in use ({format_number(len(sent[types]))}).",
                )
            )
    return ParamCheck(sent=sent, errors=errors, hidden=tuple(hidden))
