import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToken, resetAuthState, storeToken } from "../api/token";
import ProjectView from "./ProjectView";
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

const TYPED_PATH = "/home/someone/very-private-project";

function openForm(path = TYPED_PATH) {
  fireEvent.change(screen.getByRole("textbox", { name: /project folder/i }), { target: { value: path } });
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
}

function itemFor(name: string): HTMLElement {
  const item = screen.getAllByRole("listitem").find((li) => li.textContent?.startsWith(name));
  if (!item) throw new Error(`no list item for ${name}`);
  return item;
}

const rootEntries = [
  entry({ name: "raw", kind: "dir", size: null, modified: null }),
  entry({ name: "results", kind: "dir", size: null, modified: null }),
  entry({ name: "DATA_a.h5", is_h5: true, role: "data", size: 2048 }),
  entry({ name: "notes.txt" }),
  entry({ name: "link-to-elsewhere", kind: "other", size: null, modified: null }),
];

describe("ProjectView", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetAuthState();
    storeToken("view-test-token-0123456789");
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    clearToken();
    resetAuthState();
  });

  describe("opening", () => {
    it("shows the open form when no project is open", async () => {
      stubBackend({ "GET /api/project": () => errorResponse(404) });
      render(<ProjectView />);

      expect(await screen.findByRole("textbox", { name: /project folder/i })).toBeTruthy();
      expect(screen.getByRole("checkbox", { name: "Create" })).toBeTruthy();
      expect(screen.getByRole("textbox", { name: /name/i })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Open project" })).toBeTruthy();
    });

    it("shows the summary and the root listing when a project is already open", async () => {
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () => json(listing(rootEntries)),
      });
      render(<ProjectView />);

      expect(await screen.findByRole("heading", { name: "Demo project" })).toBeTruthy();
      expect(screen.getByText(/demo-folder/)).toBeTruthy();
      expect(screen.getByText(/3 registered files/)).toBeTruthy();
      expect(await screen.findByRole("button", { name: "raw" })).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: /project folder/i })).toBeNull();
    });

    it("submits path, create and name, and sends no name when it is empty", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => json(summary),
        "GET /api/project/files": () => json(listing([])),
      });
      render(<ProjectView />);
      await screen.findByRole("textbox", { name: /project folder/i });

      openForm();
      fireEvent.click(screen.getByRole("checkbox", { name: "Create" }));
      submit();
      await screen.findByRole("heading", { name: "Demo project" });

      const open = calls.find((c) => c.path === "/api/project/open");
      expect(JSON.parse(open?.body ?? "")).toEqual({ path: TYPED_PATH, create: true });
    });

    it("sends the name when the project is created with one", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => json(summary),
        "GET /api/project/files": () => json(listing([])),
      });
      render(<ProjectView />);
      await screen.findByRole("textbox", { name: /project folder/i });

      openForm();
      fireEvent.click(screen.getByRole("checkbox", { name: "Create" }));
      fireEvent.change(screen.getByRole("textbox", { name: /name/i }), { target: { value: "Field survey" } });
      submit();
      await screen.findByRole("heading", { name: "Demo project" });

      const open = calls.find((c) => c.path === "/api/project/open");
      expect(JSON.parse(open?.body ?? "")).toEqual({ path: TYPED_PATH, create: true, name: "Field survey" });
    });

    it.each([
      [400, "That path is not valid"],
      [403, "Permission denied"],
      [404, "Not found"],
      [409, "Not an integrate-ui project (tick Create to make one here)"],
      [422, "Invalid request"],
      [503, "The INTEGRATE library is not available"],
    ])("shows the mapped text for open status %i and no server text", async (status, text) => {
      stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => errorResponse(status),
      });
      const { container } = render(<ProjectView />);
      await screen.findByRole("textbox", { name: /project folder/i });

      openForm();
      submit();

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(text);
      expect(container.innerHTML).not.toContain("server text");
      // The form stays usable after an error.
      expect((screen.getByRole("button", { name: "Open project" }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole("textbox", { name: /project folder/i }) as HTMLInputElement).value).toBe(TYPED_PATH);
    });

    it("shows Backend unavailable when the request fails and renders nothing for a 401", async () => {
      stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => {
          throw new TypeError("connection refused");
        },
      });
      render(<ProjectView />);
      await screen.findByRole("textbox", { name: /project folder/i });
      openForm();
      submit();
      expect((await screen.findByRole("alert")).textContent).toBe("Backend unavailable");

      stubBackend({ "POST /api/project/open": () => json({ detail: "missing or invalid token" }, 401) });
      submit();
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });

    it("does not submit an empty path and disables the button while the request runs", async () => {
      const slow: Deferred<Response> = deferred();
      const { calls } = stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => slow.promise,
        "GET /api/project/files": () => json(listing([])),
      });
      render(<ProjectView />);
      await screen.findByRole("textbox", { name: /project folder/i });

      submit();
      expect(calls.filter((c) => c.path === "/api/project/open")).toHaveLength(0);

      openForm();
      submit();
      await waitFor(() =>
        expect((screen.getByRole("button", { name: /opening/i }) as HTMLButtonElement).disabled).toBe(true),
      );
      slow.resolve(json(summary));
      await screen.findByRole("heading", { name: "Demo project" });
    });
  });

  describe("file browser", () => {
    async function openWithRoot(entries = rootEntries) {
      const backend = stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": (c) => {
          const dir = c.query.get("dir");
          if (dir === "raw") return json(listing([entry({ name: "line1.h5", is_h5: true, role: "data" })]));
          if (dir === "raw/deep") return json(listing([entry({ name: "deep.h5", is_h5: true })]));
          return json(listing(entries));
        },
        "GET /api/project/h5": () => json(inspection()),
      });
      const view = render(<ProjectView />);
      await screen.findAllByRole("listitem");
      return { ...backend, ...view };
    }

    it("lists directories first, then files, then other entries, keeping API order inside each kind", async () => {
      await openWithRoot([
        entry({ name: "a.txt" }),
        entry({ name: "z-dir", kind: "dir", size: null, modified: null }),
        entry({ name: "b-link", kind: "other", size: null, modified: null }),
        entry({ name: "b.txt" }),
        entry({ name: "a-dir", kind: "dir", size: null, modified: null }),
      ]);
      const items = screen.getAllByRole("listitem");
      const expected = ["z-dir", "a-dir", "a.txt", "b.txt", "b-link"];
      expect(expected.map((name) => items.findIndex((li) => li.textContent?.startsWith(name)))).toEqual([0, 1, 2, 3, 4]);
    });

    it("shows size, modified date and a role badge for .h5 files", async () => {
      await openWithRoot();
      const row = within(itemFor("DATA_a.h5"));
      expect(row.getByText("HDF5")).toBeTruthy();
      expect(row.getByText("DATA")).toBeTruthy();
      expect(row.getByText("2.0 KiB")).toBeTruthy();
      expect(row.getByText("2026-10-19 08:30 UTC")).toBeTruthy();
      expect(within(itemFor("notes.txt")).queryByText("HDF5")).toBeNull();
    });

    it("does not make other entries clickable and says they are not followed", async () => {
      await openWithRoot();
      expect(screen.queryByRole("button", { name: "link-to-elsewhere" })).toBeNull();
      expect(within(itemFor("link-to-elsewhere")).getByText("not followed")).toBeTruthy();
    });

    it("navigates into a folder, shows a breadcrumb and goes back with the root button", async () => {
      const { calls } = await openWithRoot();

      fireEvent.click(screen.getByRole("button", { name: "raw" }));
      expect(await screen.findByRole("button", { name: "line1.h5" })).toBeTruthy();
      const crumbs = screen.getByRole("navigation", { name: /folder path/i });
      expect(within(crumbs).getByRole("button", { name: "Project root" })).toBeTruthy();
      expect(within(crumbs).getByRole("button", { name: "raw" })).toBeTruthy();
      const rawCall = calls.filter((c) => c.path === "/api/project/files").at(-1);
      expect(rawCall?.query.get("dir")).toBe("raw");

      fireEvent.click(within(crumbs).getByRole("button", { name: "Project root" }));
      expect(await screen.findByRole("button", { name: "results" })).toBeTruthy();
      const rootCall = calls.filter((c) => c.path === "/api/project/files").at(-1);
      expect(rootCall?.query.has("dir")).toBe(false);
    });

    it("joins nested folders with a slash and never sends a parent reference", async () => {
      const { calls } = await openWithRoot([
        entry({ name: "raw", kind: "dir", size: null, modified: null }),
        entry({ name: "..", kind: "dir", size: null, modified: null }),
      ]);
      expect(screen.queryByRole("button", { name: ".." })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "raw" }));
      await screen.findByRole("button", { name: "line1.h5" });
      for (const call of calls) expect(call.url).not.toContain("..");
    });

    it("marks the selected .h5 file with aria-current and keeps non-HDF5 files out of the buttons", async () => {
      await openWithRoot();
      expect(screen.queryByRole("button", { name: "notes.txt" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "DATA_a.h5" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "DATA_a.h5" }).getAttribute("aria-current")).toBe("true"),
      );
    });

    it("shows a mapped error when a folder cannot be listed and stays navigable", async () => {
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": (c) =>
          c.query.has("dir") ? errorResponse(403) : json(listing([entry({ name: "locked", kind: "dir" })])),
      });
      render(<ProjectView />);
      fireEvent.click(await screen.findByRole("button", { name: "locked" }));

      expect((await screen.findByRole("alert")).textContent).toBe("Permission denied");
      fireEvent.click(screen.getByRole("button", { name: "Project root" }));
      expect(await screen.findByRole("button", { name: "locked" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("says when the server truncated the listing", async () => {
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () => json(listing([entry({ name: "a.txt" })], true)),
      });
      render(<ProjectView />);
      expect(await screen.findByText(/list truncated by the server/i)).toBeTruthy();
    });

    it("drops a late listing for a folder the user already left", async () => {
      const slow: Deferred<Response> = deferred();
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": (c) => {
          const dir = c.query.get("dir");
          if (dir === "slow") return slow.promise;
          if (dir === "fast") return json(listing([entry({ name: "fast-file.txt" })]));
          return json(
            listing([
              entry({ name: "slow", kind: "dir", size: null, modified: null }),
              entry({ name: "fast", kind: "dir", size: null, modified: null }),
            ]),
          );
        },
      });
      render(<ProjectView />);
      fireEvent.click(await screen.findByRole("button", { name: "slow" }));
      fireEvent.click(screen.getByRole("button", { name: "Project root" }));
      fireEvent.click(await screen.findByRole("button", { name: "fast" }));
      expect(await screen.findByText("fast-file.txt")).toBeTruthy();

      slow.resolve(json(listing([entry({ name: "slow-file.txt" })])));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByText("slow-file.txt")).toBeNull();
      expect(screen.getByText("fast-file.txt")).toBeTruthy();
    });
  });

  describe("closing", () => {
    it("closes the project and returns to the open form", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () => json(listing(rootEntries)),
        "POST /api/project/close": () => json({ closed: true }),
      });
      render(<ProjectView />);
      await screen.findByRole("button", { name: "raw" });

      fireEvent.click(screen.getByRole("button", { name: "Close project" }));

      expect(await screen.findByRole("textbox", { name: /project folder/i })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Demo project" })).toBeNull();
      expect(screen.queryByRole("button", { name: "raw" })).toBeNull();
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/project/close")).toBe(true);
      // The backend answers 415 to a mutating request without a JSON content type (the stub does too).
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  describe("no path leaks (Review Focus 7)", () => {
    it("never shows the typed path after open and never sends it again", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => json(summary),
        "GET /api/project/files": () => json(listing(rootEntries)),
        "GET /api/project/h5": () => json(inspection()),
      });
      const { container } = render(<ProjectView />);
      await screen.findByRole("textbox", { name: /project folder/i });
      openForm();
      submit();
      await screen.findByRole("button", { name: "raw" });
      fireEvent.click(screen.getByRole("button", { name: "raw" }));
      fireEvent.click(await screen.findByRole("button", { name: "Project root" }));
      fireEvent.click(await screen.findByRole("button", { name: "DATA_a.h5" }));
      await waitFor(() => expect(calls.some((c) => c.path === "/api/project/h5")).toBe(true));

      expect(container.innerHTML).not.toContain(TYPED_PATH);
      expect(container.textContent).not.toContain("very-private-project");
      expect(screen.queryByDisplayValue(TYPED_PATH)).toBeNull();
      expect(document.title).not.toContain("private");
      expect(location.href).not.toContain("private");
      for (const call of calls) {
        if (call.path === "/api/project/open") continue;
        expect(call.url).not.toContain("private");
        expect(call.body).not.toContain("private");
      }
      expect(JSON.stringify({ ...sessionStorage })).not.toContain("private");
      expect(JSON.stringify({ ...localStorage })).not.toContain("private");
    });
  });

  describe("hostile data (Review Focus 3)", () => {
    it("renders hostile names as inert text", async () => {
      const hostile = [
        "<img src=x onerror=alert(1)>.h5",
        "__proto__",
        "constructor",
        "bell\u0007.h5",
        "evil‮gnp.h5",
      ];
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () =>
          json(listing(hostile.map((name) => entry({ name, is_h5: true, role: "other" })))),
      });
      const { container } = render(<ProjectView />);

      expect(await screen.findByRole("button", { name: "<img src=x onerror=alert(1)>.h5" })).toBeTruthy();
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByRole("button", { name: "__proto__" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "constructor" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "bell\\u0007.h5" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "evil\\u202egnp.h5" })).toBeTruthy();
      expect(container.innerHTML).not.toContain("‮");
    });

    it("sends the real name when a file with an odd name is selected", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () => json(listing([entry({ name: "evil‮gnp.h5", is_h5: true })])),
        "GET /api/project/h5": () => json(inspection()),
      });
      render(<ProjectView />);
      fireEvent.click(await screen.findByRole("button", { name: "evil\\u202egnp.h5" }));
      await waitFor(() => expect(calls.some((c) => c.path === "/api/project/h5")).toBe(true));
      expect(calls.find((c) => c.path === "/api/project/h5")?.query.get("path")).toBe("evil‮gnp.h5");
    });

    it("cuts a 5000-entry listing to 200 rows with an explicit line and a way to see more", async () => {
      const many = Array.from({ length: 5000 }, (_, i) => entry({ name: `file-${i}.txt` }));
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () => json(listing(many)),
      });
      render(<ProjectView />);

      expect(await screen.findByText("showing first 200 of 5000")).toBeTruthy();
      expect(screen.getAllByRole("listitem")).toHaveLength(200);

      fireEvent.click(screen.getByRole("button", { name: "Show 200 more" }));
      expect(screen.getAllByRole("listitem")).toHaveLength(400);
      expect(screen.getByText("showing first 400 of 5000")).toBeTruthy();
    });

    it("truncates an enormous file name", async () => {
      const long = `${"n".repeat(10_000)}.h5`;
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () => json(listing([entry({ name: long, is_h5: true })])),
      });
      const { container } = render(<ProjectView />);
      await screen.findByRole("button", { name: /^n{200}\.\.\.\(\+\d+ chars\)$/ });
      expect(container.innerHTML.length).toBeLessThan(5000);
    });
  });

  describe("strict mode and status regions", () => {
    it("works under StrictMode (double effects) without React warnings", async () => {
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/files": () => json(listing(rootEntries)),
      });
      render(
        <StrictMode>
          <ProjectView />
        </StrictMode>,
      );
      expect(await screen.findByRole("button", { name: "raw" })).toBeTruthy();
    });

    it("announces loading in a status region", async () => {
      const slow: Deferred<Response> = deferred();
      stubBackend({ "GET /api/project": () => slow.promise });
      render(<ProjectView />);
      expect(screen.getByRole("status").textContent).toMatch(/looking for/i);
      slow.resolve(errorResponse(404));
      await screen.findByRole("textbox", { name: /project folder/i });
    });
  });
});
