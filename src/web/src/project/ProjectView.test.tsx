import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectView from "./ProjectView";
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

const TYPED_PATH = "/home/someone/very-private-project";

function typePath(path = TYPED_PATH) {
  fireEvent.change(screen.getByRole("textbox", { name: /folder/i }), { target: { value: path } });
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
}

function itemFor(name: string): HTMLElement {
  const item = screen.getAllByRole("listitem").find((li) => li.textContent?.startsWith(name));
  if (!item) throw new Error(`no list item for ${name}`);
  return item;
}

const mixed = [
  h5file({ name: "PRIOR_a.h5", file_type: "PRIOR", size: 2048 }),
  h5file({ name: "PRIOR_b.h5", path: "sub/PRIOR_b.h5", file_type: "PRIOR" }),
  h5file({ name: "DATA_a.h5", file_type: "DATA" }),
  h5file({ name: "POST_a.h5", file_type: "POST" }),
  h5file({ name: "fake.h5", file_type: "UNKNOWN", error: "not an HDF5 file" }),
];

describe("ProjectView", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  describe("opening", () => {
    it("shows one folder field, a command line hint and no create or name field", async () => {
      stubBackend({ "GET /api/project": () => errorResponse(404) });
      render(<ProjectView />);

      expect(await screen.findByRole("textbox", { name: /folder/i })).toBeTruthy();
      expect(screen.getAllByRole("textbox")).toHaveLength(1);
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.getByRole("button", { name: "Open" })).toBeTruthy();
      expect(screen.getByText("integrate-ui serve ./folder")).toBeTruthy();
    });

    it("skips the form and scans when serve was started with a folder", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan(mixed)),
      });
      render(<ProjectView />);

      expect(await screen.findByRole("heading", { name: "Demo project" })).toBeTruthy();
      expect(screen.getByText(/demo-folder/)).toBeTruthy();
      expect(await screen.findByRole("button", { name: "PRIOR_a.h5" })).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: /folder/i })).toBeNull();
      expect(calls.filter((c) => c.path === "/api/project/h5-files")).toHaveLength(1);
    });

    it("posterior-only mode lists POST files only and offers no DATA/PRIOR pages", async () => {
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan(mixed)),
      });
      render(<ProjectView postOnly />);

      expect(await screen.findByRole("button", { name: "POST_a.h5" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "POSTERIOR files (1)" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "PRIOR_a.h5" })).toBeNull();
      expect(screen.queryByRole("button", { name: "DATA_a.h5" })).toBeNull();
      expect(screen.queryByText("fake.h5")).toBeNull();
      expect(screen.queryByRole("group", { name: "Show file types" })).toBeNull();
      expect(screen.queryByRole("button", { name: /new prior/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /inversion/i })).toBeNull();
      expect(screen.getByText(/4 other HDF5 files .* not listed/)).toBeTruthy();
    });

    it("posterior-only mode says so when the folder has no POST file", async () => {
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan(mixed.filter((f) => f.file_type !== "POST"))),
      });
      render(<ProjectView postOnly />);

      expect(await screen.findByText("No POSTERIOR files found in this folder")).toBeTruthy();
    });

    it("submits only the path", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => json(summary),
        "GET /api/project/h5-files": () => json(scan([])),
      });
      render(<ProjectView />);
      await screen.findByRole("textbox", { name: /folder/i });

      typePath();
      submit();
      await screen.findByRole("heading", { name: "Demo project" });

      expect(JSON.parse(calls.find((c) => c.path === "/api/project/open")?.body ?? "")).toEqual({ path: TYPED_PATH });
    });

    it.each([
      [400, "That path is not valid"],
      [403, "Permission denied"],
      [404, "Not found"],
      [422, "Invalid request"],
      [503, "The INTEGRATE library is not available"],
    ])("shows the mapped text for open status %i and no server text", async (status, text) => {
      stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => errorResponse(status),
      });
      const { container } = render(<ProjectView />);
      await screen.findByRole("textbox", { name: /folder/i });

      typePath();
      submit();

      expect((await screen.findByRole("alert")).textContent).toBe(text);
      expect(container.innerHTML).not.toContain("server text");
      // The form stays usable after an error.
      expect((screen.getByRole("button", { name: "Open" }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole("textbox", { name: /folder/i }) as HTMLInputElement).value).toBe(TYPED_PATH);
    });

    it("shows Backend unavailable when the request fails", async () => {
      stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => {
          throw new TypeError("connection refused");
        },
      });
      render(<ProjectView />);
      await screen.findByRole("textbox", { name: /folder/i });
      typePath();
      submit();
      expect((await screen.findByRole("alert")).textContent).toBe("Backend unavailable");
    });

    it("does not submit an empty path and disables the button while the request runs", async () => {
      const slow: Deferred<Response> = deferred();
      const { calls } = stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => slow.promise,
        "GET /api/project/h5-files": () => json(scan([])),
      });
      render(<ProjectView />);
      await screen.findByRole("textbox", { name: /folder/i });

      submit();
      expect(calls.filter((c) => c.path === "/api/project/open")).toHaveLength(0);

      typePath();
      submit();
      await waitFor(() =>
        expect((screen.getByRole("button", { name: /opening/i }) as HTMLButtonElement).disabled).toBe(true),
      );
      slow.resolve(json(summary));
      await screen.findByRole("heading", { name: "Demo project" });
    });
  });

  describe("HDF5 scan", () => {
    async function openWith(files = mixed, truncated = false) {
      const backend = stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan(files, truncated)),
        "GET /api/project/h5": () => json(inspection()),
      });
      const view = render(<ProjectView />);
      await screen.findAllByRole("listitem");
      return { ...backend, ...view };
    }

    it("groups files under PRIOR, DATA, POSTERIOR and Unknown / unreadable, in that order", async () => {
      await openWith();
      const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
      expect(headings).toEqual(["PRIOR (2)", "DATA (1)", "POSTERIOR (1)", "Unknown / unreadable (1)"]);
    });

    it("hides groups without files, except PRIOR, which offers New prior... (prior-generic.md §1)", async () => {
      await openWith([h5file({ name: "only.h5", file_type: "FORWARD" })]);
      const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
      expect(headings).toEqual(["PRIOR (0)", "FORWARD (1)"]);
      const prior = screen.getByRole("region", { name: "PRIOR" });
      expect(within(prior).getByRole("button", { name: "New prior..." })).toBeTruthy();
    });

    it("shows name, project-relative folder, size and modified date per row", async () => {
      await openWith();
      const root = within(itemFor("PRIOR_a.h5"));
      expect(root.getByText("(project root)")).toBeTruthy();
      expect(root.getByText("2.0 KiB")).toBeTruthy();
      expect(root.getByText("2026-10-19 08:30 UTC")).toBeTruthy();
      expect(within(itemFor("PRIOR_b.h5")).getByText("sub")).toBeTruthy();
    });

    it("shows an unreadable file with its constant error and no button", async () => {
      await openWith();
      expect(screen.queryByRole("button", { name: "fake.h5" })).toBeNull();
      expect(within(itemFor("fake.h5")).getByText("not an HDF5 file")).toBeTruthy();
    });

    it("says when the scan stopped early and when nothing was found", async () => {
      const { unmount } = await openWith(mixed, true);
      expect(screen.getByText("Scan stopped early (limit reached)")).toBeTruthy();
      unmount();

      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan([])),
      });
      render(<ProjectView />);
      expect(await screen.findByText("No HDF5 files found in this folder")).toBeTruthy();
      expect(screen.queryByText(/scan stopped early/i)).toBeNull();
    });

    it("filters by name", async () => {
      await openWith();
      fireEvent.change(screen.getByRole("textbox", { name: "Filter by name" }), { target: { value: "data" } });
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
      expect(screen.getByRole("button", { name: "DATA_a.h5" })).toBeTruthy();

      fireEvent.change(screen.getByRole("textbox", { name: "Filter by name" }), { target: { value: "zzz" } });
      expect(screen.getByText("No files match (check the type buttons and the filter)")).toBeTruthy();
    });

    it("marks the selected file with aria-current and asks for its project-relative path", async () => {
      const { calls } = await openWith();
      fireEvent.click(screen.getByRole("button", { name: "PRIOR_b.h5" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "PRIOR_b.h5" }).getAttribute("aria-current")).toBe("true"),
      );
      expect(calls.find((c) => c.path === "/api/project/h5")?.query.get("path")).toBe("sub/PRIOR_b.h5");
    });

    it("rescans on demand", async () => {
      const { calls } = await openWith();
      fireEvent.click(screen.getByRole("button", { name: "Rescan" }));
      await waitFor(() => expect(calls.filter((c) => c.path === "/api/project/h5-files")).toHaveLength(2));
      await screen.findAllByRole("listitem");
    });

    it("shows a mapped error when the scan fails, and a rescan recovers", async () => {
      let n = 0;
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => (++n === 1 ? errorResponse(503) : json(scan(mixed))),
      });
      const { container } = render(<ProjectView />);

      expect((await screen.findByRole("alert")).textContent).toBe("The INTEGRATE library is not available");
      expect(container.innerHTML).not.toContain("server text");
      fireEvent.click(screen.getByRole("button", { name: "Rescan" }));
      expect(await screen.findByRole("button", { name: "PRIOR_a.h5" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  describe("closing", () => {
    it("closes the project, returns to the open form and shows no error", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan(mixed)),
        "POST /api/project/close": () => json({ closed: true }),
      });
      render(<ProjectView />);
      await screen.findByRole("button", { name: "PRIOR_a.h5" });

      fireEvent.click(screen.getByRole("button", { name: "Close project" }));

      expect(await screen.findByRole("textbox", { name: /folder/i })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Demo project" })).toBeNull();
      expect(screen.queryByRole("button", { name: "PRIOR_a.h5" })).toBeNull();
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/project/close")).toBe(true);
      // The stub, like the backend, answers 415 to a mutating request without a JSON content type.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  describe("no path leaks (the path is remembered in localStorage only)", () => {
    it("never shows the typed path after open and never sends it again", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => errorResponse(404),
        "POST /api/project/open": () => json(summary),
        "GET /api/project/h5-files": () => json(scan(mixed)),
        "GET /api/project/h5": () => json(inspection()),
      });
      const { container } = render(<ProjectView />);
      await screen.findByRole("textbox", { name: /folder/i });
      typePath();
      submit();
      fireEvent.click(await screen.findByRole("button", { name: "PRIOR_a.h5" }));
      fireEvent.click(screen.getByRole("button", { name: "Rescan" }));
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
      // Deliberate (owner request): a successfully opened folder is remembered in localStorage, nowhere else.
      expect(JSON.stringify({ ...localStorage })).toContain("very-private-project");
    });
  });

  describe("hostile data", () => {
    it("renders hostile names and folders as inert text", async () => {
      const hostile = [
        "<img src=x onerror=alert(1)>.h5",
        "__proto__",
        "constructor",
        "bell\u0007.h5",
        "evil‮gnp.h5",
      ];
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () =>
          json(
            scan(
              hostile.map((name) =>
                h5file({ name, path: `<b>dir</b>/${name}`, file_type: "DATA" }),
              ),
            ),
          ),
      });
      const { container } = render(<ProjectView />);

      expect(await screen.findByRole("button", { name: "<img src=x onerror=alert(1)>.h5" })).toBeTruthy();
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector("b")).toBeNull();
      expect(screen.getByRole("button", { name: "__proto__" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "constructor" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "bell\\u0007.h5" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "evil\\u202egnp.h5" })).toBeTruthy();
      expect(container.innerHTML).not.toContain("‮");
    });

    it("sends the real project-relative path when a file with an odd name is selected", async () => {
      const { calls } = stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () =>
          json(scan([h5file({ name: "evil‮gnp.h5", path: "d/evil‮gnp.h5" })])),
        "GET /api/project/h5": () => json(inspection()),
      });
      render(<ProjectView />);
      fireEvent.click(await screen.findByRole("button", { name: "evil\\u202egnp.h5" }));
      await waitFor(() => expect(calls.some((c) => c.path === "/api/project/h5")).toBe(true));
      expect(calls.find((c) => c.path === "/api/project/h5")?.query.get("path")).toBe("d/evil‮gnp.h5");
    });

    it("cuts a 1000-file scan to 200 rows with an explicit line and a way to see more", async () => {
      const many = Array.from({ length: 1000 }, (_, i) => h5file({ name: `file-${i}.h5` }));
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan(many)),
      });
      const { container } = render(<ProjectView />);

      // Role queries over 1000 rows are slow under load; count the rows directly and look for the
      // button only inside the short status line.
      const line = await screen.findByText("showing first 200 of 1000");
      expect(container.querySelectorAll("li")).toHaveLength(200);

      fireEvent.click(within(line).getByRole("button", { name: "Show 200 more" }));
      expect(container.querySelectorAll("li")).toHaveLength(400);
      expect(screen.getByText("showing first 400 of 1000")).toBeTruthy();
    }, 15_000);

    it("truncates an enormous file name", async () => {
      const long = `${"n".repeat(10_000)}.h5`;
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => json(scan([h5file({ name: long })])),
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
        "GET /api/project/h5-files": () => json(scan(mixed)),
      });
      render(
        <StrictMode>
          <ProjectView />
        </StrictMode>,
      );
      expect(await screen.findByRole("button", { name: "PRIOR_a.h5" })).toBeTruthy();
    });

    it("announces loading in a status region", async () => {
      const slow: Deferred<Response> = deferred();
      stubBackend({ "GET /api/project": () => slow.promise });
      render(<ProjectView />);
      expect(screen.getByRole("status").textContent).toMatch(/looking for/i);
      slow.resolve(errorResponse(404));
      await screen.findByRole("textbox", { name: /folder/i });
    });

    it("announces the scan in a status region", async () => {
      const slow: Deferred<Response> = deferred();
      stubBackend({
        "GET /api/project": () => json(summary),
        "GET /api/project/h5-files": () => slow.promise,
      });
      render(<ProjectView />);
      expect(await screen.findByText(/scanning the folder/i)).toBeTruthy();
      slow.resolve(json(scan(mixed)));
      await screen.findByRole("button", { name: "PRIOR_a.h5" });
    });
  });
});
