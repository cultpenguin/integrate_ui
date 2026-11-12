import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectView from "./ProjectView";
import { useFigure } from "./useFigure";
import {
  type Deferred,
  FIGURE_CALL,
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

describe("useFigure", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("does nothing without a selected file", () => {
    const { calls } = stubBackend({});
    const { result } = renderHook(() => useFigure(null));
    expect(result.current).toEqual({ status: "idle", url: null, call: null, error: null });
    expect(calls).toHaveLength(0);
  });

  it("loads, then gives a data URL (the CSP allows no blob: images) and the X-Library-Call text", async () => {
    const { calls } = stubBackend({});
    const { result } = renderHook(() => useFigure("sub/a.h5"));
    expect(result.current.status).toBe("loading");

    await waitFor(() => expect(result.current.status).toBe("ok"));
    expect(result.current.url).toMatch(/^data:image\/png;base64,/);
    expect(result.current.call).toBe(FIGURE_CALL);
    expect(calls[0]?.path).toBe("/api/project/figure");
    expect(calls[0]?.query.get("path")).toBe("sub/a.h5");
  });

  it("replaces the figure when the file changes and clears it without a file", async () => {
    stubBackend({
      "GET /api/project/figure": (c) => pngResponse(`call-${c.query.get("path")}`),
    });
    const { result, rerender } = renderHook(({ path }) => useFigure(path), {
      initialProps: { path: "a.h5" as string | null },
    });
    await waitFor(() => expect(result.current.call).toBe("call-a.h5"));

    rerender({ path: "b.h5" });
    expect(result.current.status).toBe("loading");
    expect(result.current.url).toBeNull();
    await waitFor(() => expect(result.current.call).toBe("call-b.h5"));

    rerender({ path: null });
    expect(result.current).toEqual({ status: "idle", url: null, call: null, error: null });
  });

  it("keeps the figure of the same file on screen while another selector loads, but never the figure of another file", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project/figure": (c) => (c.query.get("model") === "2" || c.query.get("path") === "b.h5" ? slow.promise : pngResponse(`call-${c.query.toString()}`)),
    });
    const { result, rerender } = renderHook(({ path, model }) => useFigure(path, model), {
      initialProps: { path: "a.h5", model: null as number | null },
    });
    await waitFor(() => expect(result.current.status).toBe("ok"));
    const url = result.current.url;
    expect(url).toMatch(/^data:image\/png/);

    rerender({ path: "a.h5", model: 2 });
    expect(result.current.status).toBe("loading");
    expect(result.current.url).toBe(url); // same file, other model: the old figure stays
    expect(result.current.call).toBe("call-path=a.h5");

    rerender({ path: "b.h5", model: null });
    expect(result.current.status).toBe("loading");
    expect(result.current.url).toBeNull(); // another file: never show the previous file's figure
    await act(async () => {
      slow.resolve(pngResponse("late"));
      await slow.promise;
    });
  });


  it("drops a late figure for a file the user already left", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project/figure": (c) => (c.query.get("path") === "a.h5" ? slow.promise : pngResponse("call-b")),
    });
    const { result, rerender } = renderHook(({ path }) => useFigure(path), { initialProps: { path: "a.h5" } });
    rerender({ path: "b.h5" });
    await waitFor(() => expect(result.current.call).toBe("call-b"));

    await act(async () => {
      slow.resolve(pngResponse("call-a"));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.call).toBe("call-b");
  });

  it("makes no update when unmounted while loading", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({ "GET /api/project/figure": () => slow.promise });
    const { unmount } = renderHook(() => useFigure("a.h5"));
    unmount();
    await act(async () => {
      slow.resolve(pngResponse());
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // afterEach asserts that React logged nothing.
  });

  it.each([
    [409, "The figure could not be rendered (missing or incompatible files)"],
    [415, "No figure for this file type"],
    [504, "Rendering took too long"],
    [503, "The INTEGRATE library is not available"],
    [400, "That path is not valid"],
    [404, "Not found"],
    [500, "The backend reported an error"],
    [418, "Unexpected response (HTTP 418)"],
  ])("maps status %i to constant text without server text", async (status, text) => {
    stubBackend({ "GET /api/project/figure": () => errorResponse(status) });
    const { result } = renderHook(() => useFigure("a.h5"));
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBe(text);
    expect(result.current.url).toBeNull();
  });

  it("shows Backend unavailable on a network failure", async () => {
    stubBackend({
      "GET /api/project/figure": () => {
        throw new TypeError("connection refused");
      },
    });
    const { result } = renderHook(() => useFigure("a.h5"));
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBe("Backend unavailable");
  });
});

describe("figure in the project view", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  const files = [h5file({ name: "a.h5", path: "sub/a.h5" }), h5file({ name: "b.h5", file_type: "DATA" })];

  function open(figure: () => Response | Promise<Response>) {
    return stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan(files)),
      "GET /api/project/h5": (c) => json(inspection({ file_name: c.query.get("path") ?? "x" })),
      "GET /api/project/figure": figure,
      "POST /api/project/close": () => json({ closed: true }),
    });
  }

  it("shows the loading text, then the image above the collapsed file details with the library call as caption", async () => {
    const slow: Deferred<Response> = deferred();
    open(() => slow.promise);
    const view = render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "a.h5" }));

    const status = await screen.findByText(/rendering figure with the integrate library \(a few seconds\)/i);
    expect(status.getAttribute("aria-live")).toBe("polite");

    slow.resolve(pngResponse());
    const img = await screen.findByRole("img", { name: "Library figure for a.h5" });
    expect(img.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    // ADR-0016: the function named, the exact call folded behind a closed Show Python.
    expect(screen.getByText("Library call:", { exact: false }).textContent).toBe("Library call: integrate.integrate_plot.plot_prior_stats");
    const fold = screen.getByText(FIGURE_CALL).closest("details");
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector("summary")?.getAttribute("aria-label")).toBe("Show Python for the figure");
    await screen.findByRole("heading", { name: "sub/a.h5" });

    const details = screen.getByText("File details").closest("details");
    expect(details?.open).toBe(false);
    // The figure comes before the details in the document.
    const figure = screen.getByRole("img", { name: "Library figure for a.h5" });
    expect(figure.compareDocumentPosition(details as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    view.unmount();
  });

  it("opens the file details when no figure is available and shows the mapped error", async () => {
    open(() => errorResponse(415));
    const { container } = render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "a.h5" }));

    expect(await screen.findByText("No figure for this file type")).toBeTruthy();
    await screen.findByRole("heading", { name: "sub/a.h5" });
    await waitFor(() => expect((screen.getByText("File details").closest("details") as HTMLDetailsElement).open).toBe(true));
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.innerHTML).not.toContain("server text");
  });

  it("follows the one selection: one request per selected file, none after close", async () => {
    const { calls } = open(() => pngResponse());
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "a.h5" }));
    await screen.findByRole("img", { name: "Library figure for a.h5" });
    fireEvent.click(screen.getByRole("button", { name: "b.h5" }));
    await screen.findByRole("img", { name: "Library figure for b.h5" });
    expect(calls.filter((c) => c.path === "/api/project/figure").map((c) => c.query.get("path"))).toEqual([
      "sub/a.h5",
      "b.h5",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Close project" }));
    await screen.findByRole("textbox", { name: /folder/i });
    expect(screen.queryByRole("img")).toBeNull();
  });
});
