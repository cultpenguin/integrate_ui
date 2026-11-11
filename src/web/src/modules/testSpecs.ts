// Test helpers only (not imported by product code): the served specs of the four generic prior generators and of
// `integrate_rejection`, and the shared rule vectors of the backend.
//
// `testdata/moduleSpecs.json` is `GET /api/modules/{id}` of every module, keyed by id, as the backend builds it
// (`integrate_ui.modules.get_module(id)[1].model_dump(mode="json")`). Regenerate it when the specs change; the vector
// test fails when it drifts from `tests/backend/module_rule_vectors.json`.
import type { ModuleSpec } from "./spec";

// No @types/node in this package: reach node's fs, path and url through `process.getBuiltinModule` (Node >= 22.3).
interface NodeModules {
  "node:fs": { readFileSync(path: string, encoding: "utf8"): string };
  "node:path": { resolve(...parts: string[]): string; dirname(path: string): string };
  "node:url": { fileURLToPath(url: string): string };
}
const node = <K extends keyof NodeModules>(id: K): NodeModules[K] =>
  (globalThis as unknown as { process: { getBuiltinModule(id: K): NodeModules[K] } }).process.getBuiltinModule(id);
const HERE = node("node:path").dirname(node("node:url").fileURLToPath(import.meta.url));

function readJson(relative: string): unknown {
  return JSON.parse(node("node:fs").readFileSync(node("node:path").resolve(HERE, relative), "utf8"));
}

export const MODULE_SPECS = readJson("testdata/moduleSpecs.json") as Record<string, ModuleSpec>;

export function moduleSpec(id: string): ModuleSpec {
  const spec = MODULE_SPECS[id];
  if (spec === undefined) throw new Error(`no spec ${id} in the test data`);
  // A fresh copy: a test may change it.
  return JSON.parse(JSON.stringify(spec)) as ModuleSpec;
}

export interface RuleVector {
  name: string;
  module: string;
  values: Record<string, unknown>;
  sent: Record<string, unknown>;
  errors: { field: string; message: string }[];
}

/** The shared vectors: `module_rule_vectors.json` (the generic prior) or `module_rule_vectors_inversion.json`. */
export function ruleVectors(file: "prior" | "inversion" = "prior"): RuleVector[] {
  const name = file === "prior" ? "module_rule_vectors.json" : "module_rule_vectors_inversion.json";
  return (readJson(`../../../../tests/backend/${name}`) as { vectors: RuleVector[] }).vectors;
}

export const MODULE_SUMMARIES = Object.values(MODULE_SPECS).map((s) => ({
  id: s.id,
  title: s.title,
  source: s.source,
  description: s.description,
  group: s.group,
}));
