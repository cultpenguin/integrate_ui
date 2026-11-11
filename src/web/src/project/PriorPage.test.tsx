// The Prior page inside the project view (docs/design/prior-generic.md §1, §6): entry points, the page replacing the
// file view, kept state, the result opening in the existing PRIOR view, and closing with a running job.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ProjectView from "./ProjectView";
import { pollConfig } from "./decision/useJobSlot";
import { h5file, inspection, json, scan, stubBackend, summary, type Handler } from "./testBackend";
import { bodyOf, donePreview, moduleJob, moduleRoutes } from "../modules/testModules";
import { timing } from "../modules/useModuleRequests";
import { previewTiming } from "../modules/usePreview";

const saved = { poll: pollConfig.ms, check: timing.checkMs, preview: previewTiming.ms };
beforeEach(() => {
  pollConfig.ms = 5;
  timing.checkMs = 5;
  previewTiming.ms = 20;
});
afterEach(() => {
  pollConfig.ms = saved.poll;
  timing.checkMs = saved.check;
  previewTiming.ms = saved.preview;
});

const NEW = "PRIOR_layered_N100000.h5";

function backend(over: Record<string, Handler> = {}, files = [h5file({ name: "DATA_a.h5", file_type: "DATA" })]) {
  let written = false;
  const routes: Record<string, Handler> = {
    "GET /api/project": () => json({ ...summary, can_save: true }),
    "GET /api/project/h5-files": () => json(scan(written ? [...files, h5file({ name: NEW, file_type: "PRIOR" })] : files)),
    "GET /api/project/h5": (c) => json(inspection({ file_name: c.query.get("path") ?? "", file_type: c.query.get("path")?.startsWith("PRIOR") ? "PRIOR" : "DATA" })),
    ...moduleRoutes({
      "POST /api/jobs": (c) => json(bodyOf(c).kind === "module_preview" ? donePreview("prev-1") : moduleJob({ id: "run-1", kind: "module", state: "queued" })),
      "GET /api/jobs/:id": (c) => {
        if (!c.path.endsWith("run-1")) return json(donePreview("prev-1"));
        written = true;
        return json(
          moduleJob({
            id: "run-1",
            kind: "module",
            state: "done",
            module: { module: "prior_model_layered", params: {}, seed: 1, n: 100000, output: NEW, requested_output: NEW, call_line: "x", python: "y" },
            module_result: { path: NEW, file_bytes: 41e6, seconds: 6, renamed: false, models: [] },
          }),
        );
      },
    }),
    ...over,
  };
  return stubBackend(routes);
}

describe("New prior... in the project view", () => {
  it("is offered in the project header and in the PRIOR group heading, also when the project has no PRIOR", async () => {
    backend();
    render(<ProjectView />);
    await screen.findByRole("button", { name: "DATA_a.h5" });
    const buttons = screen.getAllByRole("button", { name: "New prior..." });
    expect(buttons).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: "PRIOR" })).getByRole("heading", { name: "PRIOR (0)" })).toBeTruthy();
  });

  it("is offered in an empty folder", async () => {
    backend({}, []);
    render(<ProjectView />);
    await screen.findByText("No HDF5 files found in this folder");
    expect(within(screen.getByRole("region", { name: "PRIOR" })).getByRole("button", { name: "New prior..." })).toBeTruthy();
  });

  it("replaces the file view; no file is marked; choosing a file leaves the page and New prior... brings it back as it was", async () => {
    backend();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "DATA_a.h5" }));
    await screen.findByRole("heading", { name: "DATA_a.h5" });
    expect(screen.getByRole("button", { name: "DATA_a.h5" }).getAttribute("aria-current")).toBe("true");
    fireEvent.click(screen.getAllByRole("button", { name: "New prior..." })[0] as HTMLElement);
    const n = (await screen.findByLabelText("N")) as HTMLInputElement;
    expect(screen.queryByRole("heading", { name: "DATA_a.h5" })).toBeNull();
    expect(screen.getByRole("button", { name: "DATA_a.h5" }).getAttribute("aria-current")).toBeNull();
    fireEvent.change(n, { target: { value: "1234" } });
    // leave by choosing a file
    fireEvent.click(screen.getByRole("button", { name: "DATA_a.h5" }));
    await screen.findByRole("heading", { name: "DATA_a.h5" });
    // the page stays mounted (its state and job survive) but is hidden
    expect(screen.getByLabelText("N").closest(".module-page")?.hasAttribute("hidden")).toBe(true);
    expect(screen.queryByRole("form")).toBeNull();
    // back: the values are kept
    fireEvent.click(screen.getAllByRole("button", { name: "New prior..." })[0] as HTMLElement);
    expect(((await screen.findByLabelText("N")) as HTMLInputElement).value).toBe("1234");
    // Close returns to the file that was selected before
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("heading", { name: "DATA_a.h5" })).toBeTruthy();
  });

  it("after a run: the list rescans and marks the new file; Open shows it in the PRIOR file view with the focus on its heading", async () => {
    const { calls } = backend();
    render(<ProjectView />);
    await screen.findByRole("button", { name: "DATA_a.h5" });
    fireEvent.click(screen.getAllByRole("button", { name: "New prior..." })[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    const open = await screen.findByRole("button", { name: `Open ${NEW}` });
    await waitFor(() => expect(calls.filter((c) => c.path === "/api/project/h5-files")).toHaveLength(2));
    const row = (await screen.findByRole("button", { name: NEW })).closest("li") as HTMLElement;
    expect(within(row).getByText("new")).toBeTruthy();
    fireEvent.click(open);
    const heading = await screen.findByRole("heading", { name: NEW });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole("button", { name: NEW }).getAttribute("aria-current")).toBe("true");
  });

  it("a read-only project: the page opens and previews, Run is hidden", async () => {
    backend({ "GET /api/project": () => json({ ...summary, can_save: false }) });
    render(<ProjectView />);
    fireEvent.click((await screen.findAllByRole("button", { name: "New prior..." }))[0] as HTMLElement);
    expect(await screen.findByText("This project is open read-only; nothing can be written.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(await screen.findByAltText(/Preview/)).toBeTruthy();
  });

  it("Close project with a running job asks first; Keep leaves it running", async () => {
    const { calls } = backend({
      "GET /api/jobs/:id": (c) => json(c.path.endsWith("run-1") ? moduleJob({ id: "run-1", kind: "module", state: "running" }) : donePreview("prev-1")),
    });
    render(<ProjectView />);
    fireEvent.click((await screen.findAllByRole("button", { name: "New prior..." }))[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));
    await screen.findByRole("button", { name: "Cancel" });
    fireEvent.click(screen.getByRole("button", { name: "Close project" }));
    const ask = screen.getByRole("alertdialog", { name: "Close project" });
    expect(within(ask).getByText("A run is in progress. Cancel it and close?")).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Keep the project open" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls.some((c) => c.path === "/api/project/close")).toBe(false);
    // the run survives a visit to a file
    fireEvent.click(screen.getByRole("button", { name: "DATA_a.h5" }));
    await screen.findByRole("heading", { name: "DATA_a.h5" });
    fireEvent.click(screen.getAllByRole("button", { name: "New prior..." })[0] as HTMLElement);
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/jobs/run-1")).toBe(false);
  });
});
