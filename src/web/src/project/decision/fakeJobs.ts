// Test helpers only: job statuses, results and array responses in the backend's formats.
import { arrayResponse, mapBody, mapMetaJson } from "../../viz/testUtils";
import type { JobStatus } from "./useJobSlot";
import type { DecisionRecord } from "./useDecision";

export function jobStatus(over: Partial<JobStatus> & { id: string; kind: JobStatus["kind"] }): JobStatus {
  return {
    state: "queued",
    error_code: null,
    error: null,
    library_calls: [],
    n_soundings: 5,
    progress: { done: 0, total: 5, fraction: 0, indeterminate: false },
    question_text: "question",
    ...over,
  };
}

export const queryResult = { n: 5, mean: 0.42, n_above_half: 2, min: 0, max: 0.9, histogram: Array.from({ length: 20 }, () => 0) };

export const regionResult = {
  n: 3,
  area_m2: 655_143.68,
  max_area_m2: null,
  seed: 2,
  x_center: 500020,
  y_center: 6100020,
  p_min: 0.5,
  n_edge_dropped: 1,
  n_soundings: 5,
  n_vertices: 4,
  simplify_tolerance_m: 0,
};

export const volumeResult = {
  percentiles: [5, 50, 95],
  volumes_m3: [5_696_413, 17_580_807.9, 19_421_080.5],
  n_in_region: 3,
  area_m2: 655_143.68,
  mean_thickness_m: [8.69, 26.84, null],
  n_nan: 0,
  region_source: "region_job" as const,
};

export const estimate = (seconds_max = 3) => ({
  n_soundings: 5,
  n_post: 100,
  n_layers: 20,
  prior_bytes: 1000,
  post_bytes: 2000,
  seconds_min: 0.5,
  seconds_max,
  max_bytes: 4_294_967_296,
});

export function pMapResponse(n = 5, stride = 1): Response {
  const spec = {
    x: Array.from({ length: n }, (_, i) => 500000 + i * 10),
    y: Array.from({ length: n }, (_, i) => 6100000 + i * 10),
    value: Array.from({ length: n }, (_, i) => i / (n - 1)),
    line: Array.from({ length: n }, () => 1),
    clim: [0, 1] as [number, number],
    label: "P(test)",
    stride,
  };
  return arrayResponse(mapMetaJson(spec), mapBody(spec));
}

export function maskResponse(mask: number[]): Response {
  const meta = { dtype: "uint8", endianness: "little", order: "C", byteAlignment: 1, shape: [mask.length], columns: ["in_region"], stride: 1, n_total: mask.length, n_true: mask.filter(Boolean).length, index_space: "file", label: "coherent area" };
  return arrayResponse(meta, new Uint8Array(mask));
}

export function recordFor(question: string, notes: string): DecisionRecord {
  return {
    library_calls: ["ig.query(f_post_h5=<POST>, query_dict={})"],
    markdown: `# Decision record\n\n${question}\n`,
    notes,
    probability: queryResult,
    provenance: {
      app_version: "0.0.0",
      created: "2026-10-22T10:00:00Z",
      data_file: "data.h5",
      library_git_sha: "abc",
      library_version: "1.0.0",
      n_post: 100,
      n_soundings: 5,
      post_file: "post.h5",
      prior_file: "prior.h5",
    },
    question: { constraints: [] },
    question_text: question,
    region: { kind: "coherent_area", area_m2: 655_143.68, n: 3, p_min: 0.5, seed_index: 2, n_polygon_vertices: 4 },
    volume: volumeResult,
    volume_metric: null,
  };
}
