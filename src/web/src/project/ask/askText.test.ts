import { describe, expect, it } from "vitest";
import type { SummaryModel } from "../decision/question";
import { exampleQuestions, modelRows } from "./examples";
import { fieldPath, queryFileName, routeQueryJson } from "./queryJson";

const model = (over: Partial<SummaryModel>): SummaryModel =>
  ({
    index: 1,
    name: "M",
    n_layers: 10,
    stats: [],
    is_discrete: false,
    class_ids: [],
    class_names: [],
    class_colours: [],
    class_source: "none",
    depth: { z: Array.from({ length: 10 }, (_, i) => i * 10), source: "prior" },
    ...over,
  }) as SummaryModel;

describe("example questions (design ask.md §3.2)", () => {
  it("uses a clay-like class first, a sand-like class second, and a shallower model's depth", () => {
    const litho = model({ index: 2, name: "Litho", is_discrete: true, class_ids: [4, 7, 9], class_names: ["Gravel", "Moraine ler", "Sand"], depth: { z: [0, 5, 12.7], source: "prior" }, n_layers: 3 });
    expect(exampleQuestions([litho])).toEqual([
      "What is the probability of more than 10 m moraine ler in the top 12 m?",
      "What is the median thickness of gravel in the top 12 m?",
    ]);
  });

  it("falls back to one generic example, and to none without depth", () => {
    expect(exampleQuestions([model({ name: "Porosity" })])).toEqual(["What is the median of Porosity in the top 30 m?"]);
    expect(exampleQuestions([model({ depth: { z: null, source: "none" } })])).toEqual([]);
    expect(exampleQuestions([model({ n_layers: 1, depth: { z: [0], source: "prior" } })])).toEqual([]);
  });

  it("describes a one-value model and class ids without names", () => {
    const rows = modelRows([
      model({ index: 3, name: null, n_layers: 1, depth: { z: null, source: "none" } }),
      model({ index: 4, name: "Unit", is_discrete: true, class_ids: [1, 2], class_names: ["a", "b"], class_source: "assumed" }),
    ]);
    expect(rows).toEqual([
      { name: "M3", kind: "one value per sounding", depth: "—", classes: "—" },
      { name: "M4 Unit", kind: "classes", depth: "0 to 90 m, 10 layers", classes: "1 · 2" },
    ]);
  });
});

describe("the Query JSON (design §5.2)", () => {
  it("routes constraints to a query job and spreads a metric into a percentile job", () => {
    expect(routeQueryJson('{"constraints": []}', "p.h5")).toEqual({ ok: true, type: "probability", body: { kind: "query", path: "p.h5", query: { constraints: [] } } });
    expect(routeQueryJson('{"metric": {"im": 1}, "percentiles": [10, 90]}', "p.h5")).toEqual({
      ok: true,
      type: "percentile",
      body: { kind: "percentile", path: "p.h5", metric: { im: 1 }, percentiles: [10, 90] },
    });
    expect(routeQueryJson("[1]", "p.h5").ok).toBe(false);
  });

  it("writes a 422 location as the path in the edited text", () => {
    expect(fieldPath(["body", "query", "constraints", 0, "im"])).toBe("constraints[0].im");
    expect(fieldPath(["metric", "classes", 2])).toBe("metric.classes[2]");
    expect(fieldPath([])).toBe("");
  });

  it("names the download after the POST", () => {
    expect(queryFileName("runs/POST_a b.h5")).toBe("POST_a_b-query.json");
  });
});
