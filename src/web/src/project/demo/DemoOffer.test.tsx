import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "../../api/generated/schema";
import { jobStatus } from "../decision/fakeJobs";
import { pollConfig } from "../decision/useJobSlot";
import ProjectView from "../ProjectView";
import { h5file, inspection, json, scan, stubBackend, summary, type Handler } from "../testBackend";
import { DISMISSED_KEY } from "./texts";

type DemoInfo = components["schemas"]["DemoInfo"];
type Estimate = components["schemas"]["DemoDownloadEstimate"];

const info = (over: Partial<DemoInfo> = {}): DemoInfo => ({
  cases: [
    {
      case: "DAUGAARD",
      files: [
        { role: "DATA", name: "DAUGAARD_AVG.h5", bytes: 7_880_648 },
        { role: "PRIOR", name: "prior_x.h5", bytes: 809_674_515 },
        { role: "POST", name: "post_x.h5", bytes: 31_586_579 },
      ],
      total_bytes: 849_141_742,
      source: "ERDA (anon.erda.au.dk)",
    },
  ],
  default_folder: "/home/me/integrate_demo/DAUGAARD",
  project_default_folder: "DAUGAARD",
  download_enabled: true,
  ...over,
});

const demoEstimate = (over: Partial<Estimate> = {}): Estimate => ({
  case: "DAUGAARD",
  files: [],
  total_bytes: 849_141_742,
  download_bytes: 849_141_742,
  needed_disk_bytes: 934_055_916,
  free_disk_bytes: 50_000_000_000,
  largest_file_bytes: 809_674_515,
  memory_bytes: 1_619_349_030,
  available_memory_bytes: 16_000_000_000,
  refused: null,
  note: "Needs about 0.93 GB of disk and about 1.6 GB of memory.",
  source: "ERDA (anon.erda.au.dk)",
  ...over,
});

const jobEstimate = (over: Partial<Estimate> = {}, min = 30, max = 300) => ({
  n_soundings: 0,
  n_post: 0,
  n_layers: 0,
  prior_bytes: 0,
  post_bytes: 0,
  seconds_min: min,
  seconds_max: max,
  max_bytes: 0,
  demo_download: demoEstimate(over),
});

const RESULT = { case: "DAUGAARD", folder: "DAUGAARD", files: [], post_path: "DAUGAARD/post_x.h5" };
const NO_POST = [h5file({ name: "DATA_a.h5", file_type: "DATA" })];
const WITH_POST = [h5file({ name: "POST_a.h5", file_type: "POST" })];

function setup(opts: { project: boolean; files?: ReturnType<typeof h5file>[]; info?: DemoInfo; estimate?: object; extra?: Record<string, Handler> }) {
  let postDone = false;
  const status = (state: string, extra: object = {}) => jobStatus({ id: "j1", kind: "demo_download", library_calls: ["ig.get_case_data(case='DAUGAARD')"], ...extra, state } as never);
  const polls = [
    status("running", { progress: { done: 1, total: 3, fraction: 0.33, indeterminate: false, label: "Downloading prior_x.h5 (0.81 GB), file 2 of 3" } }),
    status("done", { demo_download_result: opts.project ? RESULT : { ...RESULT, folder: "/home/me/integrate_demo/DAUGAARD", post_path: "post_x.h5" } }),
  ];
  let n = 0;
  const backend = stubBackend({
    "GET /api/demo": () => json(opts.info ?? info()),
    "GET /api/project": () => (opts.project ? json(summary) : json({ detail: "none" }, 404)),
    "POST /api/project/open": () => {
      postDone = true;
      return json(summary);
    },
    "GET /api/project/h5-files": () => json(scan(postDone ? WITH_POST : (opts.files ?? NO_POST))),
    "GET /api/project/h5": (c) => json(inspection({ file_name: c.query.get("path") ?? "x", file_type: "POST" })),
    "POST /api/jobs/estimate": () => json(opts.estimate ?? jobEstimate()),
    "POST /api/jobs": () => json(status("queued")),
    "GET /api/jobs/:id": () => {
      const s = polls[Math.min(n, polls.length - 1)];
      n += 1;
      if (s?.state === "done") postDone = true;
      return json(s);
    },
    "DELETE /api/jobs/:id": () => json({ deleted: "j1" }),
    ...opts.extra,
  });
  return backend;
}

describe("demo download offer", () => {
  beforeEach(() => {
    pollConfig.ms = 10;
    sessionStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    pollConfig.ms = 500;
    vi.restoreAllMocks();
  });

  it("is offered without a project, with the default folder, and the size and source", async () => {
    setup({ project: false });
    render(<ProjectView />);
    const field = await screen.findByLabelText("Save to");
    expect((field as HTMLInputElement).value).toBe("/home/me/integrate_demo/DAUGAARD");
    expect(screen.getByText(/No posterior results here yet/).textContent).toContain("0.8 GB from ERDA (anon.erda.au.dk)");
    expect(screen.getByRole("button", { name: "Download demo (0.8 GB)" })).toBeTruthy();
  });

  it("is offered in a project without a POST file, with the file list still shown", async () => {
    setup({ project: true });
    render(<ProjectView />);
    expect(((await screen.findByLabelText("Save to")) as HTMLInputElement).value).toBe("DAUGAARD");
    expect(screen.getByRole("button", { name: "DATA_a.h5" })).toBeTruthy();
  });

  it("is hidden when the project has a POST file", async () => {
    setup({ project: true, files: WITH_POST });
    render(<ProjectView />);
    await screen.findByRole("button", { name: "POST_a.h5" });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByLabelText("Save to")).toBeNull();
  });

  it("is hidden when download is not enabled, and without a project when there is no default folder", async () => {
    setup({ project: false, info: info({ download_enabled: false }) });
    const view = render(<ProjectView />);
    await screen.findByText("Open a folder");
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByLabelText("Save to")).toBeNull();
    view.unmount();
    setup({ project: false, info: info({ default_folder: null }) });
    render(<ProjectView />);
    await screen.findByText("Open a folder");
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByLabelText("Save to")).toBeNull();
  });

  it("Not now hides it for the session", async () => {
    setup({ project: false });
    const view = render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByLabelText("Save to")).toBeNull();
    expect(sessionStorage.getItem(DISMISSED_KEY)).toBe("1");
    view.unmount();
    render(<ProjectView />);
    await screen.findByText("Open a folder");
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByLabelText("Save to")).toBeNull();
  });

  it("starts with one click: the estimate, then the job, and the time while it runs", async () => {
    const running = jobStatus({ id: "j1", kind: "demo_download", state: "running", progress: { done: 0, total: 3, fraction: 0, indeterminate: false, label: "Downloading DAUGAARD_AVG.h5 (7.9 MB), file 1 of 3" } });
    const { calls } = setup({ project: true, extra: { "GET /api/jobs/:id": () => json(running) } });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Download demo (0.8 GB)" }));
    expect(await screen.findByText("Checking disk space and time...")).toBeTruthy();
    expect((await screen.findByText("Downloading DAUGAARD_AVG.h5 (7.9 MB), file 1 of 3")).getAttribute("role")).toBe("status");
    expect(screen.getByText(/The download takes about 1–5 min/)).toBeTruthy();
    const est = calls.find((c) => c.path === "/api/jobs/estimate");
    expect(JSON.parse(est?.body ?? "{}")).toEqual({ kind: "demo_download", case: "DAUGAARD", folder: "DAUGAARD" });
    const start = calls.find((c) => c.method === "POST" && c.path === "/api/jobs");
    expect(JSON.parse(start?.body ?? "{}")).toEqual({ kind: "demo_download", case: "DAUGAARD", folder: "DAUGAARD" });
    expect(screen.queryByRole("button", { name: "Start download" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  });

  it("does not start when the disk is too small: free and needed, and Back to the offer", async () => {
    const { calls } = setup({ project: true, estimate: jobEstimate({ refused: "disk", free_disk_bytes: 500_000_000 }) });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Download demo (0.8 GB)" }));
    expect((await screen.findByRole("alert")).textContent).toContain("0.5 GB free, 0.9 GB needed");
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/jobs")).toBe(false);
    expect(screen.queryByRole("button", { name: "Start download" })).toBeNull();
    const back = screen.getByRole("button", { name: "Back" });
    expect(document.activeElement).toBe(back);
    fireEvent.click(back);
    expect(await screen.findByRole("button", { name: "Download demo (0.8 GB)" })).toBeTruthy();
    expect(screen.getByLabelText("Save to")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not start when the server refuses the estimate, and offers the download again", async () => {
    const { calls } = setup({ project: true, extra: { "POST /api/jobs/estimate": () => json({ detail: "saving is disabled on this server" }, 403) } });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Download demo (0.8 GB)" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Saving is disabled on this server (read-only).");
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/jobs")).toBe(false);
    expect(screen.getByRole("button", { name: "Download demo (0.8 GB)" })).toBeTruthy();
    expect(screen.getByLabelText("Save to")).toBeTruthy();
  });

  it("with a project: shows progress, then rescans and selects the posterior file", async () => {
    const { calls } = setup({ project: true });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Download demo (0.8 GB)" }));
    expect(await screen.findByText("Downloading prior_x.h5 (0.81 GB), file 2 of 3")).toBeTruthy();
    expect(screen.getByText("Opening another folder cancels the download.")).toBeTruthy();
    const bar = screen.getByRole("progressbar", { name: "Files downloaded" });
    expect(bar.getAttribute("max")).toBe("3");
    await waitFor(() => expect(calls.some((c) => c.path === "/api/project/h5" && c.query.get("path") === "DAUGAARD/post_x.h5")).toBe(true));
    expect(calls.filter((c) => c.path === "/api/project/h5-files").length).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(screen.queryByLabelText("Save to")).toBeNull());
  });

  it("without a project: opens the folder, then selects the posterior file", async () => {
    const { calls } = setup({ project: false });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Download demo (0.8 GB)" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/api/project/open")).toBe(true));
    expect(JSON.parse(calls.find((c) => c.path === "/api/jobs/estimate")?.body ?? "{}").folder).toBe("/home/me/integrate_demo/DAUGAARD");
    const open = calls.find((c) => c.path === "/api/project/open");
    expect(JSON.parse(open?.body ?? "{}")).toEqual({ path: "/home/me/integrate_demo/DAUGAARD" });
    await waitFor(() => expect(calls.some((c) => c.path === "/api/project/h5" && c.query.get("path") === "post_x.h5")).toBe(true));
  });

  it("shows the server's reason when the job failed", async () => {
    setup({ project: true });
    const failed = jobStatus({ id: "j1", kind: "demo_download", state: "failed", error_code: "library_error", error_detail: "prior_x.h5 could not be downloaded (no connection)" });
    stubBackend({
      "GET /api/demo": () => json(info()),
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan(NO_POST)),
      "POST /api/jobs/estimate": () => json(jobEstimate()),
      "POST /api/jobs": () => json(jobStatus({ id: "j1", kind: "demo_download" })),
      "GET /api/jobs/:id": () => json(failed),
      "DELETE /api/jobs/:id": () => json({ deleted: "j1" }),
    });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Download demo (0.8 GB)" }));
    expect(await screen.findByText("The download failed.")).toBeTruthy();
    expect(screen.getByText("prior_x.h5 could not be downloaded (no connection)")).toBeTruthy();
  });

  it("Cancel deletes the job", async () => {
    const running = jobStatus({ id: "j1", kind: "demo_download", state: "running", progress: { done: 0, total: 3, fraction: 0, indeterminate: false, label: "Downloading a.h5, file 1 of 3" } });
    const { calls } = setup({ project: true, extra: { "GET /api/jobs/:id": () => json(running) } });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Download demo (0.8 GB)" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/j1")).toBe(true));
    expect(await screen.findByText("The download was cancelled.")).toBeTruthy();
  });
});
