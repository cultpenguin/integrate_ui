import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToken, resetAuthState, storeToken } from "../api/token";
import H5Inspector from "./H5Inspector";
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
  type H5Inspection,
} from "./testBackend";

const prior: H5Inspection = inspection({
  file_name: "DAUGAARD_PRIOR.h5",
  file_type: "PRIOR",
  size_bytes: 3 * 1024 * 1024,
  source: { library: "integrate 1.0" },
  root_attributes: { note: "hello", count: 3, tags: ["a", "b"] },
  datasets: [
    { name: "M1", dtype: "float64", shape: [1000, 30], attributes: { is_discrete: 0, x: [0, 10] } },
    { name: "scalar", dtype: "int64", shape: [], attributes: {} },
  ],
  prior_models: [
    { index: 1, name: "Resistivity", n_layers: 30, depth_min: 0, depth_max: 90, is_discrete: false, class_names: null },
    { index: 2, name: "Lithology", n_layers: 30, depth_min: 0, depth_max: 90, is_discrete: true, class_names: ["clay", "sand"] },
    { index: 3, name: "Unknown", n_layers: null, depth_min: null, depth_max: null, is_discrete: null, class_names: null },
  ],
});

describe("H5Inspector", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetAuthState();
    storeToken("insp-test-token-0123456789");
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    clearToken();
    resetAuthState();
  });

  it("shows type, size, source, attributes, datasets and PRIOR models in tables with headers", () => {
    render(<H5Inspector inspection={prior} />);

    expect(screen.getByRole("heading", { name: "DAUGAARD_PRIOR.h5" })).toBeTruthy();
    expect(screen.getByText("PRIOR")).toBeTruthy();
    expect(screen.getByText("3.0 MiB")).toBeTruthy();
    expect(within(screen.getByRole("table", { name: "Source", hidden: true })).getByText("integrate 1.0")).toBeTruthy();

    const attrs = screen.getByRole("table", { name: "Root attributes" });
    expect(within(attrs).getByRole("columnheader", { name: "Name" })).toBeTruthy();
    expect(within(attrs).getByRole("rowheader", { name: "note" })).toBeTruthy();
    expect(within(attrs).getByText('["a","b"]')).toBeTruthy();

    const datasets = screen.getByRole("table", { name: "Datasets" });
    expect(within(datasets).getByText("(1000, 30)")).toBeTruthy();
    expect(within(datasets).getByText("scalar value")).toBeTruthy();
    expect(within(datasets).getByText("float64")).toBeTruthy();

    const models = screen.getByRole("table", { name: "PRIOR models" });
    expect(within(models).getAllByRole("row")).toHaveLength(4);
    expect(within(models).getByText("Lithology")).toBeTruthy();
    expect(within(models).getByText("clay, sand")).toBeTruthy();
  });

  it("shows the attributes of a dataset on demand", () => {
    render(<H5Inspector inspection={prior} />);
    const summaryEl = screen.getByText("2 attributes");
    fireEvent.click(summaryEl);
    expect(screen.getByRole("rowheader", { name: "is_discrete" })).toBeTruthy();
  });

  it("notes a list truncated by the server and omits the PRIOR table for non-PRIOR files", () => {
    render(<H5Inspector inspection={inspection({ file_type: "DATA", truncated: true })} />);
    expect(screen.getByText(/list truncated by the server/i)).toBeTruthy();
    expect(screen.queryByRole("table", { name: "PRIOR models" })).toBeNull();
  });

  it("renders hostile names and values as text and cuts 2000 datasets to 200 rows", () => {
    const datasets = Array.from({ length: 2000 }, (_, i) => ({
      name: i === 0 ? "<img src=x onerror=alert(1)>" : i === 1 ? "__proto__" : `D${i}`,
      dtype: "float64",
      shape: [i],
      attributes: {},
    }));
    const { container } = render(
      <H5Inspector
        inspection={inspection({
          datasets,
          root_attributes: JSON.parse('{"__proto__": "x", "constructor": "y", "big": "' + "z".repeat(100_000) + '"}'),
        })}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("rowheader", { name: "<img src=x onerror=alert(1)>" })).toBeTruthy();
    expect(screen.getAllByRole("rowheader", { name: "__proto__" })).toHaveLength(2);
    expect(screen.getByRole("rowheader", { name: "constructor" })).toBeTruthy();
    const table = screen.getByRole("table", { name: "Datasets" });
    expect(within(table).getAllByRole("row")).toHaveLength(201);
    expect(screen.getByText("showing first 200 of 2000")).toBeTruthy();
    expect(container.innerHTML.length).toBeLessThan(200_000);
  });

  it("moves focus to the heading when an inspection appears", async () => {
    render(<H5Inspector inspection={prior} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "DAUGAARD_PRIOR.h5" })));
  });
});

describe("inspector in the project view", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetAuthState();
    storeToken("insp-view-token-0123456789");
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    clearToken();
    resetAuthState();
  });

  const files = [
    entry({ name: "a.h5", is_h5: true, role: "prior" }),
    entry({ name: "b.h5", is_h5: true, role: "data" }),
  ];

  it("loads the clicked file, marks it current and focuses the heading", async () => {
    const { calls } = stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": () => json(listing(files)),
      "GET /api/project/h5": () => json(prior),
    });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "a.h5" }));

    const heading = await screen.findByRole("heading", { name: "DAUGAARD_PRIOR.h5" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole("button", { name: "a.h5" }).getAttribute("aria-current")).toBe("true");
    expect(calls.find((c) => c.path === "/api/project/h5")?.query.get("path")).toBe("a.h5");
  });

  it.each([
    [400, "That path is not valid"],
    [403, "Permission denied"],
    [404, "Not found"],
    [409, "The file cannot be read as HDF5"],
    [415, "Not an HDF5 file"],
    [503, "The INTEGRATE library is not available"],
  ])("shows the mapped text for h5 status %i and no server text", async (status, text) => {
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": () => json(listing(files)),
      "GET /api/project/h5": () => errorResponse(status),
    });
    const { container } = render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "a.h5" }));

    expect((await screen.findByRole("alert")).textContent).toBe(text);
    expect(container.innerHTML).not.toContain("server text");
    // The browser stays usable.
    expect(screen.getByRole("button", { name: "b.h5" })).toBeTruthy();
  });

  it("drops a stale inspection when another file is clicked first", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": () => json(listing(files)),
      "GET /api/project/h5": (c) =>
        c.query.get("path") === "a.h5" ? slow.promise : json(inspection({ file_name: "b-result.h5" })),
    });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "a.h5" }));
    fireEvent.click(screen.getByRole("button", { name: "b.h5" }));
    await screen.findByRole("heading", { name: "b-result.h5" });

    slow.resolve(json(inspection({ file_name: "a-result.h5" })));
    await slow.promise;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("heading", { name: "a-result.h5" })).toBeNull();
    expect(screen.getByRole("heading", { name: "b-result.h5" })).toBeTruthy();
  });

  it("announces that the first read can take seconds", async () => {
    const slow: Deferred<Response> = deferred();
    stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/files": () => json(listing(files)),
      "GET /api/project/h5": () => slow.promise,
    });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "a.h5" }));
    expect(await screen.findByText(/reading a\.h5/i)).toBeTruthy();
    slow.resolve(json(prior));
    await screen.findByRole("heading", { name: "DAUGAARD_PRIOR.h5" });
  });
});
