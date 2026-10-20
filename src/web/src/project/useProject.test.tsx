import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToken, resetAuthState, storeToken } from "../api/token";
import { useProject } from "./useProject";
import {
  type Deferred,
  deferred,
  entry,
  errorResponse,
  inspection,
  json,
  listing,
  stubBackend,
  summary,
} from "./testBackend";

const OPEN_BODY_PATH = "/home/someone/secret-project";

describe("useProject", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetAuthState();
    storeToken("hook-test-token-0123456789");
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    // Any React warning (act, unmounted update) goes through console.error.
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    clearToken();
    resetAuthState();
  });

  it("shows no project on a 404 and requests no listing", async () => {
    const { calls } = stubBackend({ "GET /api/project": () => errorResponse(404) });
    const { result } = renderHook(() => useProject());
    expect(result.current.projectStatus).toBe("loading");

    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));
    expect(result.current.project).toBeNull();
    expect(calls.map((c) => c.path)).toEqual(["/api/project"]);
  });

  it("adopts an already open project and lists its root without a dir parameter", async () => {
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": () => json(listing([entry({ name: "a.h5", is_h5: true })])),
    });
    const { result } = renderHook(() => useProject());

    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));
    expect(result.current.project).toEqual(summary);
    expect(result.current.dir).toBe("");
    expect(result.current.listing?.entries[0]?.name).toBe("a.h5");
    const filesCall = calls.find((c) => c.path === "/api/project/files");
    expect(filesCall?.query.has("dir")).toBe(false);
  });

  it("opens a project, sending the name only when it is not empty", async () => {
    const { calls } = stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => json(summary),
      "GET /api/project/files": () => json(listing([])),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));

    await act(async () => {
      await result.current.openProject(OPEN_BODY_PATH, true, "   ");
    });
    expect(JSON.parse(calls.find((c) => c.path === "/api/project/open")?.body ?? "")).toEqual({
      path: OPEN_BODY_PATH,
      create: true,
    });

    await act(async () => {
      await result.current.openProject(OPEN_BODY_PATH, true, "My project");
    });
    const opens = calls.filter((c) => c.path === "/api/project/open");
    expect(JSON.parse(opens[1]?.body ?? "")).toEqual({ path: OPEN_BODY_PATH, create: true, name: "My project" });
    expect(result.current.project).toEqual(summary);
    expect(result.current.openStatus).toBe("ok");
  });

  it("maps open errors by status and keeps the previous state usable", async () => {
    stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => errorResponse(409),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));

    await act(async () => {
      await result.current.openProject("/x", false, "");
    });
    expect(result.current.openStatus).toBe("error");
    expect(result.current.openError).toBe("Not an integrate-ui project (tick Create to make one here)");
    expect(result.current.project).toBeNull();
  });

  it("shows Backend unavailable on a network failure and sets no error on a 401", async () => {
    stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => {
        throw new TypeError("connection refused");
      },
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));
    await act(async () => {
      await result.current.openProject("/x", false, "");
    });
    expect(result.current.openError).toBe("Backend unavailable");

    stubBackend({ "POST /api/project/open": () => json({ detail: "missing or invalid token" }, 401) });
    await act(async () => {
      await result.current.openProject("/x", false, "");
    });
    expect(result.current.openStatus).toBe("error");
    expect(result.current.openError).toBeNull();
  });

  it("navigates with joined relative paths and refuses a parent reference", async () => {
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": (c) =>
        json(listing([entry({ name: c.query.get("dir") ?? "root" })])),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));

    await act(async () => {
      result.current.openDir("data/sub");
    });
    await waitFor(() => expect(result.current.listing?.entries[0]?.name).toBe("data/sub"));
    expect(result.current.dir).toBe("data/sub");

    const before = calls.length;
    await act(async () => {
      result.current.openDir("../outside");
      result.current.openDir("/abs");
    });
    expect(calls.length).toBe(before);
    expect(result.current.dir).toBe("data/sub");
  });

  it("drops a late folder listing for a folder the user already left", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": (c) => {
        const dir = c.query.get("dir");
        if (dir === "a") return slow.promise;
        return json(listing([entry({ name: dir ?? "root-file" })]));
      },
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));

    act(() => result.current.openDir("a"));
    act(() => result.current.openDir("b"));
    await waitFor(() => expect(result.current.listing?.entries[0]?.name).toBe("b"));

    await act(async () => {
      slow.resolve(json(listing([entry({ name: "from-a" })])));
      await slow.promise;
    });
    expect(result.current.dir).toBe("b");
    expect(result.current.listing?.entries[0]?.name).toBe("b");
  });

  it("drops a late inspection for a file the user already left", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": () => json(listing([])),
      "GET /api/project/h5": (c) =>
        c.query.get("path") === "a.h5" ? slow.promise : json(inspection({ file_name: "b.h5" })),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));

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

  it("maps inspection errors and clears the selection with null", async () => {
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": () => json(listing([])),
      "GET /api/project/h5": () => errorResponse(415),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));

    act(() => result.current.selectFile("x.h5"));
    await waitFor(() => expect(result.current.inspectionStatus).toBe("error"));
    expect(result.current.inspectionError).toBe("Not an HDF5 file");

    act(() => result.current.selectFile(null));
    expect(result.current.selectedFile).toBeNull();
    expect(result.current.inspectionStatus).toBe("idle");
    expect(result.current.inspectionError).toBeNull();
  });

  it("closing resets everything and drops answers still in flight", async () => {
    const slowListing: Deferred<Response> = deferred();
    const slowInspection: Deferred<Response> = deferred();
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": (c) => (c.query.has("dir") ? slowListing.promise : json(listing([]))),
      "GET /api/project/h5": () => slowInspection.promise,
      "POST /api/project/close": () => json({ closed: true }),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));
    act(() => result.current.openDir("a"));
    act(() => result.current.selectFile("f.h5"));

    await act(async () => {
      await result.current.closeProject();
    });
    expect(result.current.project).toBeNull();
    expect(result.current.projectStatus).toBe("idle");
    expect(result.current.dir).toBe("");
    expect(result.current.listing).toBeNull();
    expect(result.current.selectedFile).toBeNull();
    expect(result.current.inspection).toBeNull();
    expect(calls.some((c) => c.path === "/api/project/close" && c.method === "POST")).toBe(true);

    await act(async () => {
      slowListing.resolve(json(listing([entry({ name: "late" })])));
      slowInspection.resolve(json(inspection()));
      await Promise.all([slowListing.promise, slowInspection.promise]);
    });
    expect(result.current.listing).toBeNull();
    expect(result.current.inspection).toBeNull();
    expect(result.current.selectedFile).toBeNull();
  });

  it("opening another project resets the state below it and drops the old project's late answers", async () => {
    const slow: Deferred<Response> = deferred();
    const other = { ...summary, name: "Other", folder_name: "other-folder" };
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": (c) => {
        if (c.query.get("dir") === "old-sub") return slow.promise;
        return json(listing([entry({ name: "root-file" })]));
      },
      "POST /api/project/open": () => json(other),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));
    act(() => result.current.openDir("old-sub"));
    act(() => result.current.selectFile("old-sub/x.h5"));

    await act(async () => {
      await result.current.openProject("/other", false, "");
    });
    await waitFor(() => expect(result.current.listingStatus).toBe("ok"));
    expect(result.current.project?.name).toBe("Other");
    expect(result.current.dir).toBe("");
    expect(result.current.selectedFile).toBeNull();

    await act(async () => {
      slow.resolve(json(listing([entry({ name: "stale-from-old-project" })])));
      await slow.promise;
    });
    expect(result.current.listing?.entries.map((e) => e.name)).toEqual(["root-file"]);
  });

  it("keeps only the newest of two open requests", async () => {
    const first: Deferred<Response> = deferred();
    const second = { ...summary, name: "Second" };
    let n = 0;
    stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => {
        n += 1;
        return n === 1 ? first.promise : json(second);
      },
      "GET /api/project/files": () => json(listing([])),
    });
    const { result } = renderHook(() => useProject());
    await waitFor(() => expect(result.current.projectStatus).toBe("idle"));

    act(() => {
      void result.current.openProject("/one", false, "");
    });
    await act(async () => {
      await result.current.openProject("/two", false, "");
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
    const opened = { ...summary, name: "Opened" };
    stubBackend({
      "GET /api/project": () => slow.promise,
      "POST /api/project/open": () => json(opened),
      "GET /api/project/files": () => json(listing([])),
    });
    const { result } = renderHook(() => useProject());
    await act(async () => {
      await result.current.openProject("/p", false, "");
    });
    await act(async () => {
      slow.resolve(errorResponse(404));
      await slow.promise;
    });
    expect(result.current.project?.name).toBe("Opened");
  });
});
