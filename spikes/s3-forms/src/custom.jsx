// Custom schema-driven form renderer (spike S3). Reads the x-* vocabulary directly, no uiSchema.
import React, { useId, useState } from "react";
import { ruleErrors, visible } from "./rules.js";

const isNum = (p) => p.type === "number" || p.type === "integer";

export function defaults(schema) {
  const v = {};
  for (const [k, p] of Object.entries(schema.properties)) v[k] = p.default ?? (p.type === "boolean" ? false : "");
  return v;
}

function fieldErrors(p, v, required) {
  if (v === "" || v == null) return required ? ["required"] : [];
  const e = [];
  if (isNum(p)) {
    if (typeof v !== "number" || Number.isNaN(v)) return ["must be a number"];
    if (p.type === "integer" && !Number.isInteger(v)) e.push("must be an integer");
    if (p.minimum != null && v < p.minimum) e.push(`must be >= ${p.minimum}`);
    if (p.maximum != null && v > p.maximum) e.push(`must be <= ${p.maximum}`);
    if (p.exclusiveMinimum != null && v <= p.exclusiveMinimum) e.push(`must be > ${p.exclusiveMinimum}`);
    if (p.exclusiveMaximum != null && v >= p.exclusiveMaximum) e.push(`must be < ${p.exclusiveMaximum}`);
  }
  return e;
}

// Extension point: widgets[x-widget] = component({id, value, onChange, prop, describedBy, invalid, values}).
export const defaultWidgets = {
  file: ({ id, value, onChange, prop, describedBy, invalid }) => (
    <span className="file">
      <input id={id} type="text" value={value ?? ""} onChange={(e) => onChange(e.target.value)}
        aria-describedby={describedBy} aria-invalid={invalid} placeholder={`${prop["x-file"].role} .h5`} />
      <button type="button" aria-label={`Browse for ${id}`} onClick={() => onChange(`/picked/${prop["x-file"].role}.h5`)}>Browse…</button>
    </span>
  ),
  h5key: ({ id, value, onChange, prop, describedBy, h5Keys }) => (
    <select id={id} value={value} aria-describedby={describedBy} onChange={(e) => onChange(Number(e.target.value))}>
      {(h5Keys?.(prop["x-h5"]) ?? [0]).map((i) => <option key={i} value={i}>{i === 0 ? "all models" : prop["x-h5"].pattern.replace("{i}", i)}</option>)}
    </select>
  ),
};

function Control({ name, prop, value, set, errs, widgets, values, h5Keys }) {
  const id = useId();
  const describedBy = `${id}-help${errs.length ? ` ${id}-err` : ""}`;
  const invalid = errs.length > 0;
  const nullable = prop["x-nullable"];
  let input;
  const W = widgets[prop["x-widget"]];
  if (W) input = <W id={id} value={value} onChange={set} prop={prop} describedBy={describedBy} invalid={invalid} values={values} h5Keys={h5Keys} />;
  else if (prop.type === "boolean") input = <input id={id} type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} aria-describedby={describedBy} />;
  else if (prop.enum) input = (
    <select id={id} value={String(value ?? "")} aria-describedby={describedBy} aria-invalid={invalid}
      onChange={(e) => set(e.target.value === "" ? null : prop.type === "string" ? e.target.value : Number(e.target.value))}>
      {nullable && <option value="">(default)</option>}
      {prop.enum.map((o) => <option key={o} value={o}>{String(o)}</option>)}
    </select>
  );
  else if (isNum(prop)) input = (
    <input id={id} type="number" value={value ?? ""} aria-describedby={describedBy} aria-invalid={invalid}
      min={prop.minimum} max={prop.maximum} step={prop.type === "integer" ? 1 : "any"}
      onChange={(e) => set(e.target.value === "" ? (nullable ? null : "") : e.target.valueAsNumber)} />
  );
  else if (prop.type === "array" && prop.items?.enum) input = (
    <fieldset aria-describedby={describedBy}><legend className="sr">{name}</legend>
      {prop.items.enum.map((o) => (
        <label key={o}><input type="checkbox" checked={(value || []).includes(o)}
          onChange={(e) => set(e.target.checked ? [...(value || []), o] : (value || []).filter((x) => x !== o))} /> {o}</label>
      ))}
    </fieldset>
  );
  else if (prop.type === "array") input = (
    <input id={id} type="text" defaultValue={(value || []).join(", ")} aria-describedby={describedBy} placeholder="comma separated"
      onChange={(e) => set(e.target.value.split(",").map((s) => s.trim()).filter(Boolean).map(Number))} />
  );
  else input = <input id={id} type="text" value={value ?? ""} aria-describedby={describedBy} aria-invalid={invalid} onChange={(e) => set(e.target.value)} />;
  const grouped = prop.type === "array" && prop.items?.enum;
  return (
    <div className="field" data-field={name}>
      {grouped ? <span className="name">{name}</span> : <label htmlFor={id}>{name}{prop["x-unit"] && <span className="unit"> [{prop["x-unit"]}]</span>}</label>}
      {input}
      <small id={`${id}-help`}>{prop.description} <code className="src">{prop["x-source"]}</code></small>
      {invalid && <div id={`${id}-err`} className="err" role="alert">{errs.map((m) => <p key={m}>{m}</p>)}</div>}
    </div>
  );
}

export function SpecForm({ schema, values, onChange, widgets = {}, h5Keys }) {
  const W = { ...defaultWidgets, ...widgets };
  const rules = ruleErrors(schema["x-rules"], values);
  const req = new Set(schema.required || []);
  const entries = Object.entries(schema.properties).filter(([, p]) => visible(p, values));
  const render = ([k, p]) => (
    <Control key={k} name={k} prop={p} value={values[k]} set={(v) => onChange({ ...values, [k]: v })}
      errs={[...fieldErrors(p, values[k], req.has(k)), ...(rules[k] || [])]} widgets={W} values={values} h5Keys={h5Keys} />
  );
  const adv = entries.filter(([, p]) => p["x-advanced"]);
  return (
    <form aria-label={schema.title} noValidate onSubmit={(e) => e.preventDefault()}>
      <h2>{schema.title} <code className="src">{schema["x-source"]}</code></h2>
      {entries.filter(([, p]) => !p["x-advanced"]).map(render)}
      {adv.length > 0 && <details><summary>Advanced ({adv.length})</summary>{adv.map(render)}</details>}
    </form>
  );
}

export function CustomApp({ schema }) {
  const [values, setValues] = useState(() => defaults(schema));
  return <SpecForm schema={schema} values={values} onChange={setValues} h5Keys={() => [0, 1, 2]} />;
}
