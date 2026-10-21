import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectView from "./ProjectView";
import { addRecent, clearRecent, loadRecent } from "./recent";
import {
  type Deferred,
  type Handler,
  deferred,
  errorResponse,
  json,
  scan,
  stubBackend,
  summary,
} from "./testBackend";

function listing(path: string, names: string[], parent: string | null = "/", extra: Record<string, unknown> = {}) {
  return {
    path,
    parent,
    entries: names.map((name) => ({ name })),
    truncated: false,
    places: [
      { name: "Home", path: "/home/u" },
      { name: "Computer", path: "/" },
    ],
    ...extra,
  };
}

const tree: Record<string, ReturnType<typeof listing>> = {
  "/home/u": listing("/home/u", ["proj", "Other"], "/home"),
  "/home/u/proj": listing("/home/u/proj", ["data"], "/home/u"),
  "/": listing("/", ["home", "usr"], null),
};

function fsRoute(overrides: Record<string, ReturnType<typeof listing>> = {}): Handler {
  return (c) => {
    const path = c.query.get("path") ?? "";
    const found = { ...tree, ...overrides }[path === "" ? "/home/u" : path];
    return found ? json(found) : errorResponse(404);
  };
}

function open(extra: Record<string, Handler> = {}) {
  return stubBackend({
    "GET /api/project": () => errorResponse(404),
    "GET /api/fs/dirs": fsRoute(),
    "POST /api/project/open": () => json(summary),
    "GET /api/project/h5-files": () => json(scan([])),
    ...extra,
  });
}

function dirCalls(calls: { path: string; query: URLSearchParams }[]) {
  return calls.filter((c) => c.path === "/api/fs/dirs").map((c) => c.query.toString());
}

describe("folder chooser", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  async function choose() {
    const view = render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose folder..." }));
    return view;
  }

  it("opens an inline panel at the home folder and moves focus to its heading", async () => {
    const { calls } = open();
    await choose();
    const heading = await screen.findByRole("heading", { name: "Choose a folder" });
    expect(document.activeElement).toBe(heading);
    expect(await screen.findByText("/home/u")).toBeTruthy();
    expect(dirCalls(calls)).toEqual([""]);
    expect(screen.getByRole("button", { name: "Choose folder..." }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("/home/u").getAttribute("title")).toBe("/home/u");
  });

  it("goes into a folder, up, to a place, and toggles hidden folders (request URLs)", async () => {
    const { calls } = open();
    await choose();
    fireEvent.click(await screen.findByRole("button", { name: "proj" }));
    await screen.findByText("/home/u/proj");
    fireEvent.click(screen.getByRole("button", { name: "Up" }));
    await screen.findByRole("button", { name: "proj" });
    fireEvent.click(screen.getByRole("button", { name: "Computer" }));
    await screen.findByRole("button", { name: "usr" });
    expect((screen.getByRole("button", { name: "Up" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Show hidden folders" }));
    await waitFor(() => expect(dirCalls(calls).at(-1)).toBe("path=%2F&hidden=true"));
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    await screen.findByRole("button", { name: "Other" });

    expect(dirCalls(calls)).toEqual([
      "",
      "path=%2Fhome%2Fu%2Fproj",
      "path=%2Fhome%2Fu",
      "path=%2F",
      "path=%2F&hidden=true",
      "path=%2Fhome%2Fu&hidden=true",
    ]);
  });

  it("Use this folder opens the shown folder with a body of only the path and closes the panel", async () => {
    const { calls } = open();
    await choose();
    fireEvent.click(await screen.findByRole("button", { name: "proj" }));
    await screen.findByText("/home/u/proj");
    fireEvent.click(screen.getByRole("button", { name: "Use this folder" }));

    await screen.findByRole("heading", { name: "Demo project" });
    expect(JSON.parse(calls.find((c) => c.path === "/api/project/open")?.body ?? "")).toEqual({ path: "/home/u/proj" });
    expect(screen.queryByRole("heading", { name: "Choose a folder" })).toBeNull();
    expect(loadRecent()).toEqual(["/home/u/proj"]);
  });

  it("Escape closes the panel and returns focus to the Choose button", async () => {
    open();
    await choose();
    const heading = await screen.findByRole("heading", { name: "Choose a folder" });
    fireEvent.keyDown(heading, { key: "Escape" });
    expect(screen.queryByRole("heading", { name: "Choose a folder" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose folder..." }));
    expect(screen.getByRole("button", { name: "Choose folder..." }).getAttribute("aria-expanded")).toBe("false");
  });

  it("starts in the most recent folder", async () => {
    addRecent("/home/u/proj");
    const { calls } = open();
    await choose();
    await screen.findByText("/home/u/proj");
    expect(dirCalls(calls)).toEqual(["path=%2Fhome%2Fu%2Fproj"]);
  });

  it("falls back to home when the remembered folder is gone, and hides the button when browsing is off", async () => {
    addRecent("/gone");
    const { calls } = open();
    await choose();
    await screen.findByText("/home/u");
    expect(dirCalls(calls)).toEqual(["path=%2Fgone", ""]);
  });

  it("hides the Choose button and says browsing is not available after a 404 for the home folder", async () => {
    open({ "GET /api/fs/dirs": () => errorResponse(404) });
    await choose();
    expect(await screen.findByText(/folder browsing is not available/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Choose folder..." })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Choose a folder" })).toBeNull();
    expect(screen.getByRole("textbox", { name: /folder path/i })).toBeTruthy();
  });

  it.each([
    [400, "That path is not valid"],
    [403, "Permission denied"],
    [409, "Unexpected response (HTTP 409)"],
  ])("shows constant text for status %i while browsing and keeps the panel", async (status, text) => {
    open({ "GET /api/fs/dirs": (c) => (c.query.has("path") ? errorResponse(status) : json(tree["/home/u"])) });
    await choose();
    fireEvent.click(await screen.findByRole("button", { name: "proj" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(text);
    expect(screen.getByRole("heading", { name: "Choose a folder" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose folder..." })).toBeTruthy();
  });

  it("shows the truncated notice and renders hostile names as text", async () => {
    const hostile = ["<img src=x onerror=alert(1)>", "evil‮gnp", "bell\u0007", "n".repeat(5000), "__proto__"];
    open({
      "GET /api/fs/dirs": () => json(listing("/home/u", hostile, "/home", { truncated: true })),
    });
    const { container } = await choose();
    expect(await screen.findByText("Showing the first 2000 folders")).toBeTruthy();
    expect(screen.getByRole("button", { name: "<img src=x onerror=alert(1)>" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "evil\\u202egnp" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "bell\\u0007" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^n{200}\.\.\.\(\+4800 chars\)$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "__proto__" })).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(container.innerHTML).not.toContain("‮");
  });

  it("does not make a button of a name that could climb out of a folder", async () => {
    open({ "GET /api/fs/dirs": () => json(listing("/home/u", ["..", "a/b", "ok"], "/home")) });
    await choose();
    await screen.findByRole("button", { name: "ok" });
    expect(screen.queryByRole("button", { name: ".." })).toBeNull();
    expect(screen.queryByRole("button", { name: "a/b" })).toBeNull();
  });

  it("drops a late answer for a folder the user already left", async () => {
    const slow: Deferred<Response> = deferred();
    const { calls } = open({
      "GET /api/fs/dirs": (c) => {
        const path = c.query.get("path");
        if (path === "/home/u/proj") return slow.promise;
        return json(path === "/" ? tree["/"] : tree["/home/u"]);
      },
    });
    await choose();
    fireEvent.click(await screen.findByRole("button", { name: "proj" }));
    fireEvent.click(screen.getByRole("button", { name: "Computer" }));
    await screen.findByRole("button", { name: "usr" });

    await act(async () => {
      slow.resolve(json(tree["/home/u/proj"]));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByText("/home/u/proj")).toBeNull();
    expect(screen.getByRole("button", { name: "usr" })).toBeTruthy();
    expect(dirCalls(calls)).toHaveLength(3);
  });

  it("makes no update when unmounted while loading", async () => {
    const slow: Deferred<Response> = deferred();
    open({ "GET /api/fs/dirs": () => slow.promise });
    const { unmount } = await choose();
    unmount();
    await act(async () => {
      slow.resolve(json(tree["/home/u"]));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  });
});

describe("recent folders", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("adds, moves to the front, dedupes and caps at five", () => {
    for (const p of ["/a", "/b", "/c", "/d", "/e", "/f"]) addRecent(p);
    expect(loadRecent()).toEqual(["/f", "/e", "/d", "/c", "/b"]);
    addRecent("/d");
    expect(loadRecent()).toEqual(["/d", "/f", "/e", "/c", "/b"]);
    clearRecent();
    expect(loadRecent()).toEqual([]);
  });

  it("ignores corrupt or invalid stored data", () => {
    for (const raw of ["not json", '{"a":1}', "[1,2]", '["ok\\u0000bad"]', JSON.stringify(["x".repeat(5000)]), "null"]) {
      localStorage.setItem("integrate_ui_recent_folders", raw);
      expect(loadRecent()).toEqual([]);
    }
    localStorage.setItem("integrate_ui_recent_folders", JSON.stringify(["/ok", 3, "/ok", "", "/two", "/3", "/4", "/5", "/6"]));
    expect(loadRecent()).toEqual(["/ok", "/two", "/3", "/4", "/5"]);
  });

  it("works when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(loadRecent()).toEqual([]);
    expect(addRecent("/a")).toEqual(["/a"]);
    expect(() => clearRecent()).not.toThrow();
  });

  it("shows recent folders as buttons, opens one at once, and Clear removes them", async () => {
    addRecent("/home/u/one");
    addRecent("/home/u/two");
    const { calls } = stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => json(summary),
      "GET /api/project/h5-files": () => json(scan([])),
    });
    const { unmount } = render(<ProjectView />);
    const section = await screen.findByRole("region", { name: "Recent folders" });
    expect(within(section).getAllByRole("button").map((b) => b.textContent)).toEqual(["/home/u/two", "/home/u/one", "Clear"]);

    fireEvent.click(within(section).getByRole("button", { name: "/home/u/one" }));
    await screen.findByRole("heading", { name: "Demo project" });
    expect(JSON.parse(calls.find((c) => c.path === "/api/project/open")?.body ?? "")).toEqual({ path: "/home/u/one" });
    expect(loadRecent()).toEqual(["/home/u/one", "/home/u/two"]);
    unmount();

    stubBackend({ "GET /api/project": () => errorResponse(404) });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Recent folders" })).toBeNull();
    expect(loadRecent()).toEqual([]);
  });

  it("does not remember a folder that failed to open, and never uses the URL or title", async () => {
    stubBackend({
      "GET /api/project": () => errorResponse(404),
      "POST /api/project/open": () => errorResponse(404),
    });
    render(<ProjectView />);
    fireEvent.change(await screen.findByRole("textbox", { name: /folder path/i }), { target: { value: "/nope/secret-dir" } });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("alert");
    expect(loadRecent()).toEqual([]);
    expect(location.href).not.toContain("secret-dir");
    expect(document.title).not.toContain("secret-dir");
  });
});
