// The Run inversion page (docs/design/inversion-rejection.md): inputs and facts, the data types table with the
// temperature switch, the soundings chooser, the backend line, the no-forward-data notice, the preview table and
// figures, and the run bar's inversion texts.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollConfig } from "../../project/decision/useJobSlot";
import { json, stubBackend, type Handler, type Recorded } from "../../project/testBackend";
import { clear, getSelection } from "../../viz";
import { bodyOf, moduleJob } from "../testModules";
import { timing } from "../useModuleRequests";
import { previewTiming } from "../usePreview";
import InversionPage, { type InversionPageProps } from "./InversionPage";
import { FILES, dataType, inversionInputs, inversionPreview, inversionRoutes } from "./testInversion";
import type { InversionInputs } from "./context";

const saved = { poll: pollConfig.ms, check: timing.checkMs, preview: previewTiming.ms };
beforeEach(() => {
  pollConfig.ms = 5;
  timing.checkMs = 5;
  previewTiming.ms = 20;
  clear();
});
afterEach(() => {
  pollConfig.ms = saved.poll;
  timing.checkMs = saved.check;
  previewTiming.ms = saved.preview;
  clear();
});

function page(over: Partial<InversionPageProps> = {}) {
  const props: InversionPageProps = {
    open: true,
    request: { seq: 1, data: null, prior: null, selection: null },
    files: FILES,
    canSave: true,
    libraryAvailable: true,
    onClose: vi.fn(),
    onWritten: vi.fn(),
    onOpenFile: vi.fn(),
    onRunActive: vi.fn(),
    ...over,
  };
  return { props, ...render(<InversionPage {...props} />) };
}

function backend(inputs: (data: string, prior: string | null) => InversionInputs = () => inversionInputs(), over: Record<string, Handler> = {}) {
  return stubBackend(inversionRoutes(inputs, over));
}

const calls = (all: Recorded[]) => all.filter((c) => c.method === "POST" && c.path === "/api/modules/integrate_rejection/call").map((c) => bodyOf(c).params as Record<string, unknown>);
const lastCall = (all: Recorded[]) => calls(all).at(-1) ?? {};
const table = () => screen.findByRole("table", { name: /^Data types in DATA\.h5/ });

describe("inputs", () => {
  it("opens on its heading with the newest DATA and PRIOR; the facts of both drive the table", async () => {
    const { calls: all } = backend();
    page();
    const heading = await screen.findByRole("heading", { level: 2, name: "Run inversion integrate.integrate_rejection" });
    expect(document.activeElement).toBe(heading);
    await table();
    expect((screen.getByLabelText("f_data_h5") as HTMLSelectElement).value).toBe("DATA.h5");
    expect((screen.getByLabelText("f_prior_h5") as HTMLSelectElement).value).toBe("PRIOR.h5");
    const facts = all.find((c) => c.path === "/api/inversion/inputs" && c.query.get("prior") === "PRIOR.h5");
    expect(facts?.query.get("data")).toBe("DATA.h5");
    await waitFor(() => expect(lastCall(all)).toMatchObject({ f_data_h5: "DATA.h5", f_prior_h5: "PRIOR.h5", id_use: [1, 2], autoT: 1 }));
  });

  it("opened from a PRIOR file view: that PRIOR", async () => {
    backend();
    page({ request: { seq: 1, data: null, prior: "PRIOR_old.h5", selection: null } });
    await table();
    expect((screen.getByLabelText(/^f_prior_h5/) as HTMLSelectElement).value).toBe("PRIOR_old.h5");
  });

  it("marks PRIOR files without forward-modelled data", async () => {
    backend((_d, prior) => (prior === "PRIOR_old.h5" ? inversionInputs({ prior, prior_data_keys: [], forward: "no_forward_data" }) : inversionInputs()));
    page();
    const select = (await screen.findByLabelText("f_prior_h5")) as HTMLSelectElement;
    await waitFor(() => expect([...select.options].map((o) => o.text)).toEqual(["PRIOR.h5", "PRIOR_old.h5 (no forward data)"]));
  });

  it("a PRIOR without forward-modelled data: the notice replaces the form, focus on it, no run and no preview", async () => {
    const { calls: all } = backend((_d, prior) => (prior === "PRIOR_old.h5" ? inversionInputs({ prior, prior_data_keys: [], forward: "no_forward_data", default_id_use: [] }) : inversionInputs()));
    page();
    await table();
    fireEvent.change(screen.getByLabelText("f_prior_h5"), { target: { value: "PRIOR_old.h5" } });
    const notice = await screen.findByRole("heading", { name: "This PRIOR has no forward-modelled data" });
    await waitFor(() => expect(document.activeElement).toBe(notice));
    expect(screen.getByText(/^PRIOR_old\.h5 holds prior models/)).toBeTruthy();
    expect(screen.queryByRole("table", { name: /^Data types/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.queryByLabelText("nr")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose another PRIOR" }));
    expect(document.activeElement).toBe(screen.getByLabelText(/^f_prior_h5/));
    const previews = all.filter((c) => c.path === "/api/jobs" && bodyOf(c).kind === "module_preview" && (bodyOf(c).params as Record<string, unknown>).f_prior_h5 === "PRIOR_old.h5");
    expect(previews).toHaveLength(0);
  });
});

describe("the data types table (§2.1, §2.2)", () => {
  it("two types: rows with noise, values and PRIOR match; one temperature by default (no columns)", async () => {
    backend();
    page();
    const t = await table();
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Use", "Data type", "Noise", "Values", "PRIOR match"]);
    expect(within(t).getByRole("checkbox", { name: "Use /D1 TDEM" })).toBeTruthy();
    expect(within(t).getByText("/D1, 6 values ✓")).toBeTruthy();
    const sw = screen.getByRole("switch", { name: "Separate temperature per data type" }) as HTMLInputElement;
    expect(sw.checked).toBe(false);
    expect(sw.getAttribute("aria-controls")).toBe(t.id);
    expect(document.getElementById(sw.getAttribute("aria-describedby") ?? "")?.textContent).toMatch(/^One temperature for all data types/);
  });

  it("the switch shows the per-row columns; a fixed row sends the lists in id_use order", async () => {
    const { calls: all } = backend();
    page();
    await table();
    fireEvent.click(screen.getByRole("switch", { name: "Separate temperature per data type" }));
    expect(await screen.findByRole("table", { name: "Data types in DATA.h5 (temperature per data type)" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Temperature for /D2"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("T_base for /D2"), { target: { value: "9" } });
    expect((screen.getByLabelText("T_base for /D1") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/T_base = 9: noise std × 3\./)).toBeTruthy();
    await waitFor(() => expect(lastCall(all)).toMatchObject({ per_type_T: true, autoT_types: [1, 0], T_base_types: [1, 9] }));
    expect(lastCall(all)).not.toHaveProperty("autoT");
    // switch off again: one temperature; the row values come back when it is on again
    fireEvent.click(screen.getByRole("switch", { name: "Separate temperature per data type" }));
    await waitFor(() => expect(lastCall(all)).toMatchObject({ per_type_T: false, autoT: 1 }));
    fireEvent.click(screen.getByRole("switch", { name: "Separate temperature per data type" }));
    expect((screen.getByLabelText("T_base for /D2") as HTMLInputElement).value).toBe("9");
  });

  it("a row error shows in its cell and blocks Run with the summary", async () => {
    backend();
    page();
    await table();
    fireEvent.click(screen.getByRole("switch", { name: "Separate temperature per data type" }));
    fireEvent.change(screen.getByLabelText("Temperature for /D2"), { target: { value: "0" } });
    const input = screen.getByLabelText("T_base for /D2");
    fireEvent.change(input, { target: { value: "-1" } });
    fireEvent.blur(input);
    expect(await screen.findByText("Must be greater than 0.")).toBeTruthy();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const link = await screen.findByRole("button", { name: "T_base_types: Value 2: Must be greater than 0." });
    fireEvent.click(link);
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("one type: no switch, Temperature and T_base sent as scalars", async () => {
    const { calls: all } = backend(() => inversionInputs({ data_types: [dataType({ id: 1 })] }));
    page();
    const t = await table();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toContain("Temperature");
    fireEvent.change(screen.getByLabelText("Temperature for /D1"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("T_base for /D1"), { target: { value: "9" } });
    await waitFor(() => expect(lastCall(all)).toMatchObject({ autoT: 0, T_base: 9, id_use: [1] }));
    // no Auto anywhere: T_N_above and T_P_acc_level do not apply
    fireEvent.click(screen.getByText(/^More options/));
    expect(await screen.findByLabelText("seed")).toBeTruthy();
    expect(screen.queryByLabelText("T_N_above")).toBeNull();
    fireEvent.change(screen.getByLabelText("Temperature for /D1"), { target: { value: "1" } });
    expect(await screen.findByLabelText("T_N_above")).toBeTruthy();
  });

  it("a type that cannot be used: unchecked, disabled, the reason describes it; none checked is an error", async () => {
    const { calls: all } = backend(() => inversionInputs({ data_types: [dataType({ id: 1 }), dataType({ id: 2, usable: false, prior_values: 3, reason: "PRIOR /D2 has 3 values, DATA /D2 has 1." })] }));
    page();
    await table();
    const off = screen.getByRole("checkbox", { name: "Use /D2 Type 2" }) as HTMLInputElement;
    expect(off.checked).toBe(false);
    expect(off.disabled).toBe(true);
    expect(off.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent)).toContain("PRIOR /D2 has 3 values, DATA /D2 has 1.");
    await waitFor(() => expect(lastCall(all)).toMatchObject({ id_use: [1] }));
    const use = screen.getByRole("checkbox", { name: "Use /D1 TDEM" });
    fireEvent.click(use);
    fireEvent.blur(use);
    expect(await screen.findByText("Choose at least one.")).toBeTruthy();
  });
});

describe("soundings (§4)", () => {
  it("All by default; Region needs a region; an index range sends ip_range and says how many", async () => {
    const { calls: all } = backend();
    page();
    await table();
    expect((screen.getByLabelText("All soundings (24)") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Region on the map") as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("first"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("last"), { target: { value: "9" } });
    expect((screen.getByLabelText("Index range") as HTMLInputElement).checked).toBe(true);
    expect(await screen.findByText(/^Only these 10 soundings are inverted\. The file still has all 24;/)).toBeTruthy();
    await waitFor(() => expect(lastCall(all)).toMatchObject({ ip_range: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }));
    const last = screen.getByLabelText("last");
    fireEvent.change(last, { target: { value: "30" } });
    fireEvent.blur(last);
    expect(await screen.findByText("last: Must be less than 24.")).toBeTruthy();
    expect(last.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("compute (§3)", () => {
  it("numpy: the backend line, Repeatable (one core) and Ncpu under More options", async () => {
    backend();
    page();
    await table();
    expect(screen.getByText("Backend: numpy (jax not installed), 8 cores")).toBeTruthy();
    fireEvent.click(screen.getByText(/^More options/));
    const rep = await screen.findByLabelText("Repeatable (one core, slower)");
    expect(screen.getByLabelText("Ncpu")).toBeTruthy();
    expect(screen.queryByLabelText("Nbatch")).toBeNull();
    fireEvent.click(rep);
    expect(await screen.findByText("Backend: numpy (jax not installed), one core")).toBeTruthy();
    expect(screen.queryByLabelText("Ncpu")).toBeNull();
    expect(await screen.findByText(/^Repeatable: seed [\d,]+, numpy, one core\.$/)).toBeTruthy();
  });

  it("jax: no numpy fields, the jax line and Nbatch", async () => {
    const { calls: all } = backend(() => inversionInputs({ backend: "jax", jax_installed: true }));
    page();
    await table();
    expect(screen.getByText("Backend: jax")).toBeTruthy();
    fireEvent.click(screen.getByText(/^More options/));
    expect(await screen.findByText("jax runs are repeatable with the seed; Repeatable (one core) applies to numpy only.")).toBeTruthy();
    expect(screen.queryByLabelText("Repeatable (one core, slower)")).toBeNull();
    expect(screen.queryByLabelText("Ncpu")).toBeNull();
    expect(screen.getByLabelText("Nbatch")).toBeTruthy();
    await waitFor(() => expect(lastCall(all)).toMatchObject({ repeatable: false, use_N_best: 0 }));
    expect(lastCall(all)).not.toHaveProperty("Ncpu");
  });

  it("a preset with Ncpu says it is not used with jax", async () => {
    backend(() => inversionInputs({ backend: "jax" }));
    page();
    await table();
    fireEvent.change(screen.getByLabelText("Preset"), { target: { value: "esbjerg" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText('Applied "Esbjerg": 1 value changed (Ncpu is not used with jax).')).toBeTruthy();
  });
});

describe("preview (§5)", () => {
  it("a table of the preview soundings; a row sets the shared focus; the figures of the shown sounding", async () => {
    const { calls: all } = backend();
    page();
    const t = await screen.findByRole("table", { name: "Preview soundings" });
    expect(within(t).getAllByRole("row")).toHaveLength(6);
    expect(within(t).getByRole("columnheader", { name: "N_UNIQUE of 1,000" })).toBeTruthy();
    const preview = all.find((c) => c.path === "/api/jobs" && bodyOf(c).kind === "module_preview");
    expect(bodyOf(preview as Recorded)).toMatchObject({ module: "integrate_rejection" });
    await waitFor(() => expect(all.some((c) => c.path.endsWith("/preview-figure") && c.query.get("figure") === "data_fit" && c.query.get("sounding") === "0")).toBe(true));
    fireEvent.click(within(t).getByRole("button", { name: "Show sounding 12" }));
    expect(getSelection()).toMatchObject({ focus: 12, line: 2 });
    fireEvent.click(screen.getByRole("tab", { name: "Posterior model" }));
    await waitFor(() =>
      expect(all.some((c) => c.path.endsWith("/preview-figure") && c.query.get("figure") === "post_stats" && c.query.get("sounding") === "12" && c.query.get("model") === "1")).toBe(true),
    );
    expect(screen.getByText("Preview: 5 of 24 soundings, not the run.")).toBeTruthy();
    // ADR-0016 (inversion §5): both functions named, the exact preview calls folded, no Copy as Python in the preview.
    const caption = document.querySelector(".module-caption") as HTMLElement;
    expect(caption.querySelector(".python-fold-label")?.textContent).toBe("Library calls: integrate.integrate_rejection, integrate.integrate_plot.plot_data_prior_post");
    const fold = caption.querySelector("details.python-fold") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.getAttribute("aria-label")).toBe("Show Python for the preview");
    expect(fold.querySelector("pre")?.textContent).toContain("integrate.integrate_rejection(..., f_post_h5=<temp>)\n");
    expect(fold.querySelector("button")).toBeNull();
  });

  it("a slow preview turns Auto off and says so", async () => {
    const slow = inversionPreview("prev-1");
    if (slow.preview_result) slow.preview_result.library_seconds = 9.2;
    backend(undefined, { "POST /api/jobs": () => json(slow), "GET /api/jobs/:id": () => json(slow) });
    page();
    expect(await screen.findByText("Auto preview turned off: the last preview took 9 s.")).toBeTruthy();
    expect((screen.getByLabelText("Auto") as HTMLInputElement).checked).toBe(false);
  });
});

describe("run (§6)", () => {
  it("the estimate in soundings, the phase texts, the done text with the fallback note", async () => {
    let polls = 0;
    const running = (phase: "initializing" | "sampling", done: number) =>
      moduleJob({
        id: "run-1",
        kind: "module",
        state: "running",
        module: { module: "integrate_rejection", params: {}, seed: 1, n: 24, call_line: "x", python: "y", backend: "numpy", parallel: true, ncpu: 8, notes: [] },
        progress: { done, total: 24, fraction: done / 24, indeterminate: phase === "initializing", phase, unit: "soundings" },
      });
    backend(undefined, {
      "POST /api/jobs": (c) => json(bodyOf(c).kind === "module_preview" ? inversionPreview("prev-1") : running("initializing", 0)),
      "GET /api/jobs/:id": (c) => {
        if (!c.path.endsWith("run-1")) return json(inversionPreview("prev-1"));
        polls += 1;
        if (polls < 4) return json(running("initializing", 0));
        if (polls < 8) return json(running("sampling", 8));
        return json(
          moduleJob({
            id: "run-1",
            kind: "module",
            state: "done",
            module: { module: "integrate_rejection", params: {}, seed: 1, n: 24, call_line: "x", python: "y" },
            module_result: { path: "POST_PRIOR_Nu3000_aT1.h5", file_bytes: 2e5, seconds: 2, renamed: false, models: [], fallback_soundings: 3, n_soundings: 24, n_inverted: 24, nr: 1000 },
          }),
        );
      },
    });
    const { props } = page();
    await table();
    expect(await screen.findByText(/^About 2–6 s with numpy on 8 cores/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findByText("Loading the prior data (3,000 × 7)...")).toBeTruthy();
    expect(await screen.findByText("Sampling: 8 of 24 soundings")).toBeTruthy();
    expect(screen.getByText("Progress updates once per core (8 steps).")).toBeTruthy();
    expect(await screen.findByText("Wrote POST_PRIOR_Nu3000_aT1.h5 (0.2 MB, 2 s). 3 soundings fell back to random prior samples (library warning).")).toBeTruthy();
    expect(props.onWritten).toHaveBeenCalledWith("POST_PRIOR_Nu3000_aT1.h5");
    fireEvent.click(screen.getByRole("button", { name: "Open POST_PRIOR_Nu3000_aT1.h5" }));
    expect(props.onOpenFile).toHaveBeenCalledWith("POST_PRIOR_Nu3000_aT1.h5");
  });

  it("the correlation note from the server's call text; read-only: no Run", async () => {
    const note = "Parallel numpy runs share random numbers between cores: each sounding's posterior is right, but sums over many soundings (such as region volumes) look more certain than they are. Repeatable (one core) avoids this.";
    backend(undefined, {
      "POST /api/modules/:id/call": (c) => json({ ...inversionRoutes()["POST /api/modules/:id/call"], valid: true, errors: [], output: "P.h5", output_taken: false, free_output: "P.h5", params: bodyOf(c).params, seed: 1, call_line: "line", python: "py", notes: [note] }),
    });
    page({ canSave: false });
    expect(await screen.findByText(note)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.getByText("This project is open read-only; nothing can be written.")).toBeTruthy();
  });
});
