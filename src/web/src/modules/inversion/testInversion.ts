// Test helpers only (not imported by product code): fake answers of the inversion routes.
import type { components } from "../../api/generated/schema";
import { json, pngResponse, type Handler } from "../../project/testBackend";
import { bodyOf, callText, jobEstimate, moduleJob, moduleRoutes, type ValuesBody } from "../testModules";
import type { InversionDataType, InversionInputs } from "./context";

type JobStatus = components["schemas"]["JobStatus"];
type H5File = components["schemas"]["H5File"];

export function dataType(over: Partial<InversionDataType> & { id: number }): InversionDataType {
  const id = over.id;
  return {
    key: `D${id}`,
    name: id === 1 ? "TDEM" : `Type ${id}`,
    noise_model: "gaussian",
    noise: "d_std",
    noise_text: "gaussian, d_std per value",
    d_std_unused: false,
    n_values: id === 1 ? 6 : 1,
    n_soundings_used: null,
    id_prior: id,
    prior_key: `D${id}`,
    prior_values: id === 1 ? 6 : 1,
    usable: true,
    reason: null,
    ...over,
  };
}

export function inversionInputs(over: Partial<InversionInputs> = {}): InversionInputs {
  const types = over.data_types ?? [dataType({ id: 1 }), dataType({ id: 2 })];
  return {
    data: "DATA.h5",
    prior: "PRIOR.h5",
    n_soundings: 24,
    data_types: types,
    prior_n: 3000,
    prior_data_keys: ["D1", "D2"],
    prior_models: ["M1", "M2"],
    prior_data_bytes: 1000,
    prior_model_bytes: 1000,
    prior_model_width: 12,
    forward: "ok",
    default_id_use: types.filter((t) => t.usable).map((t) => t.id),
    backend: "numpy",
    jax_installed: false,
    cores: 16,
    default_ncpu: 8,
    start_method: "fork",
    preview_soundings: 5,
    ...over,
  };
}

export const FILES: H5File[] = [
  { name: "DATA.h5", path: "DATA.h5", file_type: "DATA", size: 1, modified: "2026-11-11T10:00:00Z", error: null },
  { name: "PRIOR_old.h5", path: "PRIOR_old.h5", file_type: "PRIOR", size: 1, modified: "2026-11-10T10:00:00Z", error: null },
  { name: "PRIOR.h5", path: "PRIOR.h5", file_type: "PRIOR", size: 1, modified: "2026-11-11T10:00:00Z", error: null },
];

export function inversionPreview(id: string, soundings = [0, 6, 12, 17, 23]): JobStatus {
  return moduleJob({
    id,
    kind: "module_preview",
    state: "done",
    module: { module: "integrate_rejection", params: { nr: 1000 }, seed: 7, n: soundings.length, soundings, call_line: "integrate.integrate_rejection(..., f_post_h5=<temp>)" },
    preview_result: {
      n: soundings.length,
      models: [],
      file_bytes: 1000,
      library_seconds: 0.5,
      peak_memory_bytes: null,
      id_use: [1, 2],
      post_models: [1, 2],
      backend: "numpy",
      fallback_soundings: 0,
      soundings: soundings.map((index, k) => ({ index, line: index < 12 ? 1 : 2, T: 1 + k, EV: -10.5 - k, CHI2: 1.2345, N_UNIQUE: 40 + k })),
    },
  });
}

/** The module routes of the inversion page; `inputs` answers `GET /api/inversion/inputs` by its query. */
export function inversionRoutes(inputs: (data: string, prior: string | null) => InversionInputs = () => inversionInputs(), over: Record<string, Handler> = {}): Record<string, Handler> {
  return moduleRoutes({
    "GET /api/inversion/inputs": (c) => json(inputs(c.query.get("data") ?? "", c.query.get("prior"))),
    "POST /api/modules/:id/call": (c) => {
      const body = bodyOf(c) as unknown as ValuesBody;
      return json(callText("integrate_rejection", body, { output: "POST_PRIOR_Nu3000_aT1.h5", free_output: "POST_PRIOR_Nu3000_aT1.h5", notes: [], repeatable: true, backend: "numpy" }));
    },
    "POST /api/jobs/estimate": () => json(jobEstimate({ unit: "soundings", n: 24, backend: "numpy", ncpu: 8 })),
    "POST /api/jobs": (c) => json(bodyOf(c).kind === "module_preview" ? inversionPreview("prev-1") : moduleJob({ id: "run-1", kind: "module" })),
    "GET /api/jobs/:id": (c) => json(inversionPreview(c.path.split("/").pop() ?? "")),
    "GET /api/jobs/:id/preview-figure": () => pngResponse("integrate_plot.plot_data_prior_post(f_post_h5=<file>, i_plot=0, id=1, hardcopy=False)"),
    ...over,
  });
}
