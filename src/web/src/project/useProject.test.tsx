import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProject } from "./useProject";
import {
  type Deferred,
  deferred,
  errorResponse,
  h5file,
  inspection,
  json,
  scan,
  stubBackend,
  summary,
} from "./testBackend";

const PATH = "/home/someone/secret-project";

describe("useProject", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    // Any React warning (act, unmounted update) goes through console.error.
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("shows no project on a 404 and requests no scan", async () => {
    const { calls } = stubBackend({ "GET /api/project": () => errorResponse(404) });
    const { result } = renderHook(() => useProject());
    expect(result.current.projectStatus).toBe("loading");

    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));
    expect(result.current.project).toBeNull();
    expect(calls.map((c) => c.path)).toEqual(["/api/project"]);
  });

  it("adopts a project that is already open (serve ./folder) and scans it once", async () => {
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan([h5file({ name: "a.h5" })])),
    });
    const { result } = renderHook(() => useProject());

    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));
    expect(result.current.project).toEqual(summary);
    expect(result.current.scan?.files[0]?.name).toBe("a.h5");
    expect(calls.filter((c) => c.path === "/api/project/h5-files")).toHaveLength(1);
  });

  it("opens a folder with a body of only the path", async () => {
    const { calls } = stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => json(summary),
      "GET /api/project/h5-files": () => json(scan([])),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));

    await act(async () => {
      await result.current.openProject(PATH);
    });
    expect(JSON.parse(calls.find((c) => c.path === "/api/project/open")?.body ?? "")).toEqual({ path: PATH });
    expect(result.current.project).toEqual(summary);
    expect(result.current.openStatus).toBe("ok");
  });

  it("maps open errors by status and a network failure, and keeps the form state usable", async () => {
    stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => errorResponse(403),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));
    await act(async () => {
      await result.current.openProject("/x");
    });
    expect(result.current.openStatus).toBe("error");
    expect(result.current.openError).toBe("Permission denied");
    expect(result.current.project).toBeNull();

    stubBackend({
      "POST /api/project/open": () => {
        throw new TypeError("connection refused");
      },
    });
    await act(async () => {
      await result.current.openProject("/x");
    });
    expect(result.current.openError).toBe("Backend unavailable");
  });

  it("rescan asks the backend again; a failed scan is mapped and a rescan recovers", async () => {
    let n = 0;
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => {
        n += 1;
        return n === 2 ? errorResponse(503) : json(scan([h5file({ name: `scan${n}.h5` })]));
      },
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));

    act(() => result.current.rescan());
    await waitFor(() => expect(result.current.scanStatus).toBe("error"));
    expect(result.current.scanError).toBe("The INTEGRATE library is not available");
    expect(result.current.scan).toBeNull();

    act(() => result.current.rescan());
    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));
    expect(result.current.scan?.files[0]?.name).toBe("scan3.h5");
    expect(calls.filter((c) => c.path === "/api/project/h5-files")).toHaveLength(3);
  });

  it("drops a late scan answer when a newer rescan was started", async () => {
    const slow: Deferred<Response> = deferred();
    let n = 0;
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => {
        n += 1;
        if (n === 2) return slow.promise;
        return json(scan([h5file({ name: n === 1 ? "first.h5" : "newest.h5" })]));
      },
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));

    act(() => result.current.rescan());
    act(() => result.current.rescan());
    await waitFor(() => expect(result.current.scan?.files[0]?.name).toBe("newest.h5"));

    await act(async () => {
      slow.resolve(json(scan([h5file({ name: "stale.h5" })])));
      await slow.promise;
    });
    expect(result.current.scan?.files[0]?.name).toBe("newest.h5");
  });

  it("drops a late inspection for a file the user already left", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan([])),
      "GET /api/project/h5": (c) =>
        c.query.get("path") === "a.h5" ? slow.promise : json(inspection({ file_name: "b.h5" })),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));

    act(() => result.current.selectFile("a.h5"));
    expect(result.current.selectedFile).toBe("a.h5");
    expect(result.current.inspectionStatus).toBe("loading");
    act(() => result.current.selectFile("b.h5"));
    await waitFor(() => expect(result.current.inspection?.file_name).toBe("b.h5"));

    await act(async () => {
      slow.resolve(json(inspection({ file_name: "a.h5" })));
      await slow.promise;
    });
    expect(result.current.selectedFile).toBe("b.h5");
    expect(result.current.inspection?.file_name).toBe("b.h5");
  });

  it("refuses a path with a parent reference, maps inspection errors and clears with null", async () => {
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan([])),
      "GET /api/project/h5": () => errorResponse(415),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));

    act(() => result.current.selectFile("../outside.h5"));
    expect(calls.some((c) => c.path === "/api/project/h5")).toBe(false);

    act(() => result.current.selectFile("sub/x.h5"));
    await waitFor(() => expect(result.current.inspectionStatus).toBe("error"));
    expect(result.current.inspectionError).toBe("Not an HDF5 file");

    act(() => result.current.selectFile(null));
    expect(result.current.selectedFile).toBeNull();
    expect(result.current.inspectionStatus).toBe("idle");
  });

  it("closing resets everything, sends JSON content type, and drops answers still in flight", async () => {
    const slowInspection: Deferred<Response> = deferred();
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan([])),
      "GET /api/project/h5": () => slowInspection.promise,
      "POST /api/project/close": () => json({ closed: true }),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));
    act(() => result.current.selectFile("f.h5"));

    await act(async () => {
      await result.current.closeProject();
    });
    expect(calls.find((c) => c.path === "/api/project/close")?.contentType).toBe("application/json");
    expect(result.current.project).toBeNull();
    expect(result.current.projectStatus).toBe("idle");
    expect(result.current.projectError).toBeNull();
    expect(result.current.scan).toBeNull();
    expect(result.current.selectedFile).toBeNull();

    await act(async () => {
      slowInspection.resolve(json(inspection()));
      await slowInspection.promise;
    });
    expect(result.current.inspection).toBeNull();
    expect(result.current.selectedFile).toBeNull();
  });

  it("opening another project resets the state below it and drops the old project's late scan", async () => {
    const slow: Deferred<Response> = deferred();
    const other = { ...summary, name: "Other" };
    let scans = 0;
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => {
        scans += 1;
        return scans === 2 ? slow.promise : json(scan([h5file({ name: scans === 1 ? "old.h5" : "new.h5" })]));
      },
      "POST /api/project/open": () => json(other),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.scanStatus).toBe("ok"));
    act(() => result.current.rescan());
    act(() => result.current.selectFile("old.h5"));

    await act(async () => {
      await result.current.openProject("/other");
    });
    await waitFor(() => expect(result.current.scan?.files[0]?.name).toBe("new.h5"));
    expect(result.current.project?.name).toBe("Other");
    expect(result.current.selectedFile).toBeNull();

    await act(async () => {
      slow.resolve(json(scan([h5file({ name: "stale-old-project.h5" })])));
      await slow.promise;
    });
    expect(result.current.scan?.files.map((f) => f.name)).toEqual(["new.h5"]);
  });

  it("keeps only the newest of two open requests", async () => {
    const first: Deferred<Response> = deferred();
    let n = 0;
    stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => {
        n += 1;
        return n === 1 ? first.promise : json({ ...summary, name: "Second" });
      },
      "GET /api/project/h5-files": () => json(scan([])),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));

    act(() => {
      void result.current.openProject("/one");
    });
    await act(async () => {
      await result.current.openProject("/two");
    });
    expect(result.current.project?.name).toBe("Second");

    await act(async () => {
      first.resolve(json({ ...summary, name: "First" }));
      await first.promise;
    });
    expect(result.current.project?.name).toBe("Second");
  });

  it("makes no state update after unmount", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({ "GET /api/project": () => slow.promise });
    const { unmount } = renderHook(() => useProject());
    unmount();
    await act(async () => {
      slow.resolve(json(summary));
      await slow.promise;
    });
    // The afterEach hook asserts that React logged nothing.
  });

  it("ignores a late project summary that arrives after an open succeeded", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project": () => slow.promise,
      "POST /api/project/open": () => json({ ...summary, name: "Opened" }),
      "GET /api/project/h5-files": () => json(scan([])),
    });
    const { result } = renderHook(() => useProject());
    await act(async () => {
      await result.current.openProject("/p");
    });
    await act(async () => {
      slow.resolve(errorResponse(404));
      await slow.promise;
    });
    expect(result.current.project?.name).toBe("Opened");
  });
});
