import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clear, getSelection, setFocus, setRegion, type ExploreSummary, type MapArray } from "../../viz";
import { LlmProvider } from "../../llm/LlmContext";
import { errorResponse, json } from "../testBackend";
import { jobsBackend, percentileText, summary, type Backend } from "../ask/askFakes";
import { mapProps, type MapToolProps } from "../ask/askViz";
import { FOLD_KEYS } from "../ask/folds";
import { ASK_MAP_PURPOSE } from "../ask/mapPurpose";
import DecisionPanel, { NEXT_STEPS } from "./DecisionPanel";
import { estimate, jobStatus, queryResult, regionResult, volumeResult } from "./fakeJobs";
import { pollConfig, type JobStatus } from "./useJobSlot";
import { useRecords } from "./useDecision";

// Canvas and WebGL are not available in jsdom: the viz views are labelled stand-ins; the fetchers and the store are real.
vi.mock("../../viz", async (importOriginal) => (await import("../ask/askViz")).vizStandIns(await importOriginal<typeof import("../../viz")>()));

function Host({ fileSummary = summary, map = null }: { fileSummary?: ExploreSummary; map?: MapArray | null }) {
  const records = useRecords();
  return <DecisionPanel path="post.h5" summary={fileSummary} recordsApi={records} map={map} />;
}
const renderHost = (props: { fileSummary?: ExploreSummary; map?: MapArray | null } = {}) =>
  render(
    <LlmProvider>
      <Host {...props} />
    </LlmProvider>,
  );

/** A subset run's POST (docs/design/inversion-rejection.md §8): soundings 0 and 1 of 5 were not inverted. */
const subsetSummary = {
  ...summary,
  n_not_inverted: 2,
  not_inverted: [[0, 2]],
  not_inverted_truncated: false,
  inverted_source: "provenance",
} as unknown as ExploreSummary;

const hand = () => within(screen.getByRole("region", { name: "Edit the question by hand" }));
const vol = () => within(screen.getByRole("region", { name: "Estimate the volume" }));
const areaPart = () => within(screen.getByRole("region", { name: "Restrict to an area" }));
const run = () => fireEvent.click(screen.getByRole("button", { name: "Run the question" }));
/** The hand-built question these tests were written for (Clay > 5 m). */
function clayQuestion() {
  fireEvent.change(hand().getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
  fireEvent.change(hand().getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "5" } });
}
const answered = async () => {
  const heading = await screen.findByRole("heading", { name: "Answer (from the question built by hand)" });
  await screen.findByText(/map 5 P\(test\)/);
  return heading;
};
/** Ask the Clay question by hand, then choose the coherent area. */
async function coherent() {
  clayQuestion();
  run();
  await answered();
  fireEvent.click(screen.getByRole("radio", { name: /An area where the probability is high enough/ }));
}
const clayBody = {
  kind: "query",
  path: "post.h5",
  query: { constraints: [{ im: 2, classes: [1], thickness_mode: "cumulative", thickness_comparison: ">", thickness_threshold: 5, depth_min: 0, negate: false }] },
};

describe("DecisionPanel (the Ask tab)", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clear();
    pollConfig.ms = 10;
    localStorage.clear();
    localStorage.setItem(FOLD_KEYS.next, "true"); // Next steps open
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    clear();
    pollConfig.ms = 500;
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("is headed Ask, with the question first and Next steps folded under it", async () => {
    localStorage.removeItem(FOLD_KEYS.next);
    jobsBackend();
    renderHost();
    expect(screen.getByRole("region", { name: "Ask" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ask" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Your question" })).toBeTruthy();
    const next = screen.getByText(NEXT_STEPS).closest("details") as HTMLDetailsElement;
    expect(next.open).toBe(false);
    const box = screen.getByRole("textbox", { name: "Your question" });
    expect(box.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await screen.findByText(/AI model: /);
    const heads = within(next).getAllByRole("heading").map((h) => h.textContent);
    expect(heads).toEqual(["Restrict to an area", "Estimate the volume", "Comparison and export", "Edit the question by hand"]);
  });

  it("remembers whether Next steps is open (per browser)", () => {
    localStorage.removeItem(FOLD_KEYS.next);
    jobsBackend();
    const { unmount } = renderHost();
    const next = () => screen.getByText(NEXT_STEPS).closest("details") as HTMLDetailsElement;
    next().open = true;
    fireEvent(next(), new Event("toggle"));
    expect(localStorage.getItem(FOLD_KEYS.next)).toBe("true");
    unmount();
    renderHost();
    expect(next().open).toBe(true);
  });

  describe("edit the question by hand", () => {
    it("shows the classes of a discrete model by name and the question in words", () => {
      jobsBackend();
      renderHost();
      clayQuestion();
      expect(hand().getByRole("group", { name: "Condition 1" })).toBeTruthy();
      expect((hand().getByRole("checkbox", { name: "Clay" }) as HTMLInputElement).checked).toBe(true);
      expect(hand().getByRole("checkbox", { name: "Till" })).toBeTruthy();
      expect(screen.getByText("P(Clay cumulative thickness > 5 m from 0 m)")).toBeTruthy();
      fireEvent.click(hand().getByRole("checkbox", { name: "Till" }));
      fireEvent.change(hand().getByRole("textbox", { name: "to [m]" }), { target: { value: "40" } });
      fireEvent.change(hand().getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "7.5" } });
      expect(screen.getByText("P(Clay or Till cumulative thickness > 7.5 m between 0 and 40 m)")).toBeTruthy();
    });

    it("defaults to resistivity above 200 for more than 10 m, and switches to a value comparison for a continuous model", () => {
      jobsBackend();
      renderHost();
      expect(screen.getByText("P(M1 resistivity > 200 cumulative thickness > 10 m from 0 m)")).toBeTruthy();
      clayQuestion();
      fireEvent.change(hand().getByRole("combobox", { name: "Model" }), { target: { value: "1" } });
      expect(hand().queryByRole("checkbox", { name: "Clay" })).toBeNull();
      fireEvent.change(hand().getByRole("textbox", { name: "Value (model units)" }), { target: { value: "30" } });
      expect(screen.getByText("P(M1 resistivity > 30 cumulative thickness > 5 m from 0 m)")).toBeTruthy();
      fireEvent.change(hand().getByRole("combobox", { name: "Thickness is measured as" }), { target: { value: "first_occurrence" } });
      expect(screen.getByText(/First occurrence is slower: it can take a minute/)).toBeTruthy();
      fireEvent.change(hand().getByRole("combobox", { name: "Thickness is measured as" }), { target: { value: "from_surface" } });
      expect(screen.getByText(/Use this for overburden/)).toBeTruthy();
      expect(screen.queryByText(/First occurrence is slower/)).toBeNull();
      fireEvent.change(hand().getByRole("combobox", { name: "Model value is" }), { target: { value: "<=" } });
      expect(screen.getByText("P(M1 resistivity <= 30 top-layer thickness > 5 m from 0 m)")).toBeTruthy();
    });

    it("marks invalid fields with messages and does not run", () => {
      const { calls } = jobsBackend();
      renderHost();
      clayQuestion();
      fireEvent.change(hand().getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "-3" } });
      fireEvent.click(hand().getByRole("checkbox", { name: "Clay" }));
      expect(screen.getByText("The thickness must be between 0 and 100000 m")).toBeTruthy();
      expect(screen.getByText("Choose at least one class")).toBeTruthy();
      const button = screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    });

    it("adds up to three conditions and removes one", () => {
      jobsBackend();
      renderHost();
      fireEvent.click(screen.getByRole("button", { name: "Add a condition (AND)" }));
      fireEvent.click(screen.getByRole("button", { name: "Add a condition (AND)" }));
      expect(hand().getAllByRole("group", { name: /^Condition \d$/ })).toHaveLength(3);
      expect(screen.queryByRole("button", { name: "Add a condition (AND)" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Remove condition 2" }));
      expect(hand().getAllByRole("group", { name: /^Condition \d$/ })).toHaveLength(2);
    });

    it("runs as the answer above: estimate first, the headline, the map, and the Query JSON replaced by the form's query", async () => {
      const { calls, bodies } = jobsBackend();
      renderHost();
      clayQuestion();
      run();
      await answered();
      const order = calls.map((c) => `${c.method} ${c.path}`);
      expect(order.indexOf("POST /api/jobs/estimate")).toBeLessThan(order.indexOf("POST /api/jobs"));
      expect(bodies("/api/jobs/estimate")[0]).toEqual(clayBody);
      expect(bodies("/api/jobs")[0]).toEqual(clayBody);
      expect(screen.getByText("Mean probability 0.42 · 5 soundings")).toBeTruthy();
      expect(screen.getByText("2 soundings above 0.5, highest 0.90.")).toBeTruthy();
      expect(screen.getByText(/map 5 P\(test\) outline none marker none/)).toBeTruthy();
      expect(screen.getByText("colourbar P(test)")).toBeTruthy();
      const field = screen.getByRole("textbox", { name: "Query JSON (sent to integrate.query)" }) as HTMLTextAreaElement;
      expect(JSON.parse(field.value)).toEqual(clayBody.query);
      // no AI model was asked
      expect(bodies("/api/jobs").some((b) => (b as { kind: string }).kind === "text_query")).toBe(false);
    });

    it("shows a progress bar with 'N of M soundings' and a queued state while polling", async () => {
      const running = (done: number) => jobStatus({ id: "q1", kind: "query", state: "running", progress: { done, total: 5, fraction: done / 5, indeterminate: false } });
      jobsBackend({ scripts: { q1: [jobStatus({ id: "q1", kind: "query", state: "queued" }), ...Array.from({ length: 12 }, () => running(2))] } });
      renderHost();
      clayQuestion();
      run();
      expect(await screen.findByText("Waiting for a free worker...")).toBeTruthy();
      const bar = (await screen.findByRole("progressbar")) as HTMLProgressElement;
      await waitFor(() => expect(bar.value).toBe(2));
      expect(screen.getByText(/Running: probability: 2 of 5 soundings/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    });

    it("asks before a long run and starts it with Run anyway, or not at all", async () => {
      const { calls } = jobsBackend({ estimateSeconds: 120 });
      renderHost();
      clayQuestion();
      run();
      expect(await screen.findByText(/5 soundings, 100 realizations each: this can take under a second to 2 min/)).toBeTruthy();
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/jobs")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Do not run" }));
      expect(screen.queryByRole("button", { name: "Run anyway" })).toBeNull();
      run();
      fireEvent.click(await screen.findByRole("button", { name: "Run anyway" }));
      await answered();
      expect(calls.filter((c) => c.method === "POST" && c.path === "/api/jobs")).toHaveLength(1);
    });

    it.each([
      [409, "This question cannot be run on this file (the posterior or the PRIOR lacks what it needs, the prior model is too large for a query on this machine, or the files changed)"],
      [422, "The question is not valid"],
      [429, "Too many jobs are running or kept: wait for one to finish or cancel one"],
      [503, "The INTEGRATE library is not available"],
      [500, "The backend reported an error"],
    ])("explains a refused estimate (%i) with a constant text", async (status, text) => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => errorResponse(status) } });
      const { container } = renderHost();
      clayQuestion();
      run();
      expect((await screen.findByRole("alert")).textContent).toBe(text);
      expect(container.innerHTML).not.toContain("server text");
    });

    it("shows only 'Jobs are disabled on this server' when the server switched jobs off", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => errorResponse(404) } });
      renderHost();
      clayQuestion();
      run();
      expect(await screen.findByText("Jobs are disabled on this server")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Run the question" })).toBeNull();
      expect(screen.queryByRole("textbox", { name: "Your question" })).toBeNull();
    });

    it("maps a failed job to a constant text, with the library message (ADR-0013)", async () => {
      const detail = "KeyError: '/M3' <i>not</i> in <path>";
      jobsBackend({
        scripts: {
          q1: [jobStatus({ id: "q1", kind: "query", state: "failed", error_code: "timed_out", error: "timed out" })],
          q2: [jobStatus({ id: "q2", kind: "query", state: "failed", error_code: "library_error", error_detail: detail })],
        },
      });
      renderHost();
      clayQuestion();
      run();
      expect((await screen.findByRole("alert")).textContent).toBe("The run took too long and was stopped Change the question and run it again.");
      expect(screen.queryByText("Library message")).toBeNull();
      run();
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("The library could not answer this question Change the question and run it again."));
      const pre = document.getElementById(screen.getByRole("alert").getAttribute("aria-describedby") ?? "") as HTMLElement;
      expect(pre.tagName).toBe("PRE");
      expect(pre.textContent).toBe(detail);
      expect(pre.querySelector("i")).toBeNull();
    });

    it("cancels a running job: DELETE with the JSON content type, then back to the form", async () => {
      const running = jobStatus({ id: "q1", kind: "query", state: "running", progress: { done: 1, total: 5, fraction: 0.2, indeterminate: false } });
      const { calls } = jobsBackend({ scripts: { q1: [running] } });
      renderHost();
      clayQuestion();
      run();
      fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(calls.filter((c) => c.method === "DELETE")).not.toHaveLength(0));
      expect(calls.filter((c) => c.method === "DELETE").every((c) => c.contentType === "application/json" && c.path === "/api/jobs/q1")).toBe(true);
      expect(await screen.findByText("Cancelled. The question's JSON is kept below.")).toBeTruthy();
      expect((screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("deletes a running job when the panel goes away", async () => {
      const running = jobStatus({ id: "q1", kind: "query", state: "running", progress: { done: 1, total: 5, fraction: 0.2, indeterminate: false } });
      const { calls } = jobsBackend({ scripts: { q1: [running] } });
      const { unmount } = renderHost();
      clayQuestion();
      run();
      await screen.findByRole("progressbar");
      unmount();
      await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/q1")).toBe(true));
    });

    it("keeps the question when the result expired (404 on poll)", async () => {
      jobsBackend({ routes: { "GET /api/jobs/:id": () => errorResponse(404) } });
      renderHost();
      clayQuestion();
      fireEvent.click(hand().getByRole("checkbox", { name: "Sand" }));
      run();
      expect((await screen.findByRole("alert")).textContent).toBe("This result expired: run the question again");
      expect((hand().getByRole("checkbox", { name: "Sand" }) as HTMLInputElement).checked).toBe(true);
      expect((screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  describe("the answer map", () => {
    it("gives the map the Ask tool lines (design ask.md §6.5)", async () => {
      mapProps.current = null;
      jobsBackend();
      renderHost();
      clayQuestion();
      run();
      await answered();
      const got = mapProps.current as MapToolProps | null;
      expect(got?.tools).toBeUndefined(); // all four tools
      expect(got?.toolPurpose).toBe(ASK_MAP_PURPOSE);
      expect(ASK_MAP_PURPOSE.lasso).toBe(
        'Lasso: drag a free shape to select a region. The region is counted in the Region panel and offered in Next steps as "My lasso or box".',
      );
      expect(ASK_MAP_PURPOSE.box).toBe("Box: drag a rectangle to select a region (the same region as the lasso: Region panel, Next steps).");
      expect(Object.values(ASK_MAP_PURPOSE).some((t) => /posterior|Decision/.test(t))).toBe(false);
    });
  });

  describe("restrict to an area: the coherent area grown from a sounding clicked on the answer map", () => {
    const regionBodies = (b: Backend) => b.bodies("/api/jobs").filter((x) => (x as { kind: string }).kind === "region");

    it("needs a probability answer first", () => {
      jobsBackend();
      renderHost();
      const option = screen.getByRole("radio", { name: /An area where the probability is high enough/ }) as HTMLInputElement;
      expect(option.disabled).toBe(true);
      expect(areaPart().getByText("Needs a probability answer: ask a probability question first.")).toBeTruthy();
    });

    it("asks for a click, then grows the area by itself from the clicked sounding with the cut-off", async () => {
      const backend = jobsBackend();
      renderHost();
      await coherent();
      expect(screen.getByText("Click a sounding on the answer map: the area grows from there")).toBeTruthy();
      expect(regionBodies(backend)).toHaveLength(0);
      act(() => setFocus(2, 1));
      expect(await screen.findByText(/Coherent area: 3 soundings, 65.5 ha, from sounding #2, probability at least 0.5\. 1 soundings at the edge/)).toBeTruthy();
      expect(regionBodies(backend)).toEqual([{ kind: "region", parent: "q1", p_min: 0.5, seed_index: 2 }]);
      // the outline and the seed on the answer map, the area in the shared selection
      expect(await screen.findByText(/map 5 P\(test\) outline 1 marker 500020,6100020/)).toBeTruthy();
      expect(getSelection().region).toMatchObject({ count: 3, source: "decision" });
      expect(screen.getByRole("region", { name: "Region statistics" })).toBeTruthy();
    });

    it("grows again for a new cut-off and a new click, and sends the maximum area (ha and km2)", async () => {
      const backend = jobsBackend();
      renderHost();
      await coherent();
      act(() => setFocus(2, 1));
      await screen.findByText(/Coherent area: 3 soundings/);
      fireEvent.change(screen.getByRole("slider", { name: "Minimum probability" }), { target: { value: "0.65" } });
      await waitFor(() => expect(regionBodies(backend).at(-1)).toEqual({ kind: "region", parent: "q1", p_min: 0.65, seed_index: 2 }));
      act(() => setFocus(3, 1));
      await waitFor(() => expect(regionBodies(backend).at(-1)).toEqual({ kind: "region", parent: "q1", p_min: 0.65, seed_index: 3 }));
      fireEvent.change(areaPart().getByRole("textbox", { name: "Maximum area (optional)" }), { target: { value: "30" } });
      await waitFor(() => expect(regionBodies(backend).at(-1)).toMatchObject({ seed_index: 3, max_area_m2: 300_000 }));
      fireEvent.change(areaPart().getByRole("combobox", { name: "Unit of the maximum area" }), { target: { value: "km2" } });
      await waitFor(() => expect(regionBodies(backend).at(-1)).toMatchObject({ max_area_m2: 30_000_000 }));
      const n = regionBodies(backend).length;
      fireEvent.change(areaPart().getByRole("textbox", { name: "Maximum area (optional)" }), { target: { value: "-1" } });
      expect(await screen.findByText("The maximum area must be a positive number")).toBeTruthy();
      expect(regionBodies(backend)).toHaveLength(n);
    });

    it("says what to do when the seed cannot be used, or when only the seed is left", async () => {
      jobsBackend({
        scripts: {
          r1: [jobStatus({ id: "r1", kind: "region", state: "failed", error_code: "seed_not_usable", error: "seed is not usable" })],
          r2: [jobStatus({ id: "r2", kind: "region", state: "done", region_result: { ...regionResult, n: 1 } })],
        },
      });
      renderHost();
      await coherent();
      act(() => setFocus(0, 1));
      expect((await screen.findByRole("alert")).textContent).toBe("That sounding cannot be used as a seed (edge of the survey): choose another");
      act(() => setFocus(2, 1));
      expect(await screen.findByText(/No neighbour reaches this probability: lower it or click elsewhere/)).toBeTruthy();
    });

    it("sums the answer's material over the coherent area (from the region job)", async () => {
      const backend = jobsBackend();
      renderHost();
      await coherent();
      expect((vol().getByRole("button", { name: "Compute the volume" }) as HTMLButtonElement).disabled).toBe(true);
      act(() => setFocus(2, 1));
      await screen.findByText(/Coherent area: 3 soundings/);
      expect(screen.getByText("cumulative thickness of Clay from 0 m, summed over the coherent area with P >= 0.5")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      expect(backend.bodies("/api/jobs").at(-1)).toEqual({
        kind: "volume",
        parent: "r1",
        metric: { im: 2, classes: [1], thickness_mode: "cumulative", depth_min: 0 },
        percentiles: [5, 50, 95],
        region: { from_region_job: "r1" },
      });
    });

    it("clears the area when a new answer arrives", async () => {
      jobsBackend();
      renderHost();
      await coherent();
      act(() => setFocus(2, 1));
      await screen.findByText(/map 5 P\(test\) outline 1/);
      run();
      await waitFor(() => expect(screen.getByText(/map 5 P\(test\) outline none/)).toBeTruthy());
      expect(getSelection().region).toBeUndefined();
    });
  });

  describe("estimate the volume", () => {
    it("defaults to the whole survey and resistivity above 300 when no class is coarse; Change what is summed opens the form", () => {
      jobsBackend();
      renderHost();
      expect((screen.getByRole("radio", { name: "The whole survey" }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByText("cumulative thickness of M1 resistivity > 300 from 0 m, summed over the whole survey")).toBeTruthy();
      expect(vol().queryByRole("group", { name: "Material to sum up" })).toBeNull();
      fireEvent.click(vol().getByRole("button", { name: "Change what is summed" }));
      expect(vol().getByRole("group", { name: "Material to sum up" })).toBeTruthy();
      expect(vol().queryByRole("textbox", { name: "Thickness [m]" })).toBeNull(); // no comparison in a volume
      expect(vol().queryByRole("checkbox", { name: /^Not/ })).toBeNull();
    });

    it("defaults to the coarse classes of a discrete model, by name", () => {
      jobsBackend();
      const coarse = {
        ...summary,
        models: summary.models.map((m) => (m.is_discrete ? { ...m, class_ids: [1, 5, 6], class_names: ["Clay", "Coarse sand/Gravel/Stone", "Miocene sand"] } : m)),
      } as ExploreSummary;
      renderHost({ fileSummary: coarse });
      expect(screen.getByText("cumulative thickness of Coarse sand/Gravel/Stone from 0 m, summed over the whole survey")).toBeTruthy();
      fireEvent.click(vol().getByRole("button", { name: "Change what is summed" }));
      expect((vol().getByRole("checkbox", { name: "Coarse sand/Gravel/Stone" }) as HTMLInputElement).checked).toBe(true);
      expect((vol().getByRole("checkbox", { name: "Miocene sand" }) as HTMLInputElement).checked).toBe(false);
    });

    it("computes the volume of the whole survey from the file, with a bar chart and the table", async () => {
      const { bodies } = jobsBackend();
      renderHost();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      const table = await screen.findByRole("table", { name: /Volume in the area/ });
      expect(bodies("/api/jobs").at(-1)).toEqual({
        kind: "volume",
        path: "post.h5",
        metric: { im: 1, value_comparison: ">", value_threshold: 300, thickness_mode: "cumulative", depth_min: 0 },
        percentiles: [5, 50, 95],
        region: { whole: true },
      });
      expect(within(table).getByRole("rowheader", { name: "5th percentile (low)" })).toBeTruthy();
      expect(within(table).getByText("17.6 million m³")).toBeTruthy();
      expect(within(table).getByText("8.69 m")).toBeTruthy();
      expect(within(table).getByText("-")).toBeTruthy();
      expect(screen.getByRole("img", { name: /^Volume, 3 soundings: median 17.6 million m³, 5th to 95th percentile 5.7 million m³ to 19.4 million m³/ })).toBeTruthy();
      expect(screen.getByText(/edge of the survey are excluded by the library/)).toBeTruthy();
      const heading = screen.getByRole("heading", { name: "Volume" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
    });

    it("sums the metric of a percentile answer; the coherent area is not offered", async () => {
      const { bodies } = jobsBackend({ textResult: percentileText });
      renderHost();
      await screen.findByText(/AI model: /);
      fireEvent.change(screen.getByRole("textbox", { name: "Your question" }), { target: { value: "median sand thickness" } });
      fireEvent.click(screen.getByRole("button", { name: "Ask" }));
      await screen.findByText(/P50 thickness: median 12.3 m/);
      expect((screen.getByRole("radio", { name: /An area where the probability is high enough/ }) as HTMLInputElement).disabled).toBe(true);
      expect(screen.getByText("cumulative thickness of Sand between 0 and 30 m, summed over the whole survey")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      // three polled jobs in a row (translate, evaluate, volume): the default 3 s wait is too short on a slow CI runner
      await screen.findByRole("table", { name: /Volume in the area/ }, { timeout: 10_000 });
      expect(bodies("/api/jobs").at(-1)).toMatchObject({ kind: "volume", metric: { im: 2, classes: [2], thickness_mode: "cumulative", depth_min: 0, depth_max: 30 }, region: { whole: true } });
    });

    it("uses the user's lasso: blocked without one, then the file indices of the map points", async () => {
      const { bodies } = jobsBackend();
      const exploreMap = { n: 5, meta: { stride: 2, nTotal: 10 } } as unknown as MapArray;
      renderHost({ map: exploreMap });
      fireEvent.click(screen.getByRole("radio", { name: /My lasso or box/ }));
      expect(screen.getAllByText(/Draw a lasso or a box on the Explore map/).length).toBeGreaterThan(0);
      expect((screen.getByRole("button", { name: "Compute the volume" }) as HTMLButtonElement).disabled).toBe(true);
      act(() => setRegion(new Uint8Array([0, 1, 0, 1, 1]), 3, "lasso"));
      expect(screen.getByText("Your lasso or box: 3 soundings on the map.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      expect(bodies("/api/jobs").at(-1)).toMatchObject({ kind: "volume", path: "post.h5", region: { indices: [2, 6, 8] } });
      act(() => setRegion(new Uint8Array([1, 1, 0, 0, 0]), 2, "decision"));
      expect(screen.getAllByText(/Draw a lasso or a box on the Explore map/).length).toBeGreaterThan(0);
    });
  });

  describe("comparison and export", () => {
    it("adds the volume to the comparison: no question for the whole survey, a chart of every saved result", async () => {
      const { bodies } = jobsBackend();
      renderHost();
      expect(screen.getByText("Compute a volume first, then add it to the comparison.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      expect(screen.getByText(/The comparison lives in this browser tab only/)).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Notes (optional)" }), { target: { value: "first <b>try</b>" } });
      fireEvent.click(screen.getByRole("button", { name: "Add to the comparison" }));
      expect(await screen.findByText("Added to the comparison below.")).toBeTruthy();
      expect(bodies("/api/decision/record")[0]).toEqual({ volume_job: "v1", notes: "first <b>try</b>" });
      const compare = screen.getByRole("table", { name: /Saved results of this session/ });
      const row = within(compare).getAllByRole("row")[1] as HTMLElement;
      expect(within(row).getByText("post.h5")).toBeTruthy();
      expect(within(row).getByText("whole survey, 65.5 ha")).toBeTruthy();
      expect(within(row).getByText("first <b>try</b>")).toBeTruthy();
      expect(row.querySelector("b")).toBeNull();
    });

    it("sends the answer's query job and the region with a coherent-area volume", async () => {
      const { bodies } = jobsBackend();
      renderHost();
      await coherent();
      act(() => setFocus(2, 1));
      await screen.findByText(/Coherent area: 3 soundings/);
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      fireEvent.click(screen.getByRole("button", { name: "Add to the comparison" }));
      await screen.findByText("Added to the comparison below.");
      expect(bodies("/api/decision/record")[0]).toEqual({ volume_job: "v1", notes: "", query_job: "q1", region_job: "r1" });
    });

    it("keeps several records, removes one, and clears all", async () => {
      jobsBackend();
      renderHost();
      for (const n of ["one", "two"]) {
        fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
        await waitFor(() => expect(screen.getByRole("button", { name: "Add to the comparison" })).toBeTruthy());
        fireEvent.change(screen.getByRole("textbox", { name: "Notes (optional)" }), { target: { value: n } });
        fireEvent.click(screen.getByRole("button", { name: "Add to the comparison" }));
        const table = await screen.findByRole("table", { name: /Saved results/ });
        await within(table).findByText(n);
      }
      const compare = () => screen.getByRole("table", { name: /Saved results of this session/ });
      expect(within(compare()).getAllByRole("row")).toHaveLength(3);
      fireEvent.click(screen.getByRole("button", { name: "Remove record 1" }));
      expect(within(compare()).getAllByRole("row")).toHaveLength(2);
      fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
      expect(screen.queryByRole("table", { name: /Saved results/ })).toBeNull();
    });

    it("maps a record error to a constant text", async () => {
      jobsBackend({ routes: { "POST /api/decision/record": () => errorResponse(409) } });
      renderHost();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      fireEvent.click(await screen.findByRole("button", { name: "Add to the comparison" }));
      expect((await screen.findByRole("alert")).textContent).toBe("The results are not finished or do not belong together");
    });

    it("exports the records as JSON and Markdown downloads", async () => {
      jobsBackend();
      renderHost();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      fireEvent.click(await screen.findByRole("button", { name: "Add to the comparison" }));
      await screen.findByRole("table", { name: /Saved results/ });
      const originalCreate = URL.createObjectURL;
      const originalRevoke = URL.revokeObjectURL;
      const blobs: Blob[] = [];
      URL.createObjectURL = (b: Blob | MediaSource) => {
        blobs.push(b as Blob);
        return "blob:test";
      };
      URL.revokeObjectURL = () => undefined;
      const names: string[] = [];
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        names.push(this.download);
      });
      try {
        fireEvent.click(screen.getByRole("button", { name: "Export JSON of record 1" }));
        fireEvent.click(screen.getByRole("button", { name: "Export Markdown of record 1" }));
        fireEvent.click(screen.getByRole("button", { name: "Export JSON" }));
        expect(names).toEqual(["decision-1.json", "decision-1.md", "decision-all.json"]);
        expect(await blobs[1]!.text()).toContain("# Decision record");
      } finally {
        click.mockRestore();
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
      }
    });
  });

  describe("soundings not inverted in this run (inversion-rejection §8)", () => {
    it("draws them as rings on the answer map and says under each result how many the job left out", async () => {
      jobsBackend({
        scripts: {
          q1: [jobStatus({ id: "q1", kind: "query", state: "done", result: { ...queryResult, n_not_inverted: 2 }, question: { constraints: [] } })],
          r1: [jobStatus({ id: "r1", kind: "region", state: "done", region_result: { ...regionResult, n_not_inverted: 1 } })],
          v1: [jobStatus({ id: "v1", kind: "volume", state: "done", volume_result: { ...volumeResult, n_not_inverted: 1 } })],
        },
      });
      renderHost({ fileSummary: subsetSummary });
      await coherent();
      expect(mapProps.current?.notInverted?.count).toBe(2);
      expect(mapProps.current?.notInverted?.postName).toBe("post.h5");
      expect(screen.getByTestId("colourbar-not-inverted").textContent).toBe("2 ring");
      expect(screen.getByText("2 soundings were not inverted in this run and are left out.").className).toContain("hint");
      // P is NaN for them: the headline counts the inverted soundings only (`n` is the file's count).
      expect(screen.getByText("Mean probability 0.42 · 3 soundings")).toBeTruthy();
      expect(screen.getByTestId("region-not-inverted").textContent).toBe("2");

      act(() => setFocus(2, 1));
      await screen.findByText(/Coherent area: 3 soundings/);
      expect(screen.getByText("1 sounding was not inverted in this run and is left out.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      expect(screen.getByText("1 sounding of the region was not inverted in this run and is left out.")).toBeTruthy();
    });

    it("an ordinary posterior: no rings and no left-out sentence", async () => {
      jobsBackend();
      renderHost();
      clayQuestion();
      run();
      await answered();
      expect(mapProps.current?.notInverted ?? null).toBeNull();
      expect(screen.queryByTestId("colourbar-not-inverted")).toBeNull();
      expect(screen.queryByText(/not inverted in this run/)).toBeNull();
    });

    it("says before the run how many soundings the job will leave out", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ ...estimate(120), n_not_inverted: 1200 }) } });
      renderHost({ fileSummary: subsetSummary });
      clayQuestion();
      run();
      await screen.findByRole("button", { name: "Run anyway" });
      expect(screen.getByText("1,200 soundings were not inverted in this run and will be left out.")).toBeTruthy();
    });

    it("shows its own text for a POST with no inverted sounding (409), never the server's", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ detail: "no sounding was inverted in this run" }, 409) } });
      renderHost({ fileSummary: subsetSummary });
      clayQuestion();
      run();
      expect((await screen.findByRole("alert")).textContent).toBe("No sounding of post.h5 was inverted in this run, so there is no posterior to ask.");
    });

    it("shows its own text when the seed was not inverted (409 on the region start)", async () => {
      let queries = 0;
      jobsBackend({
        routes: {
          "POST /api/jobs": (c) => {
            const kind = (JSON.parse(c.body) as { kind: JobStatus["kind"] }).kind;
            if (kind === "region") return json({ detail: "the seed was not inverted in this run" }, 409);
            queries += 1;
            return json(jobStatus({ id: `q${queries}`, kind, state: "queued" }));
          },
          "GET /api/jobs/:id": (c) =>
            json(jobStatus({ id: c.path.split("/").pop() ?? "", kind: "query", state: "done", result: queryResult, question: { constraints: [] } })),
        },
      });
      renderHost({ fileSummary: subsetSummary });
      await coherent();
      act(() => setFocus(0, 1));
      expect((await screen.findByRole("alert")).textContent).toBe(
        "The seed sounding was not inverted in this run: pick a seed among the inverted soundings (not the hollow rings).",
      );
    });
  });

  describe("states of a missing summary", () => {
    it("waits for the summary and explains a file without models", () => {
      jobsBackend();
      const records = { records: [], add: () => undefined, remove: () => undefined, clearAll: () => undefined };
      const { rerender } = render(
        <LlmProvider>
          <DecisionPanel path="post.h5" summary={null} recordsApi={records} />
        </LlmProvider>,
      );
      expect(screen.getByText("Loading the posterior summary...")).toBeTruthy();
      rerender(
        <LlmProvider>
          <DecisionPanel path="post.h5" summary={{ ...summary, models: [] } as ExploreSummary} recordsApi={records} />
        </LlmProvider>,
      );
      expect(screen.getByText(/no posterior statistics for any model/)).toBeTruthy();
    });
  });
});
