// Test helpers only (not imported by product code): a fake backend for the module routes and module jobs.
import type { components } from "../api/generated/schema";
import { json, pngResponse, type Handler, type Recorded } from "../project/testBackend";
import { MODULE_SUMMARIES, moduleSpec } from "./testSpecs";

type JobStatus = components["schemas"]["JobStatus"];
type ModuleCallText = components["schemas"]["ModuleCallText"];
type JobEstimate = components["schemas"]["JobEstimate"];
type ModuleEstimate = components["schemas"]["ModuleEstimate"];

export const SHORT: Record<string, string> = {
  prior_model_layered: "layered",
  prior_model_smooth: "smooth",
  prior_model_blocky: "blocky",
  prior_model_sharp: "sharp",
};

export interface ValuesBody {
  params: Record<string, unknown>;
  output?: string | null;
}

export function bodyOf(call: Recorded): Record<string, unknown> {
  return JSON.parse(call.body) as Record<string, unknown>;
}

const literal = (v: unknown): string => (typeof v === "string" ? `'${v}'` : typeof v === "boolean" ? (v ? "True" : "False") : String(v));

/** A `ModuleCallText` like the server's, for `body` (always valid unless `errors`). */
export function callText(module: string, body: ValuesBody, over: Partial<ModuleCallText> = {}): ModuleCallText {
  const n = typeof body.params.N === "number" ? body.params.N : 100000;
  const output = body.output ?? `PRIOR_${SHORT[module] ?? module}_N${n}.h5`;
  const lib = Object.entries(body.params).filter(([k]) => k !== "seed" && k !== "output");
  const line = `integrate.${module}(${[...lib.map(([k, v]) => `${k}=${literal(v)}`), `f_prior_h5='${output}'`].join(", ")})`;
  const seed = typeof body.params.seed === "number" ? body.params.seed : null;
  return {
    valid: true,
    errors: [],
    output,
    output_taken: false,
    free_output: output,
    params: Object.fromEntries(lib),
    seed,
    call_line: line,
    python: `import numpy as np\nimport integrate\nnp.random.seed(${seed})\n${line}`,
    ...over,
  };
}

export function moduleEstimate(over: Partial<ModuleEstimate> = {}): ModuleEstimate {
  return {
    n: 100000,
    seconds_min: 2,
    seconds_max: 6,
    file_bytes: 41_000_000,
    memory_bytes: 300_000_000,
    free_disk_bytes: 100_000_000_000,
    available_memory_bytes: 8_000_000_000,
    refused: null,
    confirm: false,
    basis: "model",
    preview_n: null,
    ...over,
  };
}

export function jobEstimate(module: Partial<ModuleEstimate> = {}): JobEstimate {
  const m = moduleEstimate(module);
  return { n_soundings: 0, n_post: 0, n_layers: 0, prior_bytes: 0, post_bytes: 0, max_bytes: 0, seconds_min: m.seconds_min, seconds_max: m.seconds_max, module: m };
}

export function moduleJob(over: Partial<JobStatus> & { id: string; kind: "module" | "module_preview" }): JobStatus {
  return {
    state: "running",
    error_code: null,
    error: null,
    library_calls: [],
    n_soundings: 0,
    progress: { done: 0, total: 1, fraction: 0, indeterminate: true },
    question_text: "",
    ...over,
  };
}

export const MODELS = [
  { index: 1, key: "M1", name: "Resistivity", values: 91, x_min: 0, x_max: 90, width_varies: false },
  { index: 2, key: "M2", name: "sparse - depth-resistivity", values: 12, x_min: null, x_max: null, width_varies: false },
  { index: 3, key: "M3", name: "Number of layers", values: 1, x_min: null, x_max: null, width_varies: false },
];

export function donePreview(id: string, module = "prior_model_layered"): JobStatus {
  return moduleJob({
    id,
    kind: "module_preview",
    state: "done",
    module: { module, params: {}, seed: 7, n: 1000, call_line: `integrate.${module}(N=1000, f_prior_h5=<temp>)` },
    preview_result: { n: 1000, models: MODELS, file_bytes: 400_000, library_seconds: 0.3, peak_memory_bytes: 1e8 },
  });
}

/** The module routes with defaults; `over` replaces single routes. */
export function moduleRoutes(over: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    "GET /api/modules": () => json({ modules: MODULE_SUMMARIES }),
    "GET /api/modules/:id": (c) => json(moduleSpec(c.path.split("/").pop() ?? "")),
    "POST /api/modules/:id/call": (c) => json(callText(c.path.split("/")[3] ?? "", bodyOf(c) as unknown as ValuesBody)),
    "POST /api/jobs/estimate": () => json(jobEstimate()),
    "POST /api/jobs": (c) => {
      const b = bodyOf(c);
      return json(b.kind === "module_preview" ? donePreview("prev-1", String(b.module)) : moduleJob({ id: "run-1", kind: "module" }));
    },
    "GET /api/jobs/:id": (c) => json(donePreview(c.path.split("/").pop() ?? "")),
    "DELETE /api/jobs/:id": (c) => json(moduleJob({ id: c.path.split("/").pop() ?? "", kind: "module", state: "cancelled" })),
    "GET /api/jobs/:id/preview-figure": () => pngResponse("integrate_plot.plot_prior_stats(f_prior_h5, im=1, nr=100)"),
    ...over,
  };
}
