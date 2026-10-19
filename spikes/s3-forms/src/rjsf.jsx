// rjsf (React JSON Schema Form) rendering of the same schemas (spike S3). Glue = everything except <Form>.
import React, { useState } from "react";
import Form from "@rjsf/core";
import validator from "@rjsf/validator-ajv8";
import { ruleErrors, visible } from "./rules.js";

// 1. schema -> (schema, uiSchema): strip default:null on nullable, map x-widget to ui:widget.
export function toRjsf(spec) {
  const schema = structuredClone(spec);
  const uiSchema = {};
  for (const [k, p] of Object.entries(schema.properties)) {
    if (p["x-nullable"] && p.default === null) delete p.default;
    if (p["x-widget"]) uiSchema[k] = { "ui:widget": p["x-widget"] };
    // rjsf renders array-of-enum as <select multiple> by default; checkboxes must be asked for per field.
    if (p.type === "array" && p.items?.enum) uiSchema[k] = { ...uiSchema[k], "ui:widget": "checkboxes" };
    if (p.description) uiSchema[k] = { ...uiSchema[k], "ui:help": `${p.description} ${p["x-source"]}` };
  }
  return { schema, uiSchema };
}

// 2. widgets (extension point: registry keyed by x-widget)
const FileWidget = ({ id, value, onChange, schema, rawErrors }) => (
  <span className="file">
    <input id={id} type="text" value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} aria-invalid={!!rawErrors?.length}
      placeholder={`${schema["x-file"].role} .h5`} />
    <button type="button" aria-label={`Browse for ${id}`} onClick={() => onChange(`/picked/${schema["x-file"].role}.h5`)}>Browse…</button>
  </span>
);
const H5KeyWidget = ({ id, value, onChange, schema }) => (
  <select id={id} value={value ?? 0} onChange={(e) => onChange(Number(e.target.value))}>
    {[0, 1, 2].map((i) => <option key={i} value={i}>{i === 0 ? "all models" : schema["x-h5"].pattern.replace("{i}", i)}</option>)}
  </select>
);

// 3. advanced collapse + visible-if: custom ObjectFieldTemplate (rjsf has neither)
function ObjectFieldTemplate({ title, properties, formData, schema }) {
  const shown = properties.filter((p) => visible(schema.properties[p.name], formData || {}));
  const adv = shown.filter((p) => schema.properties[p.name]["x-advanced"]);
  return (
    <div>
      <h2>{title} <code className="src">{schema["x-source"]}</code></h2>
      {shown.filter((p) => !schema.properties[p.name]["x-advanced"]).map((p) => p.content)}
      {adv.length > 0 && <details><summary>Advanced ({adv.length})</summary>{adv.map((p) => p.content)}</details>}
    </div>
  );
}

// 4. units: custom FieldTemplate appends x-unit
function FieldTemplate({ id, label, children, rawErrors, rawHelp, schema, displayLabel }) {
  return (
    <div className="field" data-field={id.replace("root_", "")}>
      {displayLabel && <label htmlFor={id}>{label}{schema["x-unit"] && <span className="unit"> [{schema["x-unit"]}]</span>}</label>}
      {children}
      {rawHelp && <small id={`${id}__help`}>{rawHelp}</small>}
      {rawErrors?.length > 0 && <div id={`${id}__error`} className="err" role="alert">{rawErrors.map((m) => <p key={m}>{m}</p>)}</div>}
    </div>
  );
}

// 5. cross-field rules: customValidate interprets x-rules
const customValidate = (rules) => (formData, errors) => {
  for (const [field, msgs] of Object.entries(ruleErrors(rules, formData)))
    for (const m of msgs) errors[field]?.addError(m);
  return errors;
};

export function RjsfApp({ spec }) {
  const { schema, uiSchema } = toRjsf(spec);
  const [data, setData] = useState({});
  return (
    <Form schema={schema} uiSchema={uiSchema} formData={data} validator={validator} liveValidate noHtml5Validate
      showErrorList={false} widgets={{ file: FileWidget, h5key: H5KeyWidget }}
      templates={{ ObjectFieldTemplate, FieldTemplate }}
      customValidate={customValidate(spec["x-rules"])} onChange={(e) => setData(e.formData)}>
      <></>
    </Form>
  );
}
