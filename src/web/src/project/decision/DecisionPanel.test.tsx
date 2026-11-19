import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arrayResponse } from "../../viz/testUtils";
import { clear, getSelection, setFocus, setRegion, type ExploreSummary, type MapArray, type NotInverted } from "../../viz";
import { stubBackend, errorResponse, json, type Handler, type Recorded } from "../testBackend";
import DecisionPanel from "./DecisionPanel";
import { estimate, jobStatus, maskResponse, pMapResponse, queryResult, recordFor, regionResult, volumeResult } from "./fakeJobs";
import { pollConfig, type JobStatus } from "./useJobSlot";
import { useRecords } from "./useDecision";
import type { TextQueryResult } from "./question";

const llmInfo = { litellm: true, env_keys: [], ollama: true, models: ["anthropic/claude-opus-5-5", "ollama/qwen3.6:latest"], default_model: "ollama/qwen3.6:latest" };
const textResult: TextQueryResult = {
  query_type: "probability",
  interpretation: "Probability that Till is thicker than 8 m in the top 30 m.",
  query: { constraints: [{ im: 2, classes: [3], thickness_mode: "cumulative", thickness_comparison: ">", thickness_threshold: 8, depth_min: 0, depth_max: 30, negate: false }] },
  metric: { im: 2, classes: [3], thickness_mode: "cumulative", depth_min: 0, depth_max: 30 },
  model: "ollama/qwen3.6:latest",
};
import { DECISION_MAP_PURPOSE } from "./mapPurpose";

/** The tool props the map stand-in last received. */
type MapToolProps = { toolPurpose?: Readonly<Record<string, string>>; tools?: readonly string[]; notInverted?: NotInverted | null };
const mapProps: { current: MapToolProps | null } = { current: null };

// Canvas and WebGL are not available in jsdom: the viz views are labelled stand-ins; the fetchers and the store are real.
vi.mock("../../viz", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../viz")>();
  return {
    ...actual,
    MapView: ({
      map,
      outline,
      marker,
      toolPurpose,
      tools,
      notInverted,
    }: {
      map: { n: number; meta: { label: string } };
      outline?: { rings: number[][][] } | null;
      marker?: { x: number; y: number } | null;
      toolPurpose?: Readonly<Record<string, string>>;
      tools?: readonly string[];
      notInverted?: NotInverted | null;
    }) => {
      mapProps.current = { toolPurpose, tools, notInverted };
      return (
        <div role="img" aria-label="map of probability">{`map ${map.n} ${map.meta.label} outline ${outline ? outline.rings.length : "none"} marker ${marker ? `${marker.x},${marker.y}` : "none"}`}</div>
      );
    },
    Colorbar: ({ meta, notInverted }: { meta: { label: string }; notInverted?: { count: number; swatch: string } | null }) => (
      <div>
        {`colourbar ${meta.label}`}
        {notInverted != null && <span data-testid="colourbar-not-inverted">{`${notInverted.count} ${notInverted.swatch}`}</span>}
      </div>
    ),
    RegionPanel: ({ map, notInverted }: { map: { n: number }; notInverted?: NotInverted | null }) => (
      <div role="region" aria-label="Region statistics">
        {`region panel ${map.n}`}
        {notInverted != null && <span data-testid="region-not-inverted">{notInverted.count}</span>}
      </div>
    ),
  };
});

const base = { depth: { z: null, source: "none" as const } };
const summary = {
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

function Host({ onRecords, fileSummary = summary, map = null }: { onRecords?: (n: number) => void; fileSummary?: ExploreSummary; map?: MapArray | null }) {
  const records = useRecords();
  onRecords?.(records.records.length);
  return <DecisionPanel path="post.h5" summary={fileSummary} recordsApi={records} map={map} />;
}

/** A subset run's POST (docs/design/inversion-rejection.md §8): soundings 0 and 1 of 5 were not inverted. */
const subsetSummary = {
  ...summary,
  n_not_inverted: 2,
  not_inverted: [[0, 2]],
  not_inverted_truncated: false,
  inverted_source: "provenance",
} as unknown as ExploreSummary;

interface Backend {
  calls: Recorded[];
  bodies: (path: string, method?: string) => unknown[];
}

/** A fake job server: statuses are scripted per job id; each submitted job gets the next id of its kind. */
function jobsBackend(opts: {
  estimateSeconds?: number;
  scripts?: Record<string, JobStatus[]>;
  textResult?: TextQueryResult;
  routes?: Record<string, Handler>;
} = {}): Backend {
  const ids: Record<string, number> = {};
  const polled: Record<string, number> = {};
  const script = (id: string, kind: JobStatus["kind"]): JobStatus[] => {
    if (opts.scripts?.[id]) return opts.scripts[id] ?? [];
    const result =
      kind === "query"
        ? { result: queryResult }
        : kind === "region"
          ? { region_result: regionResult }
          : kind === "text_query"
            ? { text_query_result: opts.textResult ?? textResult }
            : { volume_result: volumeResult };
    return [jobStatus({ id, kind, state: "done", progress: { done: 5, total: 5, fraction: 1, indeterminate: false }, ...result })];
  };
  const { calls } = stubBackend({
    "POST /api/jobs/estimate": () => json(estimate(opts.estimateSeconds ?? 3)),
    "POST /api/jobs": (c) => {
      const kind = (JSON.parse(c.body) as { kind: JobStatus["kind"] }).kind;
      ids[kind] = (ids[kind] ?? 0) + 1;
      const id = `${kind[0]}${ids[kind]}`;
      return json(jobStatus({ id, kind, state: "queued" }));
    },
    "GET /api/jobs/:id": (c) => {
      const id = c.path.split("/").pop() ?? "";
      const kind: JobStatus["kind"] = id.startsWith("q") ? "query" : id.startsWith("r") ? "region" : id.startsWith("t") ? "text_query" : "volume";
      const steps = script(id, kind);
      const n = polled[id] ?? 0;
      polled[id] = n + 1;
      return json(steps[Math.min(n, steps.length - 1)]);
    },
    "DELETE /api/jobs/:id": () => json({ id: "x", kind: "query" }),
    "GET /api/decision/llm": () => json(llmInfo),
    "GET /api/jobs/:id/map": () => pMapResponse(),
    "GET /api/jobs/:id/region": () => maskResponse([0, 1, 1, 1, 0]),
    "GET /api/jobs/:id/polygon": () => json({ rings: [[[500000, 6100000], [500040, 6100000], [500040, 6100040], [500000, 6100000]]], n_vertices: 4, simplify_tolerance_m: 0 }),
    "POST /api/decision/record": (c) => {
      const b = JSON.parse(c.body) as { notes: string };
      return json(recordFor("P(Clay cumulative thickness > 5 m from 0 m)", b.notes));
    },
    ...opts.routes,
  });
  return { calls, bodies: (path, method = "POST") => calls.filter((c) => c.path === path && c.method === method).map((c) => JSON.parse(c.body || "null")) };
}

const run = () => fireEvent.click(screen.getByRole("button", { name: "Run the question" }));
/** The fields of step 1 (step 2 has fields with the same names). */
const s1 = () => within(screen.getByRole("region", { name: "Step 1: area" }));
const s2 = () => within(screen.getByRole("region", { name: "Step 2: volume" }));
/** Step 1: the probability area, with the question these tests were written for (Clay > 5 m). */
function coherent() {
  fireEvent.click(screen.getByRole("radio", { name: /An area where a probability is high enough/ }));
  fireEvent.change(s1().getByRole("combobox", { name: "Model" }), { target: { value: "2" } });
  fireEvent.change(s1().getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "5" } });
}
const done = async () => {
  const step = await screen.findByRole("heading", { name: "Probability map" });
  await screen.findByText(/map 5 P\(test\)/); // the region step appears with the map
  return step;
};

describe("DecisionPanel", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clear();
    pollConfig.ms = 10;
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    clear();
    pollConfig.ms = 500;
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  describe("question form", () => {
    it("shows the classes of a discrete model by name and the question in words", () => {
      jobsBackend();
      render(<Host />);
      coherent();
      expect(s1().getByRole("group", { name: "Condition 1" })).toBeTruthy();
      expect(s1().getByRole("checkbox", { name: "Clay" })).toBeTruthy();
      expect(s1().getByRole("checkbox", { name: "Till" })).toBeTruthy();
      expect((s1().getByRole("checkbox", { name: "Clay" }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByText("P(Clay cumulative thickness > 5 m from 0 m)")).toBeTruthy();

      fireEvent.click(s1().getByRole("checkbox", { name: "Till" }));
      fireEvent.change(s1().getByRole("textbox", { name: "to [m]" }), { target: { value: "40" } });
      fireEvent.change(s1().getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "7.5" } });
      expect(screen.getByText("P(Clay or Till cumulative thickness > 7.5 m between 0 and 40 m)")).toBeTruthy();
    });

    it("switches to a value comparison for a continuous model and notes that first occurrence is slow", () => {
      jobsBackend();
      render(<Host />);
      coherent();
      fireEvent.change(s1().getByRole("combobox", { name: "Model" }), { target: { value: "1" } });
      expect(s1().queryByRole("checkbox", { name: "Clay" })).toBeNull();
      expect(s1().getByRole("combobox", { name: "Model value is" })).toBeTruthy();
      fireEvent.change(s1().getByRole("textbox", { name: "Value (model units)" }), { target: { value: "30" } });
      expect(screen.getByText("P(M1 resistivity > 30 cumulative thickness > 5 m from 0 m)")).toBeTruthy();

      expect(screen.queryByText(/First occurrence is slower/)).toBeNull();
      fireEvent.change(s1().getByRole("combobox", { name: "Thickness is measured as" }), { target: { value: "first_occurrence" } });
      expect(screen.getByText(/First occurrence is slower: it can take a minute/)).toBeTruthy();
    });

    it("marks invalid fields with messages and does not run", () => {
      const { calls } = jobsBackend();
      render(<Host />);
      coherent();
      fireEvent.change(s1().getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "-3" } });
      fireEvent.change(s1().getByRole("textbox", { name: "Depth from [m]" }), { target: { value: "50" } });
      fireEvent.change(s1().getByRole("textbox", { name: "to [m]" }), { target: { value: "10" } });
      fireEvent.click(s1().getByRole("checkbox", { name: "Clay" }));

      expect(screen.getByText("The thickness must be between 0 and 100000 m")).toBeTruthy();
      expect(screen.getByText("The bottom depth must not be above the top depth")).toBeTruthy();
      expect(screen.getByText("Choose at least one class")).toBeTruthy();
      expect(s1().getByRole("textbox", { name: "Thickness [m]" }).getAttribute("aria-invalid")).toBe("true");
      const button = screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(calls).toHaveLength(0);
    });

    it("adds up to three conditions and removes one", () => {
      jobsBackend();
      render(<Host />);
      coherent();
      expect(screen.queryByRole("button", { name: /Remove condition/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Add a condition (AND)" }));
      fireEvent.click(screen.getByRole("button", { name: "Add a condition (AND)" }));
      expect(s1().getAllByRole("group", { name: /^Condition \d$/ })).toHaveLength(3);
      expect(screen.queryByRole("button", { name: "Add a condition (AND)" })).toBeNull();
      expect(screen.getByText(/ AND .* AND /)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Remove condition 2" }));
      expect(s1().getAllByRole("group", { name: /^Condition \d$/ })).toHaveLength(2);
    });
  });

  describe("estimate and run", () => {
    it("estimates first, runs a cheap question at once and shows the probability map", async () => {
      const { calls, bodies } = jobsBackend({
        scripts: {
          q1: [
            jobStatus({ id: "q1", kind: "query", state: "running", progress: { done: 2, total: 5, fraction: 0.4, indeterminate: false } }),
            jobStatus({ id: "q1", kind: "query", state: "done", result: queryResult, progress: { done: 5, total: 5, fraction: 1, indeterminate: false } }),
          ],
        },
      });
      render(<Host />);
      coherent();
      run();

      const heading = await screen.findByRole("heading", { name: "Probability map" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      const order = calls.map((c) => `${c.method} ${c.path}`);
      expect(order.indexOf("POST /api/jobs/estimate")).toBeLessThan(order.indexOf("POST /api/jobs"));
      const expected = {
        kind: "query",
        path: "post.h5",
        query: { constraints: [{ im: 2, classes: [1], thickness_mode: "cumulative", thickness_comparison: ">", thickness_threshold: 5, depth_min: 0, negate: false }] },
      };
      expect(bodies("/api/jobs/estimate")[0]).toEqual(expected);
      expect(bodies("/api/jobs")[0]).toEqual(expected);
      expect(await screen.findByText(/map 5 P\(test\) outline none marker none/)).toBeTruthy();
      expect(screen.getByText(/mean probability 0.42, 2 of 5 soundings above 0.5, highest 0.9/)).toBeTruthy();
      expect(screen.getByText("colourbar P(test)")).toBeTruthy();
      expect(screen.getByRole("region", { name: "Region statistics" })).toBeTruthy();
    });

    it("shows a progress bar with 'N of M soundings' and a queued state while polling", async () => {
      const running = (done: number) =>
        jobStatus({ id: "q1", kind: "query", state: "running", progress: { done, total: 5, fraction: done / 5, indeterminate: false } });
      jobsBackend({
        scripts: {
          q1: [jobStatus({ id: "q1", kind: "query", state: "queued" }), running(2), running(2), running(2), running(2), running(2), running(2), running(2), running(2), running(2), running(2), running(2)],
        },
      });
      render(<Host />);
      coherent();
      run();
      expect(await screen.findByText("Waiting for a free worker...")).toBeTruthy();
      const bar = (await screen.findByRole("progressbar")) as HTMLProgressElement;
      expect(bar.max).toBe(5);
      await waitFor(() => expect(bar.value).toBe(2));
      expect(screen.getByText(/Running: probability: 2 of 5 soundings/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    });

    it("asks before a long run and starts it with Run anyway", async () => {
      const { calls } = jobsBackend({ estimateSeconds: 120 });
      render(<Host />);
      coherent();
      run();
      expect(await screen.findByText(/5 soundings, 100 realizations each: this can take under a second to 2 min/)).toBeTruthy();
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/jobs")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Run anyway" }));
      await done();
      expect(calls.filter((c) => c.method === "POST" && c.path === "/api/jobs")).toHaveLength(1);
    });

    it("gives the map the Decision tool lines, not the Explore region summary ones", async () => {
      mapProps.current = null;
      jobsBackend();
      render(<Host />);
      coherent();
      run();
      await done();
      const got = mapProps.current as MapToolProps | null; // read after the render, not narrowed by the reset above
      expect(got?.tools).toBeUndefined(); // all four tools, as before
      expect(got?.toolPurpose).toBe(DECISION_MAP_PURPOSE);
      expect(DECISION_MAP_PURPOSE.lasso).toBe(
        'Lasso: drag a free shape to select a region. The region is counted in the Region panel, ticked on top of the section and offered in Decision as "My lasso or box".',
      );
      expect(DECISION_MAP_PURPOSE.box).toBe(
        "Box: drag a rectangle to select a region (the same region as the lasso: Region panel, section ticks, Decision).",
      );
      expect(Object.values(DECISION_MAP_PURPOSE).some((t) => /posterior/i.test(t))).toBe(false);
    });

    it("can decline a long run", async () => {
      const { calls } = jobsBackend({ estimateSeconds: 120 });
      render(<Host />);
      coherent();
      run();
      fireEvent.click(await screen.findByRole("button", { name: "Do not run" }));
      expect(screen.queryByRole("button", { name: "Run anyway" })).toBeNull();
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/jobs")).toBe(false);
    });

    it.each([
      [409, "This question cannot be run on this file (the posterior or the PRIOR lacks what it needs, the prior model is too large for a query on this machine, or the files changed)"],
      [422, "The question is not valid"],
      [429, "Too many jobs are running or kept: wait for one to finish or cancel one"],
      [503, "The INTEGRATE library is not available"],
      [500, "The backend reported an error"],
    ])("explains a refused estimate (%i) with a constant text", async (status, text) => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => errorResponse(status) } });
      const { container } = render(<Host />);
      coherent();
      run();
      expect((await screen.findByRole("alert")).textContent).toBe(text);
      expect(container.innerHTML).not.toContain("server text");
    });

    it("shows only 'Jobs are disabled on this server' when the server switched jobs off", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => errorResponse(404) } });
      render(<Host />);
      coherent();
      run();
      expect(await screen.findByText("Jobs are disabled on this server")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Run the question" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Condition 1" })).toBeNull();
    });

    it("maps a failed job to a constant text for each error code", async () => {
      jobsBackend({
        scripts: {
          q1: [jobStatus({ id: "q1", kind: "query", state: "failed", error_code: "timed_out", error: "timed out" })],
          q2: [jobStatus({ id: "q2", kind: "query", state: "failed", error_code: "out_of_memory", error: "out of memory" })],
        },
      });
      render(<Host />);
      coherent();
      run();
      expect((await screen.findByRole("alert")).textContent).toBe("The run took too long and was stopped Change the question and run it again.");
      expect(screen.queryByText("Library message")).toBeNull();
      run();
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toBe("The run needed more memory than this machine allows Change the question and run it again."),
      );
    });

    it("shows the library message of a failed job under the constant headline (ADR-0013)", async () => {
      const detail = "KeyError: '/M3' <i>not</i> in <path>";
      jobsBackend({ scripts: { q1: [jobStatus({ id: "q1", kind: "query", state: "failed", error_code: "library_error", error_detail: detail })] } });
      render(<Host />);
      coherent();
      run();
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe("The library could not answer this question Change the question and run it again.");
      const pre = document.getElementById(alert.getAttribute("aria-describedby") ?? "") as HTMLElement;
      expect(pre.tagName).toBe("PRE");
      expect(pre.textContent).toBe(detail);
      expect(pre.querySelector("i")).toBeNull();
      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
      expect(await screen.findByText("Copied.")).toBeTruthy();
      expect(writeText).toHaveBeenCalledWith(detail);
      // a new run clears it
      run();
      await waitFor(() => expect(screen.queryByText("Library message")).toBeNull());
    });

    it("cancels a running job: DELETE with the JSON content type, then back to the form", async () => {
      const running = jobStatus({ id: "q1", kind: "query", state: "running", progress: { done: 1, total: 5, fraction: 0.2, indeterminate: false } });
      const { calls } = jobsBackend({ scripts: { q1: [running] } });
      render(<Host />);
      coherent();
      run();
      fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(calls.filter((c) => c.method === "DELETE")).not.toHaveLength(0));
      expect(calls.filter((c) => c.method === "DELETE").every((c) => c.contentType === "application/json" && c.path === "/api/jobs/q1")).toBe(true);
      expect((await screen.findByRole("alert")).textContent).toContain("The run was cancelled");
      expect((screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("deletes a running job when the panel goes away", async () => {
      const running = jobStatus({ id: "q1", kind: "query", state: "running", progress: { done: 1, total: 5, fraction: 0.2, indeterminate: false } });
      const { calls } = jobsBackend({ scripts: { q1: [running] } });
      const { unmount } = render(<Host />);
      coherent();
      run();
      await screen.findByRole("progressbar");
      unmount();
      await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/q1")).toBe(true));
    });

    it("goes back to the question, keeping the form, when the result expired (404 on poll)", async () => {
      jobsBackend({ routes: { "GET /api/jobs/:id": () => errorResponse(404) } });
      render(<Host />);
      coherent();
      fireEvent.click(s1().getByRole("checkbox", { name: "Sand" }));
      run();
      expect((await screen.findByRole("alert")).textContent).toBe("This result expired: run the question again");
      expect((s1().getByRole("checkbox", { name: "Sand" }) as HTMLInputElement).checked).toBe(true);
      expect((screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  describe("step 1: coherent area grown from the clicked sounding", () => {
    async function withMap() {
      const backend = jobsBackend();
      render(<Host />);
      coherent();
      run();
      await done();
      return backend;
    }
    const regionBodies = (b: Backend) => b.bodies("/api/jobs").filter((x) => (x as { kind: string }).kind === "region");

    it("asks for a click, then grows the area by itself from the clicked sounding with the cut-off", async () => {
      const backend = await withMap();
      expect(screen.getByText("Click a sounding on the map: the area grows from there")).toBeTruthy();
      expect(regionBodies(backend)).toHaveLength(0);
      act(() => setFocus(2, 1));
      expect(await screen.findByText(/Coherent area: 3 soundings, 65.5 ha, from sounding #2, probability at least 0.5\. 1 soundings at the edge/)).toBeTruthy();
      expect(regionBodies(backend)).toEqual([{ kind: "region", parent: "q1", p_min: 0.5, seed_index: 2 }]);
      // the outline and the seed on the map, the area in the shared selection
      expect(await screen.findByText(/map 5 P\(test\) outline 1 marker 500020,6100020/)).toBeTruthy();
      expect(getSelection().region).toMatchObject({ count: 3, source: "decision" });
    });

    it("grows again for a new cut-off and a new click, and sends the maximum area (ha and km2)", async () => {
      const backend = await withMap();
      act(() => setFocus(2, 1));
      await screen.findByText(/Coherent area: 3 soundings/);
      fireEvent.change(screen.getByRole("slider", { name: "Minimum probability" }), { target: { value: "0.65" } });
      await waitFor(() => expect(regionBodies(backend).at(-1)).toEqual({ kind: "region", parent: "q1", p_min: 0.65, seed_index: 2 }));
      act(() => setFocus(3, 1));
      await waitFor(() => expect(regionBodies(backend).at(-1)).toEqual({ kind: "region", parent: "q1", p_min: 0.65, seed_index: 3 }));
      fireEvent.change(s1().getByRole("textbox", { name: "Maximum area (optional)" }), { target: { value: "30" } });
      await waitFor(() => expect(regionBodies(backend).at(-1)).toMatchObject({ seed_index: 3, max_area_m2: 300_000 }));
      fireEvent.change(s1().getByRole("combobox", { name: "Unit of the maximum area" }), { target: { value: "km2" } });
      await waitFor(() => expect(regionBodies(backend).at(-1)).toMatchObject({ max_area_m2: 30_000_000 }));
      const n = regionBodies(backend).length;
      fireEvent.change(s1().getByRole("textbox", { name: "Maximum area (optional)" }), { target: { value: "-1" } });
      expect(await screen.findByText("The maximum area must be a positive number")).toBeTruthy();
      expect(regionBodies(backend)).toHaveLength(n);
    });

    it("says what to do when the seed cannot be used", async () => {
      jobsBackend({
        scripts: { r1: [jobStatus({ id: "r1", kind: "region", state: "failed", error_code: "seed_not_usable", error: "seed is not usable" })] },
      });
      render(<Host />);
      coherent();
      run();
      await done();
      act(() => setFocus(0, 1));
      expect((await screen.findByRole("alert")).textContent).toBe("That sounding cannot be used as a seed (edge of the survey): choose another");
    });

    it("tells the user to lower the cut-off when only the seed is left", async () => {
      jobsBackend({ scripts: { r1: [jobStatus({ id: "r1", kind: "region", state: "done", region_result: { ...regionResult, n: 1 } })] } });
      render(<Host />);
      coherent();
      run();
      await done();
      act(() => setFocus(2, 1));
      expect(await screen.findByText(/No neighbour reaches this probability: lower it or click elsewhere/)).toBeTruthy();
    });

    it("sums the volume over the coherent area (from the region job)", async () => {
      const backend = await withMap();
      expect((s2().getByRole("button", { name: "Compute the volume" }) as HTMLButtonElement).disabled).toBe(true);
      act(() => setFocus(2, 1));
      await screen.findByText(/Coherent area: 3 soundings/);
      expect(screen.getByText("cumulative thickness of M1 resistivity > 300 from 0 m, summed over the coherent area with P >= 0.5")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      expect(backend.bodies("/api/jobs").at(-1)).toEqual({
        kind: "volume",
        parent: "r1",
        metric: { im: 1, value_comparison: ">", value_threshold: 300, thickness_mode: "cumulative", depth_min: 0 },
        percentiles: [5, 50, 95],
        region: { from_region_job: "r1" },
      });
    });
  });

  describe("step 2: the volume", () => {
    it("defaults to the whole survey and resistivity above 300 when no class is coarse", () => {
      jobsBackend();
      render(<Host />);
      expect((screen.getByRole("radio", { name: "The whole survey" }) as HTMLInputElement).checked).toBe(true);
      expect(screen.queryByRole("button", { name: "Run the question" })).toBeNull();
      expect(s2().getByRole("group", { name: "Material to sum up" })).toBeTruthy();
      expect(s2().queryByRole("textbox", { name: "Thickness [m]" })).toBeNull(); // no comparison in a volume
      expect(s2().queryByRole("checkbox", { name: /^Not/ })).toBeNull();
      expect(screen.getByText("cumulative thickness of M1 resistivity > 300 from 0 m, summed over the whole survey")).toBeTruthy();
    });

    it("defaults to the coarse classes of a discrete model, by name", () => {
      jobsBackend();
      const coarse = {
        ...summary,
        models: summary.models.map((m) => (m.is_discrete ? { ...m, class_ids: [1, 5, 6], class_names: ["Clay", "Coarse sand/Gravel/Stone", "Miocene sand"] } : m)),
      } as ExploreSummary;
      render(<Host fileSummary={coarse} />);
      expect((s2().getByRole("checkbox", { name: "Coarse sand/Gravel/Stone" }) as HTMLInputElement).checked).toBe(true);
      expect((s2().getByRole("checkbox", { name: "Miocene sand" }) as HTMLInputElement).checked).toBe(false);
      expect(screen.getByText("cumulative thickness of Coarse sand/Gravel/Stone from 0 m, summed over the whole survey")).toBeTruthy();
    });

    it("the step 1 question defaults to resistivity above 200 for more than 10 m", () => {
      jobsBackend();
      render(<Host />);
      fireEvent.click(screen.getByRole("radio", { name: /An area where a probability is high enough/ }));
      expect(screen.getByText("P(M1 resistivity > 200 cumulative thickness > 10 m from 0 m)")).toBeTruthy();
    });

    it("computes the volume of the whole survey from the file, with a bar chart and the table", async () => {
      const { bodies } = jobsBackend();
      render(<Host />);
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      const table = await screen.findByRole("table", { name: /Volume in the area/ });
      expect(bodies("/api/jobs").at(-1)).toEqual({
        kind: "volume",
        path: "post.h5",
        metric: { im: 1, value_comparison: ">", value_threshold: 300, thickness_mode: "cumulative", depth_min: 0 },
        percentiles: [5, 50, 95],
        region: { whole: true },
      });
      expect(bodies("/api/jobs").some((b) => (b as { kind: string }).kind === "query")).toBe(false);
      expect(within(table).getByRole("rowheader", { name: "5th percentile (low)" })).toBeTruthy();
      expect(within(table).getByText("17.6 million m³")).toBeTruthy();
      expect(within(table).getByText("8.69 m")).toBeTruthy();
      expect(within(table).getByText("-")).toBeTruthy(); // null mean thickness
      expect(screen.getByRole("img", { name: /^Volume, 3 soundings: median 17.6 million m³, 5th to 95th percentile 5.7 million m³ to 19.4 million m³/ })).toBeTruthy();
      expect(screen.getByText(/Bar: the median \(50th percentile\)/)).toBeTruthy();
      expect(screen.getByText(/edge of the survey are excluded by the library/)).toBeTruthy();
      const heading = screen.getByRole("heading", { name: "Volume" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
    });

    it("uses the user's lasso: blocked without one, then the file indices of the map points", async () => {
      const { bodies } = jobsBackend();
      const exploreMap = { n: 5, meta: { stride: 2, nTotal: 10 } } as unknown as MapArray;
      render(<Host map={exploreMap} />);
      fireEvent.click(screen.getByRole("radio", { name: /My lasso or box/ }));
      expect(screen.getAllByText(/Draw a lasso or a box on the Explore map/).length).toBeGreaterThan(0);
      expect((screen.getByRole("button", { name: "Compute the volume" }) as HTMLButtonElement).disabled).toBe(true);
      act(() => setRegion(new Uint8Array([0, 1, 0, 1, 1]), 3, "lasso"));
      expect(screen.getByText("Your lasso or box: 3 soundings on the map.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      expect(bodies("/api/jobs").at(-1)).toMatchObject({ kind: "volume", path: "post.h5", region: { indices: [2, 6, 8] } });
      // the coherent area is never taken for a lasso
      act(() => setRegion(new Uint8Array([1, 1, 0, 0, 0]), 2, "decision"));
      expect(screen.getAllByText(/Draw a lasso or a box on the Explore map/).length).toBeGreaterThan(0);
    });

    it("adds the volume to the comparison: no question for the whole survey, a chart of every saved result", async () => {
      const { bodies } = jobsBackend();
      render(<Host />);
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
      expect(within(row).getByText("cumulative thickness of M1 resistivity > 300 from 0 m")).toBeTruthy();
      expect(within(row).getByText("5.7 million m³ / 17.6 million m³ / 19.4 million m³")).toBeTruthy();
      expect(within(row).getByText("first <b>try</b>")).toBeTruthy(); // text, not markup
      expect(row.querySelector("b")).toBeNull();
      expect(screen.getByRole("img", { name: "Volumes of 1 saved results, median with the 5th to 95th percentile" })).toBeTruthy();
    });

    it("sends the question and the region with a coherent-area volume", async () => {
      const { bodies } = jobsBackend();
      render(<Host />);
      coherent();
      run();
      await done();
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
      render(<Host />);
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
      expect(within(compare()).queryByText("one")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
      expect(screen.queryByRole("table", { name: /Saved results/ })).toBeNull();
    });

    it("maps a record error to a constant text", async () => {
      jobsBackend({ routes: { "POST /api/decision/record": () => errorResponse(409) } });
      render(<Host />);
      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      fireEvent.click(await screen.findByRole("button", { name: "Add to the comparison" }));
      expect((await screen.findByRole("alert")).textContent).toBe("The results are not finished or do not belong together");
    });

    it("exports the records as JSON and Markdown downloads", async () => {
      jobsBackend();
      render(<Host />);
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
        const json1 = JSON.parse(await blobs[0]!.text()) as { provenance: { post_file: string } };
        expect(json1.provenance.post_file).toBe("post.h5");
        expect(await blobs[1]!.text()).toContain("# Decision record");
        expect(Array.isArray(JSON.parse(await blobs[2]!.text()))).toBe(false); // one record: the object itself
      } finally {
        click.mockRestore();
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
      }
    });
  });

  describe("soundings not inverted in this run (inversion-rejection §8)", () => {
    it("draws them as rings on the P map and says under each result how many the job left out", async () => {
      jobsBackend({
        scripts: {
          q1: [jobStatus({ id: "q1", kind: "query", state: "done", result: { ...queryResult, n_not_inverted: 2 } })],
          r1: [jobStatus({ id: "r1", kind: "region", state: "done", region_result: { ...regionResult, n_not_inverted: 1 } })],
          v1: [jobStatus({ id: "v1", kind: "volume", state: "done", volume_result: { ...volumeResult, n_not_inverted: 1 } })],
        },
      });
      render(<Host fileSummary={subsetSummary} />);
      coherent();
      run();
      await done();
      expect(mapProps.current?.notInverted?.count).toBe(2);
      expect(mapProps.current?.notInverted?.postName).toBe("post.h5");
      expect(screen.getByTestId("colourbar-not-inverted").textContent).toBe("2 ring");
      expect(screen.getByTestId("region-not-inverted").textContent).toBe("2");
      expect(screen.getByText("2 soundings were not inverted in this run and are left out.").className).toContain("hint");
      // P is NaN for them: the summary counts the inverted soundings only (`n` is the file's count).
      expect(screen.getByText(/2 of 3 soundings above 0\.5/)).toBeTruthy();

      act(() => setFocus(2, 1));
      await screen.findByText(/Coherent area: 3 soundings/);
      expect(screen.getByText("1 sounding was not inverted in this run and is left out.")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Compute the volume" }));
      await screen.findByRole("table", { name: /Volume in the area/ });
      expect(screen.getByText("1 sounding of the region was not inverted in this run and is left out.")).toBeTruthy();
    });

    it("an ordinary posterior: no rings and no left-out sentence", async () => {
      jobsBackend();
      render(<Host />);
      coherent();
      run();
      await done();
      expect(mapProps.current?.notInverted ?? null).toBeNull();
      expect(screen.queryByTestId("colourbar-not-inverted")).toBeNull();
      expect(screen.queryByText(/not inverted in this run/)).toBeNull();
    });

    it("says before the run how many soundings the job will leave out", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ ...estimate(120), n_not_inverted: 1200 }) } });
      render(<Host fileSummary={subsetSummary} />);
      coherent();
      run();
      await screen.findByRole("button", { name: "Run anyway" });
      expect(screen.getByText("1,200 soundings were not inverted in this run and will be left out.")).toBeTruthy();
    });

    it("shows its own text for a POST with no inverted sounding (409), never the server's", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ detail: "no sounding was inverted in this run" }, 409) } });
      render(<Host fileSummary={subsetSummary} />);
      coherent();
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
        },
      });
      render(<Host fileSummary={subsetSummary} />);
      coherent();
      run();
      await done();
      act(() => setFocus(0, 1));
      expect((await screen.findByRole("alert")).textContent).toBe(
        "The seed sounding was not inverted in this run: pick a seed among the inverted soundings (not the hollow rings).",
      );
    });
  });

  describe("questions in words (LLM, the library's query_from_text)", () => {
    const openWords = (name: RegExp) => fireEvent.click(screen.getByText(name));

    it("fills the step 1 question from the LLM's answer and shows what it understood", async () => {
      const { bodies } = jobsBackend();
      render(<Host />);
      coherent();
      openWords(/Write the question in words/);
      await s1().findByText(/This model runs on your Ollama server/);
      expect((s1().getByRole("combobox", { name: "LLM model" }) as HTMLInputElement).value).toBe("ollama/qwen3.6:latest");
      await s1().findByText(/This model runs on your Ollama server/);
      fireEvent.change(s1().getByRole("textbox", { name: "Your question" }), { target: { value: "till thicker than 8 m in the top 30 m" } });
      fireEvent.click(s1().getByRole("button", { name: "Translate into the form" }));
      expect(await screen.findByText("Probability that Till is thicker than 8 m in the top 30 m.")).toBeTruthy();
      expect(screen.getByText("The form below is filled in: check it before you run it.")).toBeTruthy();
      expect(screen.getByText("P(Till cumulative thickness > 8 m between 0 and 30 m)")).toBeTruthy();
      expect(bodies("/api/jobs").find((b) => (b as { kind: string }).kind === "text_query")).toEqual({
        kind: "text_query",
        path: "post.h5",
        text: "till thicker than 8 m in the top 30 m",
        model: "ollama/qwen3.6:latest",
      });
      // nothing ran: the user checks the form, then runs it
      expect(bodies("/api/jobs").some((b) => (b as { kind: string }).kind === "query")).toBe(false);
    });

    it("sends a typed key with the one request only, and says where the text goes", async () => {
      const { bodies } = jobsBackend();
      render(<Host />);
      openWords(/Write the material in words/);
      await s2().findByText(/This model runs on your Ollama server/);
      fireEvent.change(s2().getByRole("combobox", { name: "LLM model" }), { target: { value: "anthropic/claude-opus-5-5" } });
      expect(screen.getByText(/are sent to anthropic\. A key typed here is sent with this request only and never saved\./)).toBeTruthy();
      const key = s2().getByLabelText("API key (optional)") as HTMLInputElement;
      expect(key.type).toBe("password");
      fireEvent.change(key, { target: { value: "sk-ant-test" } });
      fireEvent.change(s2().getByRole("textbox", { name: "What to sum up" }), { target: { value: "till" } });
      fireEvent.click(s2().getByRole("button", { name: "Translate into the form" }));
      await screen.findByText("The form below is filled in: check it before you run it.");
      expect(bodies("/api/jobs").at(-1)).toMatchObject({ kind: "text_query", model: "anthropic/claude-opus-5-5", api_key: "sk-ant-test" });
      // step 2 takes the material: Till, the cumulative thickness in 0-30 m
      expect((s2().getByRole("checkbox", { name: "Till" }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByText("cumulative thickness of Till between 0 and 30 m, summed over the whole survey")).toBeTruthy();
      try {
        expect(JSON.stringify(window.localStorage)).not.toContain("sk-ant-test");
      } catch {
        // no storage in this test
      }
    });

    it("says why an answer cannot fill the form, and leaves the form as it was", async () => {
      jobsBackend({ textResult: { ...textResult, query: { constraints: [{ ...textResult.query!.constraints[0]!, im: 9 }] } } });
      render(<Host />);
      coherent();
      openWords(/Write the question in words/);
      await s1().findByText(/This model runs on your Ollama server/);
      fireEvent.change(s1().getByRole("textbox", { name: "Your question" }), { target: { value: "something" } });
      fireEvent.click(s1().getByRole("button", { name: "Translate into the form" }));
      expect(await screen.findByText("The answer uses model M9, which has no posterior statistics in this file.")).toBeTruthy();
      expect(screen.getByText("P(Clay cumulative thickness > 5 m from 0 m)")).toBeTruthy();
    });

    it("asks for a probability when step 1 gets a thickness distribution", async () => {
      jobsBackend({ textResult: { ...textResult, query_type: "percentile", query: null } });
      render(<Host />);
      coherent();
      openWords(/Write the question in words/);
      await s1().findByText(/This model runs on your Ollama server/);
      fireEvent.change(s1().getByRole("textbox", { name: "Your question" }), { target: { value: "till" } });
      fireEvent.click(s1().getByRole("button", { name: "Translate into the form" }));
      expect(await screen.findByText(/answered with a thickness distribution, not a probability/)).toBeTruthy();
    });

    it("shows the library's message when the translation failed", async () => {
      jobsBackend({ scripts: { t1: [jobStatus({ id: "t1", kind: "text_query", state: "failed", error_code: "library_error", error_detail: "AnswerNotUsable: the answer is not a valid query" })] } });
      render(<Host />);
      openWords(/Write the material in words/);
      await s2().findByText(/This model runs on your Ollama server/);
      fireEvent.change(s2().getByRole("textbox", { name: "What to sum up" }), { target: { value: "x" } });
      fireEvent.click(s2().getByRole("button", { name: "Translate into the form" }));
      expect((await screen.findByRole("alert")).textContent).toContain("The LLM could not turn this into a question the app can run");
      expect(screen.getByText("AnswerNotUsable: the answer is not a valid query")).toBeTruthy();
    });

    it("is hidden when the server cannot say, and explains a missing LiteLLM", async () => {
      jobsBackend({ routes: { "GET /api/decision/llm": () => errorResponse(404) } });
      const { unmount } = render(<Host />);
      await waitFor(() => expect(screen.queryByText(/in words \(LLM\)/)).toBeNull());
      unmount();
      jobsBackend({ routes: { "GET /api/decision/llm": () => json({ ...llmInfo, litellm: false }) } });
      render(<Host />);
      expect(await screen.findByText(/Questions in words need the LiteLLM package on the server/)).toBeTruthy();
    });
  });

  describe("states of a missing summary", () => {
    it("waits for the summary and explains a file without models", () => {
      jobsBackend();
      const { rerender } = render(<DecisionPanel path="post.h5" summary={null} recordsApi={{ records: [], add: () => undefined, remove: () => undefined, clearAll: () => undefined }} />);
      expect(screen.getByText("Loading the posterior summary...")).toBeTruthy();
      rerender(
        <DecisionPanel
          path="post.h5"
          summary={{ ...summary, models: [] } as ExploreSummary}
          recordsApi={{ records: [], add: () => undefined, remove: () => undefined, clearAll: () => undefined }}
        />,
      );
      expect(screen.getByText(/no posterior statistics for any model/)).toBeTruthy();
    });
  });
});

void arrayResponse;
