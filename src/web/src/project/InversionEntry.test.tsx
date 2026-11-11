// The Run inversion page inside the project view (docs/design/inversion-rejection.md §1): the three entry points, the
// page replacing the file view, the file it was opened from as its input, the DATA view's selection kept, Close.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ProjectView from "./ProjectView";
import { pollConfig } from "./decision/useJobSlot";
import { h5file, inspection, json, scan, stubBackend, summary } from "./testBackend";
import { inversionRoutes } from "../modules/inversion/testInversion";
import { timing } from "../modules/useModuleRequests";
import { previewTiming } from "../modules/usePreview";
import { clear, getSelection, setFocus } from "../viz";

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

const FILES = [
  h5file({ name: "DATA.h5", file_type: "DATA" }),
  h5file({ name: "DATA_b.h5", file_type: "DATA" }),
  h5file({ name: "PRIOR.h5", file_type: "PRIOR" }),
  h5file({ name: "PRIOR_b.h5", file_type: "PRIOR" }),
];

function backend() {
  return stubBackend({
    "GET /api/project": () => json({ ...summary, can_save: true }),
    "GET /api/project/h5-files": () => json(scan(FILES)),
    "GET /api/project/h5": (c) => {
      const path = c.query.get("path") ?? "";
      return json(inspection({ file_name: path, file_type: path.startsWith("PRIOR") ? "PRIOR" : "DATA" }));
    },
    ...inversionRoutes(),
  });
}

const heading = () => screen.findByRole("heading", { level: 2, name: /^Run inversion/ });

describe("Run inversion... in the project view", () => {
  it("in the project header: the page replaces the file view; Close returns", async () => {
    backend();
    render(<ProjectView />);
    await screen.findByRole("button", { name: "DATA.h5" });
    fireEvent.click(screen.getByRole("button", { name: "Run inversion..." }));
    expect(await heading()).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Selected file" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("heading", { level: 2, name: /^Run inversion/ })).toBeNull());
  });

  it("in a DATA file view: that DATA file, and the view's selection is kept", async () => {
    backend();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "DATA_b.h5" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Run inversion..." })).toHaveLength(2));
    const buttons = screen.getAllByRole("button", { name: "Run inversion..." });
    setFocus(7, 2);
    fireEvent.click(buttons[1] as HTMLElement);
    await heading();
    await waitFor(() => expect((screen.getByLabelText("f_data_h5") as HTMLSelectElement).value).toBe("DATA_b.h5"));
    await waitFor(() => expect(getSelection()).toMatchObject({ focus: 7, line: 2 }));
  });

  it("in a PRIOR file view: that PRIOR file", async () => {
    backend();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "PRIOR_b.h5" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Run inversion..." })).toHaveLength(2));
    const buttons = screen.getAllByRole("button", { name: "Run inversion..." });
    fireEvent.click(buttons[1] as HTMLElement);
    await heading();
    await waitFor(() => expect((screen.getByLabelText("f_prior_h5") as HTMLSelectElement).value).toBe("PRIOR_b.h5"));
  });
});
