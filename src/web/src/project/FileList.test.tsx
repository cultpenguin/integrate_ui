import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEY, loadPrefs } from "./fileBrowserUi";
import ProjectView from "./ProjectView";
import { h5file, inspection, json, scan, stubBackend, summary } from "./testBackend";

const files = [
  h5file({ name: "PRIOR_a.h5", file_type: "PRIOR" }),
  h5file({ name: "PRIOR_b.h5", path: "sub/PRIOR_b.h5", file_type: "PRIOR" }),
  h5file({ name: "DATA_a.h5", file_type: "DATA" }),
  h5file({ name: "POST_a.h5", file_type: "POST" }),
  h5file({ name: "POST_b.h5", file_type: "POST" }),
  h5file({ name: "POST_c.h5", file_type: "POST" }),
];

function open() {
  const backend = stubBackend({
    "GET /api/project": () => json(summary),
    "GET /api/project/h5-files": () => json(scan(files)),
    "GET /api/project/h5": (c) => json(inspection({ file_name: c.query.get("path") ?? "x", file_type: "PRIOR" })),
  });
  return backend;
}

const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as { hidden: string[]; folded: string[]; keepOpen: boolean } | null;

describe("foldable file list", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  async function render0(keepOpen: boolean | null = null) {
    open();
    if (keepOpen === null) localStorage.removeItem(STORAGE_KEY); // the default: fold after a pick
    else localStorage.setItem(STORAGE_KEY, JSON.stringify({ hidden: [], folded: [], keepOpen }));
    const view = render(<ProjectView />);
    await screen.findByRole("button", { name: "PRIOR_a.h5" });
    return view;
  }

  it("has a Hide files toggle with aria-expanded and aria-controls, and shows the count", async () => {
    await render0();
    const toggle = screen.getByRole("button", { name: "Hide files" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const body = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(body).toBeTruthy();
    expect(body?.hidden).toBe(false);
    expect(screen.getByRole("heading", { name: "HDF5 files (6)" })).toBeTruthy();
  });

  it("folds with the toggle: a strip with the count and the selected file, the viewer gets the width, and Show files opens it again", async () => {
    const { container } = await render0(true);
    fireEvent.click(screen.getByRole("button", { name: "PRIOR_a.h5" }));
    await screen.findByRole("heading", { name: "PRIOR_a.h5" });

    fireEvent.click(screen.getByRole("button", { name: "Hide files" }));
    const show = screen.getByRole("button", { name: "Show files" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "PRIOR_b.h5" })).toBeNull(); // hidden: out of the tab order and the tree
    expect(screen.queryByRole("textbox", { name: "Filter by name" })).toBeNull();
    expect(screen.getByRole("heading", { name: "HDF5 files (6)" })).toBeTruthy();
    expect(screen.getByText("Selected: PRIOR_a.h5")).toBeTruthy();
    expect(container.querySelector(".project-body--folded")).toBeTruthy();

    fireEvent.click(show);
    expect(screen.getByRole("button", { name: "PRIOR_b.h5" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Filter by name" }));
    expect(container.querySelector(".project-body--folded")).toBeNull();
  });

  it("folds by itself when a file is picked, unless Keep files open is on", async () => {
    const { container } = await render0();
    expect((screen.getByRole("checkbox", { name: "Keep files open" }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "POST_b.h5" }));
    await screen.findByRole("heading", { name: "POST_b.h5" });
    expect(screen.getByRole("button", { name: "Show files" })).toBeTruthy();
    expect(screen.getByText("Selected: POST_b.h5")).toBeTruthy();
    expect(container.querySelector(".project-body--folded")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Keep files open" }));
    expect(stored()?.keepOpen).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "POST_c.h5" }));
    await screen.findByRole("heading", { name: "POST_c.h5" });
    expect(screen.getByRole("button", { name: "Hide files" })).toBeTruthy(); // still open
    expect(screen.getByRole("button", { name: "POST_a.h5" })).toBeTruthy();
  });

  it("remembers Keep files open for the next visit", async () => {
    const first = await render0(true);
    expect((screen.getByRole("checkbox", { name: "Keep files open" }) as HTMLInputElement).checked).toBe(true);
    first.unmount();
    open();
    render(<ProjectView />);
    await screen.findByRole("button", { name: "PRIOR_a.h5" });
    expect((screen.getByRole("checkbox", { name: "Keep files open" }) as HTMLInputElement).checked).toBe(true);
  });

  it("folds a group with its heading button: the heading and count stay, the rows go, the type button is untouched", async () => {
    await render0(true);
    const prior = within(screen.getByRole("heading", { name: "PRIOR (2)" })).getByRole("button");
    expect(prior.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "PRIOR (2)", pressed: true })).toBeTruthy(); // the type button

    fireEvent.click(prior);
    expect(prior.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("heading", { name: "PRIOR (2)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "PRIOR_a.h5" })).toBeNull();
    expect(screen.getByRole("button", { name: "DATA_a.h5" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "PRIOR (2)", pressed: true })).toBeTruthy();
    expect(stored()).toMatchObject({ hidden: [], folded: ["PRIOR"] });

    fireEvent.click(prior);
    expect(screen.getByRole("button", { name: "PRIOR_a.h5" })).toBeTruthy();
    expect(stored()?.folded).toEqual([]);
  });

  it("removes the heading of a group completely when its type button is off, and brings it back when on", async () => {
    await render0(true);
    expect(screen.getByRole("heading", { name: "DATA (1)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "DATA (1)", pressed: true }));
    expect(screen.queryByRole("heading", { name: "DATA (1)" })).toBeNull();
    expect(screen.queryByRole("region", { name: "DATA" })).toBeNull();
    expect(screen.queryByRole("button", { name: "DATA_a.h5" })).toBeNull();
    expect(screen.getByRole("button", { name: "DATA (1)", pressed: false })).toBeTruthy(); // the way back
    expect(screen.getByRole("heading", { name: "PRIOR (2)" })).toBeTruthy();
    expect(stored()).toMatchObject({ hidden: ["DATA"], folded: [] });

    fireEvent.click(screen.getByRole("button", { name: "DATA (1)", pressed: false }));
    expect(screen.getByRole("heading", { name: "DATA (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "DATA_a.h5" })).toBeTruthy();
  });

  it("shows only the POSTERIOR heading and rows with the type buttons, and All restores everything", async () => {
    await render0(true);
    fireEvent.click(screen.getByRole("button", { name: "None" }));
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
    expect(screen.getByText("No files match (check the type buttons and the filter)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "POSTERIOR (3)", pressed: false }));
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["POSTERIOR (3)"]);
    expect(screen.getByRole("button", { name: "POST_a.h5" })).toBeTruthy();
    expect(screen.queryByText(/No files match/)).toBeNull();
    expect(stored()?.hidden).toEqual(["PRIOR", "DATA", "FORWARD", "UNKNOWN"]);

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(3);
    expect(screen.getByRole("button", { name: "PRIOR_a.h5" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "DATA_a.h5" })).toBeTruthy();
  });

  it("counts in the headings and on the type buttons follow the filter, which applies on top", async () => {
    await render0(true);
    fireEvent.click(screen.getByRole("button", { name: "DATA (1)", pressed: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "Filter by name" }), { target: { value: "_b" } });
    expect(screen.getAllByRole("button", { name: "PRIOR (1)" })).toHaveLength(2); // the type button and the group heading
    expect(screen.queryByRole("heading", { name: "DATA (0)" })).toBeNull();
    expect(screen.getByRole("heading", { name: "PRIOR (1)" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "POSTERIOR (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "POST_b.h5" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "POST_a.h5" })).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Filter by name" }), { target: { value: "nothing like this" } });
    expect(screen.getByText("No files match (check the type buttons and the filter)")).toBeTruthy();
  });

  it("keeps the selected file's name in the folded strip even when its group is folded", async () => {
    await render0(true);
    fireEvent.click(screen.getByRole("button", { name: "PRIOR_b.h5" }));
    await screen.findByRole("heading", { name: "sub/PRIOR_b.h5" });
    fireEvent.click(within(screen.getByRole("heading", { name: "PRIOR (2)" })).getByRole("button"));
    expect(screen.queryByRole("button", { name: "PRIOR_b.h5" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide files" }));
    expect(screen.getByText("Selected: PRIOR_b.h5")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "sub/PRIOR_b.h5" })).toBeTruthy(); // still selected and shown
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    fireEvent.click(within(screen.getByRole("heading", { name: "PRIOR (2)" })).getByRole("button"));
    expect(screen.getByRole("button", { name: "PRIOR_b.h5" }).getAttribute("aria-current")).toBe("true");
  });

  it("remembers hidden and folded groups, and works with corrupt or unavailable storage", async () => {
    const first = await render0(true);
    fireEvent.click(screen.getByRole("button", { name: "DATA (1)", pressed: true }));
    fireEvent.click(within(screen.getByRole("heading", { name: "PRIOR (2)" })).getByRole("button"));
    first.unmount();
    open();
    const second = render(<ProjectView />);
    await screen.findByRole("heading", { name: "PRIOR (2)" });
    expect(screen.queryByRole("heading", { name: "DATA (1)" })).toBeNull();
    expect(screen.queryByRole("button", { name: "PRIOR_a.h5" })).toBeNull();
    expect(within(screen.getByRole("heading", { name: "PRIOR (2)" })).getByRole("button").getAttribute("aria-expanded")).toBe("false");
    second.unmount();

    localStorage.setItem(STORAGE_KEY, "{not json");
    open();
    localStorage.setItem(STORAGE_KEY, "{not json");
    render(<ProjectView />);
    await screen.findByRole("button", { name: "PRIOR_a.h5" });
    expect(screen.getByRole("button", { name: "DATA_a.h5" })).toBeTruthy();
  });

  it("works when storage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    open();
    render(<ProjectView />);
    await screen.findByRole("button", { name: "PRIOR_a.h5" });
    fireEvent.click(screen.getByRole("button", { name: "POSTERIOR (3)", pressed: true }));
    expect(screen.queryByRole("button", { name: "POST_a.h5" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "POSTERIOR (3)" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "PRIOR_a.h5" })); // default: folds after the pick
    expect(await screen.findByRole("button", { name: "Show files" })).toBeTruthy();
  });
});

describe("loadPrefs", () => {
  afterEach(() => localStorage.clear());

  it("validates what it reads", () => {
    expect(loadPrefs()).toEqual({ hidden: [], folded: [], keepOpen: false });
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ hidden: ["DATA", "DATA", "X"], folded: ["POST", "NOPE", 3, "POST", "PRIOR"], keepOpen: true }),
    );
    expect(loadPrefs()).toEqual({ hidden: ["DATA"], folded: ["PRIOR", "POST"], keepOpen: true });
    for (const raw of ["null", "[]", '"x"', "7", '{"folded":"PRIOR","hidden":5,"keepOpen":"yes"}']) {
      localStorage.setItem(STORAGE_KEY, raw);
      expect(loadPrefs()).toEqual({ hidden: [], folded: [], keepOpen: false });
    }
  });
});
