import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CopyPython from "./CopyPython";
import ProjectView from "./ProjectView";
import {
  type Deferred,
  deferred,
  errorResponse,
  h5file,
  inspection,
  json,
  pngResponse,
  scan,
  stubBackend,
  summary,
} from "./testBackend";

const CODE = "import os\nplot_prior_stats(f, im=2, hardcopy=False)\n";

function pythonRoute(code = CODE) {
  return { "GET /api/project/python": () => json({ code, library_call: "constant" }) };
}

function setClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "clipboard", {
    value: writeText === undefined ? undefined : { writeText },
    configurable: true,
  });
}

describe("CopyPython", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    setClipboard(undefined);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("requests the code with the query, writes it to the clipboard and says Copied for two seconds", async () => {
    const written: string[] = [];
    setClipboard(async (text) => {
      written.push(text);
    });
    const { calls } = stubBackend(pythonRoute());
    render(<CopyPython query={{ action: "figure", path: "a.h5", model: 2 }} />);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    await screen.findByRole("button", { name: "Copied" });

    expect(calls[0]?.query.toString()).toBe("action=figure&path=a.h5&model=2");
    expect(written).toEqual([CODE]);
    expect(screen.getByRole("button", { name: "Copied" }).querySelector("[aria-live=polite]")).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.getByRole("button", { name: "Copy as Python" })).toBeTruthy();
  });

  it("shows the code in a labelled read-only textarea when the clipboard rejects, as text only", async () => {
    setClipboard(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    const hostile = "<img src=x onerror=alert(1)>\nprint('</textarea><b>x</b>')";
    stubBackend(pythonRoute(hostile));
    const { container } = render(<CopyPython query={{ action: "scan" }} label="Copy scan as Python" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy scan as Python" }));

    const area = (await screen.findByRole("textbox", { name: "Python code" })) as HTMLTextAreaElement;
    expect(area.readOnly).toBe(true);
    expect(area.value).toBe(hostile);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect((area.closest("details") as HTMLDetailsElement).open).toBe(true);
  });

  it("falls back to the textarea when there is no clipboard API", async () => {
    setClipboard(undefined);
    stubBackend(pythonRoute());
    render(<CopyPython query={{ action: "inspect", path: "a.h5" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect(((await screen.findByRole("textbox", { name: "Python code" })) as HTMLTextAreaElement).value).toBe(CODE);
  });

  it.each([
    [409, "No Python is available for this selection"],
    [415, "No Python is available for this file type"],
    [404, "Not found"],
    [422, "Invalid request"],
    [500, "The backend reported an error"],
  ])("maps status %i to constant text without server text", async (status, text) => {
    setClipboard(async () => undefined);
    stubBackend({ "GET /api/project/python": () => errorResponse(status) });
    const { container } = render(<CopyPython query={{ action: "inspect", path: "a.h5" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect((await screen.findByRole("alert")).textContent).toBe(text);
    expect(container.innerHTML).not.toContain("server text");
    expect((screen.getByRole("button", { name: "Copy as Python" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows Backend unavailable on a network failure", async () => {
    stubBackend({
      "GET /api/project/python": () => {
        throw new TypeError("connection refused");
      },
    });
    render(<CopyPython query={{ action: "scan" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Backend unavailable");
  });

  it("ignores rapid second clicks and drops an answer for a query the user left", async () => {
    const written: string[] = [];
    setClipboard(async (text) => {
      written.push(text);
    });
    const slow: Deferred<Response> = deferred();
    const { calls } = stubBackend({ "GET /api/project/python": () => slow.promise });
    const { rerender } = render(<CopyPython query={{ action: "inspect", path: "a.h5" }} />);
    const button = screen.getByRole("button", { name: "Copy as Python" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect((button as HTMLButtonElement).disabled).toBe(true);

    rerender(<CopyPython query={{ action: "inspect", path: "b.h5" }} />);
    await act(async () => {
      slow.resolve(json({ code: "stale", library_call: "c" }));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(written).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Copy as Python" })).toBeTruthy();
  });

  it("makes no update after unmount", async () => {
    setClipboard(async () => undefined);
    const slow: Deferred<Response> = deferred();
    stubBackend({ "GET /api/project/python": () => slow.promise });
    const { unmount } = render(<CopyPython query={{ action: "scan" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    unmount();
    await act(async () => {
      slow.resolve(json({ code: CODE, library_call: "c" }));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  });
});

describe("Copy as Python in the project view", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const written: string[] = [];

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    written.length = 0;
    setClipboard(async (text) => {
      written.push(text);
    });
  });

  afterEach(() => {
    setClipboard(undefined);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  const models = [
    { index: 1, name: "a", n_layers: 1, depth_min: 0, depth_max: 1, is_discrete: false, class_names: null },
    { index: 2, name: "b", n_layers: 1, depth_min: 0, depth_max: 1, is_discrete: false, class_names: null },
  ];

  function open() {
    return stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan([h5file({ name: "p.h5", file_type: "PRIOR" })])),
      "GET /api/project/h5": () => json(inspection({ file_type: "PRIOR", prior_models: models })),
      "GET /api/project/figure": (c) => pngResponse(`call ${c.query.toString()}`),
      "GET /api/project/python": (c) => json({ code: `# ${c.query.toString()}`, library_call: "c" }),
    });
  }

  it("requests the three actions with the applied selectors", async () => {
    const { calls } = open();
    render(<ProjectView />);
    const pythonCalls = () => calls.filter((c) => c.path === "/api/project/python").map((c) => c.query.toString());

    fireEvent.click(await screen.findByRole("button", { name: "Copy scan as Python" }));
    await waitFor(() => expect(written).toEqual(["# action=scan"]));

    fireEvent.click(await screen.findByRole("button", { name: "p.h5" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), { target: { value: "2" } });
    await screen.findByText("Rendered by call path=p.h5&model=2");

    const buttons = await screen.findAllByRole("button", { name: "Copy as Python" });
    expect(buttons).toHaveLength(2); // figure caption and file details
    fireEvent.click(buttons[0] as HTMLElement);
    await waitFor(() => expect(written).toHaveLength(2));
    fireEvent.click(buttons[1] as HTMLElement);
    await waitFor(() => expect(written).toHaveLength(3));

    expect(pythonCalls()).toEqual(["action=scan", "action=figure&path=p.h5&model=2", "action=inspect&path=p.h5"]);
    expect(written[1]).toBe("# action=figure&path=p.h5&model=2");
  });
});
