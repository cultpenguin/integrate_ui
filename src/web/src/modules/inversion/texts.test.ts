import { describe, expect, it } from "vitest";
import { moduleJob, moduleEstimate } from "../testModules";
import { dataType } from "./testInversion";
import { backendText, fixedLiveText, inversionEstimateText, matchText, phaseText, repeatabilityText, valuesText, type RepeatFacts } from "./texts";

const facts = (over: Partial<RepeatFacts>): RepeatFacts => ({ backend: "numpy", repeatable: false, startMethod: "fork", seed: 7, ncpu: 8, device: null, nbatchSet: false, ...over });

describe("the run bar's repeatability line (design §6)", () => {
  it.each([
    [facts({ repeatable: true }), "Repeatable: seed 7, numpy, one core."],
    [facts({}), "Repeatable with seed 7 only with the same backend, 8 cores and library version."],
    [facts({ startMethod: "spawn" }), "Not repeatable: parallel workers on this system start without the seed. Tick Repeatable (one core, slower) under More options."],
    [facts({ backend: "jax" }), "Repeatable with seed 7, jax on CPU."],
    [facts({ backend: "jax", device: "GPU", nbatchSet: true }), "Repeatable with seed 7, jax on GPU."],
    [facts({ backend: "jax", device: "GPU" }), "Not repeatable: jax on the GPU chooses its batch size from free memory. Set Nbatch under More options."],
  ])("%#", (f, text) => {
    expect(repeatabilityText(f)).toBe(text);
  });
});

describe("texts", () => {
  it("T_base as a noise factor", () => {
    expect(fixedLiveText(9)).toBe("T_base = 9: noise std × 3.");
    expect(fixedLiveText(2)).toBe("T_base = 2: noise std × 1.41.");
  });

  it("the backend line", () => {
    expect(backendText("jax", "CPU", false, 8)).toBe("Backend: jax on CPU");
    expect(backendText("numpy", null, false, 8)).toBe("Backend: numpy (jax not installed), 8 cores");
    expect(backendText("numpy", null, true, 8)).toBe("Backend: numpy (jax not installed), one core");
  });

  it("values and PRIOR match", () => {
    expect(valuesText(dataType({ id: 1, n_values: 40, n_soundings_used: 312 }), 5120)).toBe("40 values, at 312 of 5,120 soundings");
    expect(valuesText(dataType({ id: 1, n_values: 40 }), 5120)).toBe("40 values");
    expect(matchText(dataType({ id: 1, prior_values: 40 }))).toBe("/D1, 40 values ✓");
    expect(matchText(dataType({ id: 2, usable: false, reason: "PRIOR has no /D2." }))).toBe("PRIOR has no /D2.");
  });

  it("the estimate in soundings", () => {
    const e = moduleEstimate({ unit: "soundings", n: 5120, seconds_min: 180, seconds_max: 360, file_bytes: 420e6, memory_bytes: 3.1e9, backend: "jax", device: "cpu", basis: "preview", preview_n: 5 });
    expect(inversionEstimateText(e, 100000)).toBe("About 3–6 min with jax on CPU, file about 420 MB, memory about 3.1 GB. From the 5-sounding preview, 100,000 × 5,120 likelihoods.");
  });

  it("the running text by phase", () => {
    const at = (phase: "initializing" | "sampling" | "saving" | "post_processing", done = 0, total = 1, indeterminate = false) =>
      phaseText(moduleJob({ id: "r", kind: "module", progress: { done, total, fraction: 0, indeterminate, phase, unit: "soundings" } }), 3000, 7);
    expect(at("initializing", 0, 1, true)).toBe("Loading the prior data (3,000 × 7)...");
    expect(at("sampling", 3, 24)).toBe("Sampling: 3 of 24 soundings");
    expect(at("saving")).toBe("Writing the result...");
    expect(at("post_processing", 0, 1, true)).toBe("Computing posterior statistics...");
  });
});
