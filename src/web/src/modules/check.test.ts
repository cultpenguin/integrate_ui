import { describe, expect, it } from "vitest";
import { checkParams, formatNumber } from "./check";
import { parseSpec } from "./spec";
import { MODULE_SPECS, moduleSpec, ruleVectors } from "./testSpecs";

const key = (e: { field: string; message: string }): string => `${e.field}\u0000${e.message}`;
const multiset = (errors: { field: string; message: string }[]): string[] => errors.map(key).sort();

describe.each([
  ["prior", "tests/backend/module_rule_vectors.json", 35],
  ["inversion", "tests/backend/module_rule_vectors_inversion.json", 20],
] as const)("the shared rule vectors (%s: %s)", (file, _path, atLeast) => {
  const vectors = ruleVectors(file);

  it("are all there", () => {
    expect(vectors.length).toBeGreaterThanOrEqual(atLeast);
    for (const v of vectors) expect(Object.keys(MODULE_SPECS)).toContain(v.module);
  });

  it.each(vectors.map((v) => [v.name, v] as const))("%s", (_name, vector) => {
    const result = checkParams(parseSpec(moduleSpec(vector.module)), vector.values);
    expect(result.sent).toEqual(vector.sent);
    // schema order of `sent` matters for the call line (built by the server, but the same order here)
    expect(Object.keys(result.sent)).toEqual(Object.keys(vector.sent));
    expect(multiset(result.errors)).toEqual(multiset(vector.errors));
  });
});

describe("formatNumber (the server's number format in messages)", () => {
  it.each([
    [7, "7"],
    [2_000_000, "2,000,000"],
    [4_294_967_295, "4,294,967,295"],
    [3.0, "3"],
    [-1500, "-1,500"],
    [1000.5, "1,000.5"],
    [0.001, "0.001"],
    [0.0001, "0.0001"],
    [0.00001, "1e-05"],
    [1.5e-7, "1.5e-07"],
    [123456.789, "123,456.789"],
    [-0.25, "-0.25"],
    [1e20, "100,000,000,000,000,000,000"],
    [true, "True"],
  ] as const)("%s -> %s", (value, text) => {
    expect(formatNumber(value)).toBe(text);
  });
});

describe("checkParams beyond the vectors", () => {
  it("refuses a required property that is missing", () => {
    const spec = parseSpec(moduleSpec("prior_model_layered"));
    const withRequired = { ...spec, required: ["N"], fields: spec.fields.map((f) => (f.name === "N" ? { ...f, hasDefault: false } : f)) };
    expect(checkParams(withRequired, {}).errors).toEqual([{ field: "N", message: "Required." }]);
  });

  it("marks rule errors with the rule's fields", () => {
    const spec = parseSpec(moduleSpec("prior_model_layered"));
    const result = checkParams(spec, { RHO_min: 10, RHO_max: 5 });
    expect(result.errors).toEqual([{ field: "RHO_max", message: "RHO_max must be greater than RHO_min (10).", rule: ["RHO_min", "RHO_max"] }]);
  });

  it("lists hidden fields", () => {
    const spec = parseSpec(moduleSpec("prior_model_layered"));
    expect(checkParams(spec, {}).hidden).toEqual(["NLAY_deg", "RHO_mean", "RHO_std", "compression_opts"]);
  });
});
