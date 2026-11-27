// Test helpers only (not imported by product code): a fake job server for the Ask tab (the backend's formats), the AI
// model info of `GET /api/llm`, and the explore summaries the tests use.
import type { ExploreSummary } from "../../viz";
import { arrayResponse, mapBody, mapMetaJson } from "../../viz/testUtils";
import type { LlmInfo } from "../../llm/choice";
import { stubBackend, json, type Handler, type Recorded } from "../testBackend";
import { estimate, jobStatus, maskResponse, queryResult, recordFor, regionResult, volumeResult } from "../decision/fakeJobs";
import type { TextQueryResult } from "../decision/question";
import type { JobStatus } from "../decision/useJobSlot";
import type { PercentileResult } from "./useAsk";

export const presets: NonNullable<LlmInfo["presets"]> = [
  { provider: "anthropic", label: "Claude", model: "anthropic/claude-opus-5-5", env_key: "ANTHROPIC_API_KEY" },
  { provider: "openai", label: "OpenAI", model: "openai/gpt-5", env_key: "OPENAI_API_KEY" },
  { provider: "gemini", label: "Gemini", model: "gemini/gemini-2.5-pro", env_key: "GEMINI_API_KEY" },
  { provider: "mistral", label: "Mistral", model: "mistral/mistral-large-latest", env_key: "MISTRAL_API_KEY" },
];

/** A server with a Claude key in its environment and a local Ollama with one model. */
export const llmInfo: LlmInfo = {
  litellm: true,
  env_keys: ["ANTHROPIC_API_KEY"],
  ollama: true,
  models: ["anthropic/claude-opus-5-5", "ollama/qwen3:latest"],
  default_model: "anthropic/claude-opus-5-5",
  ollama_address: "http://localhost:11434",
  presets,
};

export const probabilityQuery = {
  constraints: [{ im: 2, classes: [1], thickness_mode: "cumulative" as const, thickness_comparison: ">" as const, thickness_threshold: 10, depth_min: 0, depth_max: 30, negate: false }],
};
export const probabilityJson = JSON.stringify(probabilityQuery, null, 2);

export const textResult: TextQueryResult = {
  query_type: "probability",
  interpretation: "Probability of more than 10 m clay in the top 30 m.",
  query: probabilityQuery,
  metric: { im: 2, classes: [1], thickness_mode: "cumulative", depth_min: 0, depth_max: 30 },
  model: "anthropic/claude-opus-5-5",
  query_json: probabilityJson,
};

export const percentileMetric = { im: 2, classes: [2], thickness_mode: "cumulative" as const, depth_min: 0, depth_max: 30 };
export const percentileJson = JSON.stringify({ metric: percentileMetric, percentiles: [5, 50, 95] }, null, 2);
export const percentileText: TextQueryResult = {
  query_type: "percentile",
  interpretation: "The thickness of sand in the top 30 m, as P5, P50 and P95.",
  query: null,
  metric: percentileMetric,
  percentiles: [5, 50, 95],
  model: "anthropic/claude-opus-5-5",
  query_json: percentileJson,
};

export const percentileResult: PercentileResult = {
  n: 5,
  n_not_inverted: 0,
  percentiles: [5, 50, 95],
  quantity: "thickness",
  unit: "m",
  label: "M2 class 2: cumulative thickness in 0-30 m",
  clim: [0, 23.5],
  stats: [
    { percentile: 5, min: 0, max: 8, mean: 3, median: 2.04 },
    { percentile: 50, min: 1, max: 15, mean: 9, median: 12.3 },
    { percentile: 95, min: 3, max: 23.5, mean: 16, median: 18.75 },
  ],
};

const base = { depth: { z: Array.from({ length: 20 }, (_, i) => i * 5), source: "prior" as const } };
export const summary = {
  n_soundings: 5,
  has_geometry: true,
  extent: null,
  lines: [{ id: 1, count: 5 }],
  lines_truncated: false,
  scalars: [],
  f5_prior_found: true,
  models: [
    { index: 2, name: "Lithology", n_layers: 20, stats: ["Mode"], is_discrete: true, class_ids: [1, 2, 3], class_names: ["Clay", "Sand", "Till"], class_colours: [], class_source: "prior", ...base },
    { index: 1, name: "resistivity", n_layers: 20, stats: ["Median"], is_discrete: false, class_ids: [], class_names: [], class_colours: [], class_source: "none", ...base },
  ],
} as unknown as ExploreSummary;

/** A map response of a job: P of a query job, or one percentile column (label `P{p}`). */
export function jobMapResponse(percentile: string | null, n = 5): Response {
  const spec = {
    x: Array.from({ length: n }, (_, i) => 500000 + i * 10),
    y: Array.from({ length: n }, (_, i) => 6100000 + i * 10),
    value: Array.from({ length: n }, (_, i) => i / (n - 1)),
    line: Array.from({ length: n }, () => 1),
    clim: [0, 1] as [number, number],
    label: percentile === null ? "P(test)" : `P${percentile}`,
    colourSource: percentile === null ? "query_plot: cmap='hot_r', clim (0, 1)" : "query_percentile_plot: cmap='viridis'",
    cmap: percentile === null ? "hot_r" : "viridis",
  };
  return arrayResponse(mapMetaJson(spec), mapBody(spec));
}

export interface Backend {
  calls: Recorded[];
  bodies: (path: string, method?: string) => unknown[];
  /** The kinds of the jobs that were started, in order. */
  kinds: () => string[];
}

const PREFIX: Record<string, string> = { query: "q", region: "r", text_query: "t", volume: "v", percentile: "p", llm_test: "l" };

/** A fake job server: statuses are scripted per job id; each submitted job gets the next id of its kind (`q1`, `t1`, ...). */
export function jobsBackend(
  opts: {
    estimateSeconds?: number;
    scripts?: Record<string, JobStatus[]>;
    textResult?: TextQueryResult;
    llm?: LlmInfo;
    llmTest?: { ok: boolean; error?: string | null };
    routes?: Record<string, Handler>;
    /**
     * Keep the `llm_test` jobs in `calls`, `bodies` and `kinds`. By default they are left out: the app tests a model it
     * chose by itself once in the background (the connection light), which is not what most tests are about.
     */
    showLlmTests?: boolean;
  } = {},
): Backend {
  const counts: Record<string, number> = {};
  const polled: Record<string, number> = {};
  const jobs: Record<string, { kind: JobStatus["kind"]; body: Record<string, unknown> }> = {};
  const done = (id: string): JobStatus[] => {
    const job = jobs[id];
    if (job === undefined) return [];
    const { kind, body } = job;
    const extra: Partial<JobStatus> =
      kind === "query"
        ? { result: queryResult, question: body.query as JobStatus["question"], library_calls: ["ig.query(<POST>, query_dict={...})"] }
        : kind === "percentile"
          ? { percentile_result: percentileResult, metric: body.metric as JobStatus["metric"], percentiles: [5, 50, 95], library_calls: ["ig.query(<POST>, query_dict={'metric': ...})"] }
          : kind === "region"
            ? { region_result: regionResult }
            : kind === "text_query"
              ? { text_query_result: opts.textResult ?? textResult }
              : kind === "llm_test"
                ? { llm_test_result: { ok: opts.llmTest?.ok ?? true, model: String(body.model), error: opts.llmTest?.error ?? null } }
                : { volume_result: volumeResult };
    return [jobStatus({ id, kind, state: "done", progress: { done: 5, total: 5, fraction: 1, indeterminate: false }, ...extra })];
  };
  const { calls } = stubBackend({
    "POST /api/jobs/estimate": () => json(estimate(opts.estimateSeconds ?? 3)),
    "POST /api/jobs": (c) => {
      const body = JSON.parse(c.body) as Record<string, unknown> & { kind: JobStatus["kind"] };
      counts[body.kind] = (counts[body.kind] ?? 0) + 1;
      const id = `${PREFIX[body.kind] ?? "x"}${counts[body.kind]}`;
      jobs[id] = { kind: body.kind, body };
      if (body.kind === "llm_test" && opts.showLlmTests !== true) calls.splice(calls.indexOf(c), 1);
      return json(jobStatus({ id, kind: body.kind, state: "queued" }));
    },
    "GET /api/jobs/:id": (c) => {
      const id = c.path.split("/").pop() ?? "";
      const steps = opts.scripts?.[id] ?? done(id);
      const n = polled[id] ?? 0;
      polled[id] = n + 1;
      return json(steps[Math.min(n, steps.length - 1)]);
    },
    "DELETE /api/jobs/:id": () => json({ id: "x", kind: "query" }),
    "GET /api/llm": () => json(opts.llm ?? llmInfo),
    "GET /api/jobs/:id/map": (c) => jobMapResponse(c.query.get("percentile")),
    "GET /api/jobs/:id/region": () => maskResponse([0, 1, 1, 1, 0]),
    "GET /api/jobs/:id/polygon": () => json({ rings: [[[500000, 6100000], [500040, 6100000], [500040, 6100040], [500000, 6100000]]], n_vertices: 4, simplify_tolerance_m: 0 }),
    "POST /api/decision/record": (c) => {
      const b = JSON.parse(c.body) as { notes: string };
      return json(recordFor("P(Clay cumulative thickness > 5 m from 0 m)", b.notes));
    },
    ...opts.routes,
  });
  const bodies = (path: string, method = "POST") => calls.filter((c) => c.path === path && c.method === method).map((c) => JSON.parse(c.body || "null") as unknown);
  return { calls, bodies, kinds: () => bodies("/api/jobs").map((b) => (b as { kind: string }).kind) };
}
