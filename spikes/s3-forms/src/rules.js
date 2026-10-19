// Shared by both renderers: the x-rules and x-visible-if vocabulary (same semantics as specs.check_rules).
export function visible(prop, values) {
  const c = prop["x-visible-if"];
  return !c || c.in.includes(values[c.field]);
}

export function ruleErrors(rules, values) {
  const errors = {}; // { field: [message] }
  for (const r of rules || []) {
    const [a, b] = r.fields.map((f) => values[f]);
    if (a == null || b == null || a === "" || b === "") continue;
    const ok = r.kind === "le" ? a <= b : a < b;
    if (!ok) (errors[r.fields[1]] ||= []).push(r.message);
  }
  return errors;
}
