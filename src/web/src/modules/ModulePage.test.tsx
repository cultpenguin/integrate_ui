import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollConfig } from "../project/decision/useJobSlot";
import { json, errorResponse, stubBackend, type Recorded } from "../project/testBackend";
import ModulePage, { type ModulePageProps } from "./ModulePage";
import { bodyOf, callText, donePreview, jobEstimate, moduleJob, moduleRoutes, type ValuesBody } from "./testModules";
import { timing } from "./useModuleRequests";
import { previewTiming } from "./usePreview";

const saved = { poll: pollConfig.ms, check: timing.checkMs, preview: previewTiming.ms };

beforeEach(() => {
  pollConfig.ms = 5;
  timing.checkMs = 5;
  previewTiming.ms = 30;
});

afterEach(() => {
  pollConfig.ms = saved.poll;
  timing.checkMs = saved.check;
  previewTiming.ms = saved.preview;
});

/** The run bar's folded Python (ADR-0016). */
const runFold = () => document.querySelector(".run-bar .python-fold-block") as HTMLElement;
const openRunFold = () => {
  const details = runFold().querySelector("details") as HTMLDetailsElement;
  fireEvent.click(details.querySelector("summary") as HTMLElement);
  expect(details.open).toBe(true);
};

function page(over: Partial<ModulePageProps> = {}) {
  const props: ModulePageProps = {
    group: "prior",
    title: "New prior",
    choiceLabel: "Generator",
    open: true,
    files: [],
    canSave: true,
    libraryAvailable: true,
    onClose: vi.fn(),
    onWritten: vi.fn(),
    onOpenFile: vi.fn(),
    onRunActive: vi.fn(),
    ...over,
  };
  return { props, ...render(<ModulePage {...props} />) };
}

const posts = (calls: Recorded[], kind: string) => calls.filter((c) => c.method === "POST" && c.path === "/api/jobs" && bodyOf(c).kind === kind);
const ready = () => screen.findByLabelText("N");

async function setField(label: string, value: string) {
  const el = await screen.findByLabelText(label);
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
}

describe("the module page: loading", () => {
  it("opens on the first generator, focuses its heading and offers the four generators in order", async () => {
    stubBackend(moduleRoutes());
    page();
    await ready();
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("New prior integrate.prior_model_layered");
    expect(document.activeElement).toBe(heading);
    const gen = screen.getByLabelText("Generator") as HTMLSelectElement;
    expect([...gen.options].map((o) => o.text)).toEqual(["prior_model_layered", "prior_model_smooth", "prior_model_blocky", "prior_model_sharp"]);
    expect(screen.getByText("Generate a prior model with layered structure.")).toBeTruthy();
    expect(screen.getByRole("form", { name: "New prior integrate.prior_model_layered" })).toBeTruthy();
  });

  it("a random seed under Advanced", async () => {
    stubBackend(moduleRoutes());
    page();
    await ready();
    fireEvent.click(screen.getByText(/^Advanced/));
    const seed = (await screen.findByLabelText("seed")) as HTMLInputElement;
    expect(Number.isInteger(Number(seed.value))).toBe(true);
    expect(seed.value).not.toBe("");
  });

  it("a spec the library version lacks: the page says so", async () => {
    stubBackend(moduleRoutes({ "GET /api/modules/:id": () => errorResponse(404) }));
    page();
    expect(await screen.findByText("This library version has no integrate.prior_model_layered.")).toBeTruthy();
  });

  it("library unavailable: no form", () => {
    stubBackend(moduleRoutes());
    page({ libraryAvailable: false });
    expect(screen.getByText("INTEGRATE library unavailable")).toBeTruthy();
    expect(screen.queryByLabelText("N")).toBeNull();
  });
});

describe("generator switch", () => {
  it("carries over same-named values and says how many", async () => {
    stubBackend(moduleRoutes());
    page();
    await setField("N", "2000");
    await setField("RHO_max [Ω·m]", "800");
    fireEvent.change(screen.getByLabelText("Generator"), { target: { value: "prior_model_smooth" } });
    expect(await screen.findByText(/^prior_model_smooth: kept \d+ values, \d+ are its defaults\.$/)).toBeTruthy();
    expect((screen.getByLabelText("N") as HTMLInputElement).value).toBe("2000");
    expect((screen.getByLabelText("RHO_max [Ω·m]") as HTMLInputElement).value).toBe("800");
    expect(screen.getByLabelText("corr_length [m]")).toBeTruthy();
    expect(screen.queryByLabelText("lay_dist")).toBeNull();
    // back to layered: its own fields as they were
    fireEvent.change(screen.getByLabelText("Generator"), { target: { value: "prior_model_layered" } });
    expect((await screen.findByLabelText("lay_dist")) as HTMLSelectElement).toBeTruthy();
    expect((screen.getByLabelText("N") as HTMLInputElement).value).toBe("2000");
  });
});

describe("presets", () => {
  it("Apply sets the preset's values and says how many changed; the hint names the source; Reset restores", async () => {
    stubBackend(moduleRoutes());
    page();
    await ready();
    const select = screen.getByLabelText("Preset") as HTMLSelectElement;
    expect(select.options[0]?.text).toBe("—");
    fireEvent.change(select, { target: { value: "chi2-3-dof" } });
    expect(screen.getByText("From gallery/30_data/integrate_dual_data.py:48, N = 25,000 there.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText('Applied "Chi2 layers, 3 dof": 4 values changed.')).toBeTruthy();
    expect((screen.getByLabelText("lay_dist") as HTMLSelectElement).selectedOptions[0]?.text).toBe("chi2");
    expect((screen.getByLabelText("N") as HTMLInputElement).value).toBe("100000");
    fireEvent.click(screen.getByRole("button", { name: "Reset to library defaults" }));
    expect(screen.getByText("Library defaults restored.")).toBeTruthy();
    expect((screen.getByLabelText("lay_dist") as HTMLSelectElement).selectedOptions[0]?.text).toBe("uniform");
  });
});

describe("the preview", () => {
  it("starts 600 ms after the last valid change (debounced), shows the library figure, the calls and the facts", async () => {
    const { calls } = stubBackend(moduleRoutes());
    page();
    await ready();
    await waitFor(() => expect(posts(calls, "module_preview")).toHaveLength(1));
    const first = bodyOf(posts(calls, "module_preview")[0] as Recorded);
    expect(first.module).toBe("prior_model_layered");
    expect((first.params as Record<string, unknown>).N).toBeUndefined(); // the server sets N = 1000
    expect(await screen.findByAltText(/Preview: the library figure of \/M1 Resistivity/)).toBeTruthy();
    // ADR-0016 (module-form §6): both functions named, the exact calls folded, no Copy as Python in the preview.
    const caption = document.querySelector(".module-caption") as HTMLElement;
    expect(caption.querySelector(".python-fold-label")?.textContent).toBe("Library calls: integrate.prior_model_layered, integrate.integrate_plot.plot_prior_stats");
    const fold = caption.querySelector("details.python-fold") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.getAttribute("aria-label")).toBe("Show Python for the preview");
    expect(fold.querySelector("pre")?.textContent).toBe("integrate.prior_model_layered(N=1000, f_prior_h5=<temp>)\nintegrate_plot.plot_prior_stats(f_prior_h5, im=1, nr=100)");
    expect(fold.querySelector("button")).toBeNull();
    expect(screen.getByText("Preview: 1,000 realizations, not the run.")).toBeTruthy();
    expect(screen.getByText("/M1 Resistivity: 91 values per model (z 0–90 m) · /M2 sparse - depth-resistivity: 12 values per model · /M3 Number of layers: 1 value")).toBeTruthy();
    // three quick changes: one more preview, with the last values
    for (const v of ["10", "11", "12"]) fireEvent.change(screen.getByLabelText("z_max [m]"), { target: { value: v } });
    await waitFor(() => expect(posts(calls, "module_preview")).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 80));
    expect(posts(calls, "module_preview")).toHaveLength(2);
    expect((bodyOf(posts(calls, "module_preview")[1] as Recorded).params as Record<string, unknown>).z_max).toBe(12);
    // N does not change the preview
    fireEvent.change(screen.getByLabelText("N"), { target: { value: "5000" } });
    await new Promise((r) => setTimeout(r, 80));
    expect(posts(calls, "module_preview")).toHaveLength(2);
  });

  it("the model selector re-renders the figure only (by name)", async () => {
    const { calls } = stubBackend(moduleRoutes());
    page();
    const model = (await screen.findByLabelText("Model")) as HTMLSelectElement;
    fireEvent.change(model, { target: { value: "/M3 Number of layers" } });
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/preview-figure") && c.query.get("model") === "3")).toBe(true));
    expect(posts(calls, "module_preview")).toHaveLength(1);
  });

  it("a newer preview cancels the running one (last wins)", async () => {
    let n = 0;
    const { calls } = stubBackend(
      moduleRoutes({
        "POST /api/jobs": () => {
          n += 1;
          return json(moduleJob({ id: `prev-${n}`, kind: "module_preview", state: "running" }));
        },
        "GET /api/jobs/:id": (c) => json(moduleJob({ id: c.path.split("/").pop() ?? "", kind: "module_preview", state: "running" })),
      }),
    );
    page();
    await ready();
    await waitFor(() => expect(posts(calls, "module_preview")).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("z_max [m]"), { target: { value: "50" } });
    await waitFor(() => expect(posts(calls, "module_preview")).toHaveLength(2));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/prev-1")).toBe(true));
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/prev-2")).toBe(false);
  });

  it("Auto off: only Update starts it; an invalid form dims the last figure", async () => {
    const { calls } = stubBackend(moduleRoutes());
    page();
    await screen.findByAltText(/Preview/);
    fireEvent.click(screen.getByLabelText("Auto"));
    fireEvent.change(screen.getByLabelText("z_max [m]"), { target: { value: "50" } });
    await new Promise((r) => setTimeout(r, 80));
    expect(posts(calls, "module_preview")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(posts(calls, "module_preview")).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("z_max [m]"), { target: { value: "" } });
    expect(await screen.findByText("Preview shows the last valid values.")).toBeTruthy();
    expect(screen.getByAltText(/Preview/).className).toContain("figure-image--stale");
  });

  it("a failed preview: the constant text and the library message; Run stays possible", async () => {
    stubBackend(
      moduleRoutes({
        "GET /api/jobs/:id": (c) =>
          json(moduleJob({ id: c.path.split("/").pop() ?? "", kind: "module_preview", state: "failed", error_code: "library_error", error_detail: "ValueError: bad" })),
      }),
    );
    page();
    expect(await screen.findByText("The preview could not be made.")).toBeTruthy();
    expect(screen.getByText("ValueError: bad")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
  });
});

describe("estimate and run", () => {
  function runRoutes(states: ReturnType<typeof moduleJob>[], over: Parameters<typeof moduleRoutes>[0] = {}) {
    let i = 0;
    return moduleRoutes({
      "POST /api/jobs": (c) => {
        const b = bodyOf(c);
        if (b.kind === "module_preview") return json(donePreview("prev-1"));
        return json(moduleJob({ id: "run-1", kind: "module", state: "queued" }));
      },
      "GET /api/jobs/:id": (c) => {
        const id = c.path.split("/").pop() ?? "";
        if (id !== "run-1") return json(donePreview(id));
        const s = states[Math.min(i, states.length - 1)];
        i += 1;
        return json(s);
      },
      ...over,
    });
  }

  const info = (over: Record<string, unknown> = {}) => ({
    module: "prior_model_layered",
    params: {},
    seed: 7,
    n: 100000,
    requested_output: "PRIOR_layered_N100000.h5",
    output: "PRIOR_layered_N100000.h5",
    call_line: "integrate.prior_model_layered(N=100000, f_prior_h5='PRIOR_layered_N100000.h5')",
    python: "import numpy as np\nimport integrate\nnp.random.seed(7)\nintegrate.prior_model_layered(N=100000, f_prior_h5='PRIOR_layered_N100000.h5')",
    ...over,
  });

  it("shows the estimate (extrapolated from the preview) and the call line", async () => {
    const { calls } = stubBackend(
      moduleRoutes({
        "POST /api/jobs/estimate": (c) => json(jobEstimate(bodyOf(c).preview === "prev-1" ? { basis: "preview", preview_n: 1000 } : {})),
      }),
    );
    page();
    expect(await screen.findByText("About 2–6 s, file about 41 MB, memory about 0.3 GB. Extrapolated from the 1,000-realization preview.")).toBeTruthy();
    const est = calls.filter((c) => c.path === "/api/jobs/estimate").map(bodyOf);
    expect(est.some((b) => b.kind === "module" && b.preview === "prev-1")).toBe(true);
    // ADR-0016: the run bar names the function; the full Python of the current values is folded behind Show Python.
    expect(runFold().querySelector(".python-fold-label")?.textContent).toBe("Library call: integrate.prior_model_layered");
    await waitFor(() => expect(runFold().querySelector("pre")?.textContent).toMatch(/^import numpy as np\nimport integrate\n[^]*\nintegrate\.prior_model_layered\(lay_dist='uniform'/));
    expect((runFold().querySelector("details") as HTMLDetailsElement).open).toBe(false);
    expect(runFold().querySelector("summary")?.getAttribute("aria-label")).toBe("Show Python for the run");
  });

  it("runs, shows progress in the library's unit, and the result with Open; the file list is told once; a random seed is replaced", async () => {
    const onWritten = vi.fn();
    const onOpenFile = vi.fn();
    const { calls } = stubBackend(
      runRoutes([
        moduleJob({ id: "run-1", kind: "module", state: "running", module: info(), progress: { done: 40000, total: 100000, fraction: 0.4, indeterminate: false, unit: "realizations", phase: "generating" } }),
        moduleJob({ id: "run-1", kind: "module", state: "running", module: info(), progress: { done: 40000, total: 100000, fraction: 0.4, indeterminate: false, unit: "realizations", phase: "generating" } }),
        moduleJob({ id: "run-1", kind: "module", state: "done", module: info(), module_result: { path: "PRIOR_layered_N100000.h5", file_bytes: 41_000_000, seconds: 6, renamed: false, models: [] } }),
      ]),
    );
    pollConfig.ms = 40;
    page({ onWritten, onOpenFile });
    await ready();
    fireEvent.click(screen.getByText(/^Advanced/));
    const seedBefore = ((await screen.findByLabelText("seed")) as HTMLInputElement).value;
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    expect(await screen.findByText("Running: prior_model_layered: 40,000 of 100,000 realizations")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(await screen.findByText("Wrote PRIOR_layered_N100000.h5 (41 MB, 6 s).")).toBeTruthy();
    const run = bodyOf(posts(calls, "module")[0] as Recorded);
    expect(run.module).toBe("prior_model_layered");
    expect(run.output).toBeNull();
    expect((run.params as Record<string, unknown>).seed).toBe(Number(seedBefore));
    await waitFor(() => expect(onWritten).toHaveBeenCalledTimes(1));
    expect(onWritten).toHaveBeenCalledWith("PRIOR_layered_N100000.h5");
    fireEvent.click(screen.getByRole("button", { name: "Open PRIOR_layered_N100000.h5" }));
    expect(onOpenFile).toHaveBeenCalledWith("PRIOR_layered_N100000.h5");
    await waitFor(() => expect((screen.getByLabelText("seed") as HTMLInputElement).value).not.toBe(seedBefore));
  });

  it("a typed seed is kept after a run", async () => {
    stubBackend(runRoutes([moduleJob({ id: "run-1", kind: "module", state: "done", module: info(), module_result: { path: "PRIOR_layered_N100000.h5", file_bytes: 1e6, seconds: 1, renamed: false, models: [] } })]));
    page();
    await ready();
    fireEvent.click(screen.getByText(/^Advanced/));
    await setField("seed", "1234");
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    await screen.findByText(/^Wrote /);
    await new Promise((r) => setTimeout(r, 30));
    expect((screen.getByLabelText("seed") as HTMLInputElement).value).toBe("1234");
  });

  it("a renamed result says which name existed", async () => {
    stubBackend(
      runRoutes([
        moduleJob({ id: "run-1", kind: "module", state: "done", module: info({ output: "PRIOR_layered_N100000_2.h5" }), module_result: { path: "PRIOR_layered_N100000_2.h5", file_bytes: 2e6, seconds: 3, renamed: true, models: [] } }),
      ]),
    );
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    expect(await screen.findByText("Wrote PRIOR_layered_N100000_2.h5 (2.0 MB, 3 s). PRIOR_layered_N100000.h5 already existed.")).toBeTruthy();
  });

  it("above 10 s or 1 GB: confirm first; Do not run returns focus to Run; Run anyway starts", async () => {
    const { calls } = stubBackend(
      runRoutes([moduleJob({ id: "run-1", kind: "module", state: "running", module: info() })], {
        "POST /api/jobs/estimate": () => json(jobEstimate({ seconds_min: 20, seconds_max: 60, confirm: true })),
      }),
    );
    page();
    await screen.findByText(/^About 20–60 s/);
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const group = await screen.findByRole("group", { name: "Cost estimate" });
    expect(within(group).getByText("About 20–60 s, file about 41 MB, memory about 0.3 GB.")).toBeTruthy();
    expect(posts(calls, "module")).toHaveLength(0);
    fireEvent.click(within(group).getByRole("button", { name: "Do not run" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Run" })));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    fireEvent.click(within(await screen.findByRole("group", { name: "Cost estimate" })).getByRole("button", { name: "Run anyway" }));
    await waitFor(() => expect(posts(calls, "module")).toHaveLength(1));
  });

  it("Escape in the confirm group is Do not run: no run, the focus returns to Run (§7.3)", async () => {
    const { calls } = stubBackend(
      runRoutes([moduleJob({ id: "run-1", kind: "module", state: "running", module: info() })], {
        "POST /api/jobs/estimate": () => json(jobEstimate({ seconds_min: 20, seconds_max: 60, confirm: true })),
      }),
    );
    page();
    await screen.findByText(/^About 20–60 s/);
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const group = await screen.findByRole("group", { name: "Cost estimate" });
    const anyway = within(group).getByRole("button", { name: "Run anyway" });
    anyway.focus();
    fireEvent.keyDown(anyway, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("group", { name: "Cost estimate" })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Run" }));
    expect(posts(calls, "module")).toHaveLength(0);
  });

  it("Run and Run anyway keep the focus in the run bar: the confirm group, then Cancel; Cancel returns it to Run", async () => {
    stubBackend(
      runRoutes([moduleJob({ id: "run-1", kind: "module", state: "running", module: info() })], {
        "POST /api/jobs/estimate": () => json(jobEstimate({ seconds_min: 20, seconds_max: 60, confirm: true })),
      }),
    );
    page();
    await screen.findByText(/^About 20–60 s/);
    const run = screen.getByRole("button", { name: "Run" });
    run.focus();
    fireEvent.click(run);
    const group = await screen.findByRole("group", { name: "Cost estimate" });
    expect(document.activeElement).toBe(group);
    const anyway = within(group).getByRole("button", { name: "Run anyway" });
    anyway.focus();
    fireEvent.click(anyway);
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(await screen.findByText("Cancelled. Nothing was written.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Run" }));
  });

  it("Ctrl+Enter in a field opens the confirm without taking the focus from the field (§7.4)", async () => {
    stubBackend(
      runRoutes([moduleJob({ id: "run-1", kind: "module", state: "running", module: info() })], {
        "POST /api/jobs/estimate": () => json(jobEstimate({ seconds_min: 20, seconds_max: 60, confirm: true })),
      }),
    );
    page();
    await screen.findByText(/^About 20–60 s/);
    const n = screen.getByLabelText("N");
    n.focus();
    fireEvent.keyDown(n, { key: "Enter", ctrlKey: true });
    await screen.findByRole("group", { name: "Cost estimate" });
    expect(document.activeElement).toBe(n);
  });

  it("refused by the estimate (disk): Run is replaced by the text", async () => {
    stubBackend(moduleRoutes({ "POST /api/jobs/estimate": () => json(jobEstimate({ refused: "disk", file_bytes: 5e9, free_disk_bytes: 1e9 })) }));
    page();
    expect(await screen.findByText("Not enough free disk space (5.0 GB needed, 1.0 GB free).")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it("refused by the estimate (memory)", async () => {
    stubBackend(moduleRoutes({ "POST /api/jobs/estimate": () => json(jobEstimate({ refused: "memory", memory_bytes: 12e9, available_memory_bytes: 4e9 })) }));
    page();
    expect(await screen.findByText("Needs about 12.0 GB of memory; this computer has 4.0 GB available.")).toBeTruthy();
  });

  it.each([
    [403, "saving is disabled on this server", "This project is open read-only; nothing can be written."],
    [403, "permission denied", "This project folder is not writable; nothing can be written."],
    [409, "no free file name", "No free file name: choose another name. Nothing was written."],
    [409, "the staging folder cannot be used", "The staging folder .integrate-ui-staging in the project cannot be used. Nothing was written."],
  ])("a refused start (%i %s) shows its text", async (status, detail, text) => {
    stubBackend(
      moduleRoutes({
        "POST /api/jobs": (c) => (bodyOf(c).kind === "module_preview" ? json(donePreview("prev-1")) : json({ detail }, status)),
      }),
    );
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it("a failed run: the headline, Nothing was written, and the library message", async () => {
    stubBackend(runRoutes([moduleJob({ id: "run-1", kind: "module", state: "failed", error_code: "library_error", error_detail: "MemoryError: x", module: info() })]));
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    expect(await screen.findByText("The library call failed. Nothing was written.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy message" })).toBeTruthy();
  });

  it("Cancel: the job is deleted and the bar says nothing was written", async () => {
    const { calls } = stubBackend(runRoutes([moduleJob({ id: "run-1", kind: "module", state: "running", module: info() })]));
    const { props } = page();
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Cancelled. Nothing was written.")).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/run-1")).toBe(true));
    expect(props.onRunActive).toHaveBeenLastCalledWith(false);
    expect(props.onRunActive).toHaveBeenCalledWith(true);
  });

  it("the form changed since the run started", async () => {
    stubBackend(runRoutes([moduleJob({ id: "run-1", kind: "module", state: "running", module: info() })]));
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    await screen.findByRole("button", { name: "Cancel" });
    fireEvent.change(screen.getByLabelText("z_max [m]"), { target: { value: "50" } });
    expect(await screen.findByText("The form has changed since this run started.")).toBeTruthy();
  });

  it("Run with errors: no request, the error summary takes the focus", async () => {
    const { calls } = stubBackend(moduleRoutes());
    page();
    await ready();
    fireEvent.change(screen.getByLabelText("N"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const heading = await screen.findByRole("heading", { name: "1 field needs attention" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(posts(calls, "module")).toHaveLength(0);
  });

  it("Ctrl+Enter (and Cmd+Enter) runs; Enter alone does nothing", async () => {
    const { calls } = stubBackend(runRoutes([moduleJob({ id: "run-1", kind: "module", state: "running", module: info() })]));
    page();
    const n = await ready();
    await screen.findByText(/^About/);
    fireEvent.keyDown(n, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 30));
    expect(posts(calls, "module")).toHaveLength(0);
    fireEvent.keyDown(n, { key: "Enter", metaKey: true });
    await waitFor(() => expect(posts(calls, "module")).toHaveLength(1));
  });

  it("read-only project: Run is hidden, the bar says why, Copy as Python stays", async () => {
    stubBackend(moduleRoutes());
    page({ canSave: false });
    await ready();
    expect(screen.getByText("This project is open read-only; nothing can be written.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy as Python" })).toBeTruthy();
  });
});

describe("Copy as Python", () => {
  it("copies the backend's text for the current values", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    let lastBody: ValuesBody | null = null;
    stubBackend(
      moduleRoutes({
        "POST /api/modules/:id/call": (c) => {
          lastBody = bodyOf(c) as unknown as ValuesBody;
          return json(callText("prior_model_layered", lastBody));
        },
      }),
    );
    page();
    await waitFor(() => expect(runFold().querySelector("pre")?.textContent).toContain("integrate.prior_model_layered("));
    openRunFold();
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect(await screen.findByText("Copied.")).toBeTruthy();
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(text).toBe(callText("prior_model_layered", lastBody as unknown as ValuesBody).python);
    expect(text).toMatch(/^import numpy as np\nimport integrate\nnp\.random\.seed\(\d+\)\nintegrate\.prior_model_layered\(/);
  });

  it("when the clipboard refuses: the Python is selected, focus stays on the button", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("no"))) } });
    stubBackend(moduleRoutes());
    page();
    await waitFor(() => expect(runFold().querySelector("pre")?.textContent).toContain("integrate.prior_model_layered("));
    openRunFold();
    const button = screen.getByRole("button", { name: "Copy as Python" });
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByText(/^The clipboard is not available: the Python is selected, press (Ctrl|Cmd)\+C to copy\.$/)).toBeTruthy();
    await waitFor(() => expect(window.getSelection()?.toString()).toMatch(/^import numpy as np/));
    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole("textbox", { name: /Python/ })).toBeNull();
  });

  it("during a run it copies the run's text", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    stubBackend(
      moduleRoutes({
        "POST /api/jobs": (c) => json(bodyOf(c).kind === "module_preview" ? donePreview("prev-1") : moduleJob({ id: "run-1", kind: "module" })),
        "GET /api/jobs/:id": (c) =>
          c.path.endsWith("run-1")
            ? json(moduleJob({ id: "run-1", kind: "module", module: { module: "prior_model_layered", params: {}, seed: 99, n: 5, call_line: "RUN LINE", python: "RUN PYTHON" } }))
            : json(donePreview("prev-1")),
      }),
    );
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    await waitFor(() => expect(runFold().querySelector("pre")?.textContent).toBe("RUN PYTHON")); // shown = copied
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("RUN PYTHON"));
  });
});

describe("the preview frame (module-form §1)", () => {
  function mockWidth(narrow: boolean) {
    const mql = { matches: narrow, media: "(max-width: 900px)", addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal("matchMedia", vi.fn(() => mql));
  }
  afterEach(() => vi.unstubAllGlobals());

  it("from 900 px: a section with a Preview heading, no Tab stop of its own", async () => {
    mockWidth(false);
    stubBackend(moduleRoutes());
    const { container } = page();
    await ready();
    expect(screen.getByRole("region", { name: "Preview" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Preview", level: 3 })).toBeTruthy();
    expect(container.querySelector(".module-preview summary")).toBeNull();
  });

  it("below 900 px: a details Preview, open by default", async () => {
    mockWidth(true);
    stubBackend(moduleRoutes());
    const { container } = page();
    await ready();
    const details = container.querySelector("details.module-preview") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    expect(details.querySelector("summary")?.textContent).toBe("Preview");
  });
});

describe("keyboard path (module-form §7)", () => {
  it("tab order: generator, preset, Apply, Reset, fields, Advanced, output, Run, Show Python (run), Auto, Update, model, Show Python (preview), Close", async () => {
    stubBackend(moduleRoutes());
    const { container } = page();
    await screen.findByLabelText("Model");
    await screen.findByRole("button", { name: "Run" });
    await screen.findByRole("img", { name: /^Preview: the library figure/ });
    // As in a browser: the content of a closed <details> (other than its summary) is not reachable.
    const inClosed = (el: HTMLElement) => {
      const d = el.closest("details");
      return d !== null && !d.open && el.parentElement !== d;
    };
    const focusable = [...container.querySelectorAll<HTMLElement>("button, input, select, textarea, summary, [tabindex='0']")].filter(
      (el) => !(el as HTMLInputElement).disabled && el.tabIndex >= 0 && !inClosed(el),
    );
    const names = focusable.map((el) => {
      if (el.tagName === "SUMMARY") return el.getAttribute("aria-label") ?? (el.textContent ?? "").split(" ")[0];
      const id = el.id;
      const label = id === "" ? null : container.querySelector(`label[for="${CSS.escape(id)}"]`);
      return label?.textContent ?? el.textContent ?? el.tagName;
    });
    const at = (n: string) => {
      const i = names.indexOf(n);
      expect(i, `${n} in ${names.join(" | ")}`).toBeGreaterThanOrEqual(0);
      return i;
    };
    const order = ["Generator", "Preset", "Apply", "Reset to library defaults", "lay_dist", "N", "Advanced", "output", "Run", "Show Python for the run", "Auto", "Update", "Model", "Show Python for the preview", "Close"];
    const idx = order.map(at);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
    // no focusable thing is hidden: hidden fields are absent, Library default controls are disabled
    expect(names).not.toContain("NLAY_deg");
  });
});
