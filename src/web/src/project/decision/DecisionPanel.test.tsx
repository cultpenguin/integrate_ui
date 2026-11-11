import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arrayResponse } from "../../viz/testUtils";
import { clear, getSelection, setFocus, setRegion, type ExploreSummary, type NotInverted } from "../../viz";
import { stubBackend, errorResponse, json, type Handler, type Recorded } from "../testBackend";
import DecisionPanel from "./DecisionPanel";
import { estimate, jobStatus, maskResponse, pMapResponse, queryResult, recordFor, regionResult, volumeResult } from "./fakeJobs";
import { pollConfig, type JobStatus } from "./useJobSlot";
import { useRecords } from "./useDecision";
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

function Host({ onRecords, fileSummary = summary }: { onRecords?: (n: number) => void; fileSummary?: ExploreSummary }) {
  const records = useRecords();
  onRecords?.(records.records.length);
  return <DecisionPanel path="post.h5" summary={fileSummary} recordsApi={records} />;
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
  routes?: Record<string, Handler>;
} = {}): Backend {
  const ids: Record<string, number> = {};
  const polled: Record<string, number> = {};
  const script = (id: string, kind: JobStatus["kind"]): JobStatus[] => {
    if (opts.scripts?.[id]) return opts.scripts[id] ?? [];
    const result =
      kind === "query" ? { result: queryResult } : kind === "region" ? { region_result: regionResult } : { volume_result: volumeResult };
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
      const kind: JobStatus["kind"] = id.startsWith("q") ? "query" : id.startsWith("r") ? "region" : "volume";
      const steps = script(id, kind);
      const n = polled[id] ?? 0;
      polled[id] = n + 1;
      return json(steps[Math.min(n, steps.length - 1)]);
    },
    "DELETE /api/jobs/:id": () => json({ id: "x", kind: "query" }),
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
const done = async () => {
  const step = await screen.findByRole("region", { name: "Probability map" });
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
      expect(screen.getByRole("group", { name: "Condition 1" })).toBeTruthy();
      expect(screen.getByRole("checkbox", { name: "Clay" })).toBeTruthy();
      expect(screen.getByRole("checkbox", { name: "Till" })).toBeTruthy();
      expect((screen.getByRole("checkbox", { name: "Clay" }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByText("P(Clay cumulative thickness > 5 m from 0 m)")).toBeTruthy();

      fireEvent.click(screen.getByRole("checkbox", { name: "Till" }));
      fireEvent.change(screen.getByRole("textbox", { name: "to [m]" }), { target: { value: "40" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "7.5" } });
      expect(screen.getByText("P(Clay or Till cumulative thickness > 7.5 m between 0 and 40 m)")).toBeTruthy();
    });

    it("switches to a value comparison for a continuous model and notes that first occurrence is slow", () => {
      jobsBackend();
      render(<Host />);
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: "1" } });
      expect(screen.queryByRole("checkbox", { name: "Clay" })).toBeNull();
      expect(screen.getByRole("combobox", { name: "Model value is" })).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Value (model units)" }), { target: { value: "30" } });
      expect(screen.getByText("P(M1 resistivity < 30 cumulative thickness > 5 m from 0 m)")).toBeTruthy();

      expect(screen.queryByText(/First occurrence is slower/)).toBeNull();
      fireEvent.change(screen.getByRole("combobox", { name: "Thickness is measured as" }), { target: { value: "first_occurrence" } });
      expect(screen.getByText(/First occurrence is slower: it can take a minute/)).toBeTruthy();
    });

    it("marks invalid fields with messages and does not run", () => {
      const { calls } = jobsBackend();
      render(<Host />);
      fireEvent.change(screen.getByRole("textbox", { name: "Thickness [m]" }), { target: { value: "-3" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Depth from [m]" }), { target: { value: "50" } });
      fireEvent.change(screen.getByRole("textbox", { name: "to [m]" }), { target: { value: "10" } });
      fireEvent.click(screen.getByRole("checkbox", { name: "Clay" }));

      expect(screen.getByText("The thickness must be between 0 and 100000 m")).toBeTruthy();
      expect(screen.getByText("The bottom depth must not be above the top depth")).toBeTruthy();
      expect(screen.getByText("Choose at least one class")).toBeTruthy();
      expect(screen.getByRole("textbox", { name: "Thickness [m]" }).getAttribute("aria-invalid")).toBe("true");
      const button = screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(calls).toHaveLength(0);
    });

    it("adds up to three conditions and removes one", () => {
      jobsBackend();
      render(<Host />);
      expect(screen.queryByRole("button", { name: /Remove condition/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Add a condition (AND)" }));
      fireEvent.click(screen.getByRole("button", { name: "Add a condition (AND)" }));
      expect(screen.getAllByRole("group", { name: /^Condition \d$/ })).toHaveLength(3);
      expect(screen.queryByRole("button", { name: "Add a condition (AND)" })).toBeNull();
      expect(screen.getByText(/ AND .* AND /)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Remove condition 2" }));
      expect(screen.getAllByRole("group", { name: /^Condition \d$/ })).toHaveLength(2);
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
      run();
      await done();
      const got = mapProps.current as MapToolProps | null; // read after the render, not narrowed by the reset above
      expect(got?.tools).toBeUndefined(); // all four tools, as before
      expect(got?.toolPurpose).toBe(DECISION_MAP_PURPOSE);
      expect(DECISION_MAP_PURPOSE.lasso).toBe(
        'Lasso: drag a free shape to select a region. The region is counted in the Region panel, ticked on top of the section and offered in Decision as "My lasso or box region".',
      );
      expect(DECISION_MAP_PURPOSE.box).toBe(
        "Box: drag a rectangle to select a region (the same region as the lasso: Region panel, section ticks, Decision).",
      );
      expect(Object.values(DECISION_MAP_PURPOSE).some((t) => /posterior/i.test(t))).toBe(false);
    });

    it("can decline a long run", async () => {
      const { calls } = jobsBackend({ estimateSeconds: 120 });
      render(<Host />);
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
      run();
      expect((await screen.findByRole("alert")).textContent).toBe(text);
      expect(container.innerHTML).not.toContain("server text");
    });

    it("shows only 'Jobs are disabled on this server' when the server switched jobs off", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => errorResponse(404) } });
      render(<Host />);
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
      run();
      await screen.findByRole("progressbar");
      unmount();
      await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/q1")).toBe(true));
    });

    it("goes back to the question, keeping the form, when the result expired (404 on poll)", async () => {
      jobsBackend({ routes: { "GET /api/jobs/:id": () => errorResponse(404) } });
      render(<Host />);
      fireEvent.click(screen.getByRole("checkbox", { name: "Sand" }));
      run();
      expect((await screen.findByRole("alert")).textContent).toBe("This result expired: run the question again");
      expect((screen.getByRole("checkbox", { name: "Sand" }) as HTMLInputElement).checked).toBe(true);
      expect((screen.getByRole("button", { name: "Run the question" }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  describe("region", () => {
    async function withMap() {
      const backend = jobsBackend();
      render(<Host />);
      run();
      await done();
      return backend;
    }

    it("needs a seed: the clicked sounding, or the highest probability", async () => {
      await withMap();
      const find = screen.getByRole("button", { name: "Find the coherent area" }) as HTMLButtonElement;
      expect(find.disabled).toBe(true);
      expect(screen.getByText(/Click a sounding on the map to use it as the seed/)).toBeTruthy();
      fireEvent.click(screen.getByRole("radio", { name: "The sounding of highest probability" }));
      expect(find.disabled).toBe(false);
    });

    it("sends the clicked sounding, the cut-off and the maximum area (ha and km2) and shows the area and the seed", async () => {
      const { bodies } = await withMap();
      act(() => setFocus(2, 1));
      expect(screen.getByRole("radio", { name: "The clicked sounding (#2)" })).toBeTruthy();
      fireEvent.change(screen.getByRole("slider", { name: "Minimum probability (cut-off)" }), { target: { value: "0.65" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Maximum area (optional)" }), { target: { value: "30" } });
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));

      expect(await screen.findByText(/Coherent area: 3 soundings, 65.5 ha, seed sounding #2, cut-off 0.5\. 1 soundings at the edge/)).toBeTruthy();
      expect(bodies("/api/jobs").at(-1)).toEqual({ kind: "region", parent: "q1", p_min: 0.65, seed_index: 2, max_area_m2: 300_000 });

      fireEvent.change(screen.getByRole("combobox", { name: "Unit of the maximum area" }), { target: { value: "km2" } });
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      await waitFor(() => expect(bodies("/api/jobs").at(-1)).toEqual({ kind: "region", parent: "q1", p_min: 0.65, seed_index: 2, max_area_m2: 30_000_000 }));
    });

    it("puts the area in the selection store and draws the outline and the seed on the map", async () => {
      await withMap();
      fireEvent.click(screen.getByRole("radio", { name: "The sounding of highest probability" }));
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      expect(await screen.findByText(/map 5 P\(test\) outline 1 marker 500020,6100020/)).toBeTruthy();
      expect(getSelection().region).toMatchObject({ count: 3, source: "decision" });
      const heading = screen.getByRole("heading", { name: "Region" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
    });

    it("says what to do when the seed cannot be used", async () => {
      jobsBackend({
        scripts: { r1: [jobStatus({ id: "r1", kind: "region", state: "failed", error_code: "seed_not_usable", error: "seed is not usable" })] },
      });
      render(<Host />);
      run();
      await done();
      act(() => setFocus(0, 1));
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      expect((await screen.findByRole("alert")).textContent).toBe(
        "That sounding cannot be used as a seed (edge of the survey): choose another",
      );
    });

    it("tells the user to lower the cut-off when only the seed is left", async () => {
      jobsBackend({
        scripts: { r1: [jobStatus({ id: "r1", kind: "region", state: "done", region_result: { ...regionResult, n: 1 } })] },
      });
      render(<Host />);
      run();
      await done();
      fireEvent.click(screen.getByRole("radio", { name: "The sounding of highest probability" }));
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      expect(await screen.findByText("No area reaches this probability: lower the cut-off.")).toBeTruthy();
    });

    it("uses the lasso region: disabled without one, then the volume job gets the file indices", async () => {
      const { bodies } = await withMap();
      fireEvent.click(screen.getByRole("radio", { name: "My lasso or box region" }));
      expect(screen.getByText(/Draw a lasso or a box on the map first/)).toBeTruthy();
      expect((screen.getByRole("button", { name: "Run volume" }) as HTMLButtonElement).disabled).toBe(true);

      act(() => setRegion(new Uint8Array([0, 1, 0, 1, 1]), 3, "lasso"));
      expect(screen.getByText("Your lasso or box region on the map is used as it is.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Run volume" }));
      await screen.findByRole("table");
      expect(bodies("/api/jobs").at(-1)).toEqual({
        kind: "volume",
        parent: "q1",
        metric: { im: 2, classes: [1], thickness_mode: "cumulative", depth_min: 0 },
        percentiles: [5, 50, 95],
        region: { indices: [1, 3, 4] },
      });
    });

    it("does not accept the coherent area as a lasso region", async () => {
      await withMap();
      fireEvent.click(screen.getByRole("radio", { name: "The sounding of highest probability" }));
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      await screen.findByText(/Coherent area: 3 soundings/);
      await waitFor(() => expect(getSelection().region?.source).toBe("decision"));
      fireEvent.click(screen.getByRole("radio", { name: "My lasso or box region" }));
      expect(screen.getByText(/Draw a lasso or a box on the map first/)).toBeTruthy();
    });
  });

  describe("volume, record and comparison", () => {
    async function withRegion() {
      const backend = jobsBackend();
      render(<Host />);
      run();
      await done();
      fireEvent.click(screen.getByRole("radio", { name: "The sounding of highest probability" }));
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      await screen.findByText(/Coherent area: 3 soundings/);
      return backend;
    }

    it("shows what the volume is of and, after the run, the table with units and the uncertainty wording", async () => {
      const { bodies } = await withRegion();
      expect(screen.getByText("Clay (cumulative thickness) from 0 m in the region")).toBeTruthy();
      expect(screen.getByText(/^Volume of:/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Run volume" }));

      const table = await screen.findByRole("table");
      expect(within(table).getByRole("rowheader", { name: "5th percentile (low)" })).toBeTruthy();
      expect(within(table).getByText("5.7 million m³")).toBeTruthy();
      expect(within(table).getByText("17.6 million m³")).toBeTruthy();
      expect(within(table).getByText("19.4 million m³")).toBeTruthy();
      expect(within(table).getByText("8.69 m")).toBeTruthy();
      expect(within(table).getByText("-")).toBeTruthy(); // null mean thickness
      expect(screen.getByText(/5th to 95th percentile of the posterior realizations/)).toBeTruthy();
      expect(screen.getByText(/edge of the survey are excluded by the library/)).toBeTruthy();
      expect(bodies("/api/jobs").at(-1)).toEqual({
        kind: "volume",
        parent: "r1",
        metric: { im: 2, classes: [1], thickness_mode: "cumulative", depth_min: 0 },
        percentiles: [5, 50, 95],
        region: { from_region_job: "r1" },
      });
      const heading = screen.getByRole("heading", { name: "Volume" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
    });

    it("saves the finished jobs to the comparison with the notes and says it is only in this tab", async () => {
      const { bodies } = await withRegion();
      fireEvent.click(screen.getByRole("button", { name: "Run volume" }));
      await screen.findByRole("table");
      expect(screen.getByText(/lives in this browser tab only: nothing is saved in your project or on the server/)).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Notes (optional)" }), { target: { value: "first <b>try</b>" } });
      fireEvent.click(screen.getByRole("button", { name: "Save to comparison" }));

      expect(await screen.findByText("Saved to the comparison below.")).toBeTruthy();
      expect(bodies("/api/decision/record")[0]).toEqual({ query_job: "q1", region_job: "r1", volume_job: "v1", notes: "first <b>try</b>" });
      const compare = screen.getByRole("table", { name: /Saved answers of this session/ });
      const row = within(compare).getAllByRole("row")[1] as HTMLElement;
      expect(within(row).getByText("P(Clay cumulative thickness > 5 m from 0 m)")).toBeTruthy();
      expect(within(row).getByText("0.42")).toBeTruthy();
      expect(within(row).getByText("coherent area, 65.5 ha")).toBeTruthy();
      expect(within(row).getByText("5.7 million m³ / 17.6 million m³ / 19.4 million m³")).toBeTruthy();
      expect(within(row).getByText("first <b>try</b>")).toBeTruthy(); // text, not markup
      expect(row.querySelector("b")).toBeNull();
    });

    it("keeps several records, removes one, and clears all", async () => {
      await withRegion();
      for (const n of ["one", "two"]) {
        fireEvent.change(screen.getByRole("textbox", { name: "Notes (optional)" }), { target: { value: n } });
        fireEvent.click(screen.getByRole("button", { name: "Save to comparison" }));
        const table = await screen.findByRole("table", { name: /Saved answers/ });
        await within(table).findByText(n);
      }
      const compare = () => screen.getByRole("table", { name: /Saved answers of this session/ });
      expect(within(compare()).getAllByRole("row")).toHaveLength(3);
      fireEvent.click(screen.getByRole("button", { name: "Remove record 1" }));
      expect(within(compare()).getAllByRole("row")).toHaveLength(2);
      expect(within(compare()).queryByText("one")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
      expect(screen.queryByRole("table", { name: /Saved answers/ })).toBeNull();
    });

    it("maps a record error to a constant text", async () => {
      jobsBackend({ routes: { "POST /api/decision/record": () => errorResponse(409) } });
      render(<Host />);
      run();
      await done();
      fireEvent.click(screen.getByRole("button", { name: "Save to comparison" }));
      expect((await screen.findByRole("alert")).textContent).toBe("The results are not finished or do not belong together");
    });

    it("exports the records as JSON and Markdown downloads", async () => {
      await withRegion();
      fireEvent.click(screen.getByRole("button", { name: "Save to comparison" }));
      await screen.findByRole("table", { name: /Saved answers/ });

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
        const json1 = JSON.parse(await blobs[0]!.text()) as { question_text: string; provenance: { post_file: string } };
        expect(json1.question_text).toBe("P(Clay cumulative thickness > 5 m from 0 m)");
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
      run();
      await done();
      expect(mapProps.current?.notInverted?.count).toBe(2);
      expect(mapProps.current?.notInverted?.postName).toBe("post.h5");
      expect(screen.getByTestId("colourbar-not-inverted").textContent).toBe("2 ring");
      expect(screen.getByTestId("region-not-inverted").textContent).toBe("2");
      expect(screen.getByText("2 soundings were not inverted in this run and are left out.").className).toContain("hint");
      // P is NaN for them: the summary counts the inverted soundings only (`n` is the file's count).
      expect(screen.getByText(/2 of 3 soundings above 0\.5/)).toBeTruthy();

      fireEvent.click(screen.getByRole("radio", { name: "The sounding of highest probability" }));
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      await screen.findByText(/Coherent area: 3 soundings/);
      expect(screen.getByText("1 sounding was not inverted in this run and is left out.")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Run volume" }));
      await screen.findByRole("table");
      expect(screen.getByText("1 sounding of the region was not inverted in this run and is left out.")).toBeTruthy();
    });

    it("an ordinary posterior: no rings and no left-out sentence", async () => {
      jobsBackend();
      render(<Host />);
      run();
      await done();
      expect(mapProps.current?.notInverted ?? null).toBeNull();
      expect(screen.queryByTestId("colourbar-not-inverted")).toBeNull();
      expect(screen.queryByText(/not inverted in this run/)).toBeNull();
    });

    it("says before the run how many soundings the job will leave out", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ ...estimate(120), n_not_inverted: 1200 }) } });
      render(<Host fileSummary={subsetSummary} />);
      run();
      await screen.findByRole("button", { name: "Run anyway" });
      expect(screen.getByText("1,200 soundings were not inverted in this run and will be left out.")).toBeTruthy();
    });

    it("shows its own text for a POST with no inverted sounding (409), never the server's", async () => {
      jobsBackend({ routes: { "POST /api/jobs/estimate": () => json({ detail: "no sounding was inverted in this run" }, 409) } });
      render(<Host fileSummary={subsetSummary} />);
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
      run();
      await done();
      act(() => setFocus(0, 1));
      fireEvent.click(screen.getByRole("button", { name: "Find the coherent area" }));
      expect((await screen.findByRole("alert")).textContent).toBe(
        "The seed sounding was not inverted in this run: pick a seed among the inverted soundings (not the hollow rings).",
      );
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
