import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectView from "./ProjectView";
import {
  type Deferred,
  type Handler,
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

const models = [
  { index: 1, name: "resistivity", n_layers: 90, depth_min: 0, depth_max: 90, is_discrete: false, class_names: null },
  { index: 2, name: "sparse - depth-resistivity", n_layers: 28, depth_min: 0, depth_max: 28, is_discrete: false, class_names: null },
  { index: 3, name: "<img src=x onerror=alert(1)>", n_layers: 1, depth_min: 0, depth_max: 1, is_discrete: false, class_names: null },
];

function dataset(name: string) {
  return { name, dtype: "float64", shape: [1], attributes: {} };
}

const files = [
  h5file({ name: "p.h5", file_type: "PRIOR" }),
  h5file({ name: "p2.h5", file_type: "PRIOR" }),
  h5file({ name: "d.h5", file_type: "DATA" }),
  h5file({ name: "d1.h5", file_type: "DATA" }),
  h5file({ name: "post.h5", file_type: "POST" }),
];

function figureCalls(calls: { path: string; query: URLSearchParams }[]) {
  return calls.filter((c) => c.path === "/api/project/figure").map((c) => c.query.toString());
}

describe("figure options", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  function open(extra: Record<string, Handler> = {}) {
    return stubBackend({
      "GET /api/project": () => json(summary),
      "GET /api/project/h5-files": () => json(scan(files)),
      "GET /api/project/h5": (c) => {
        const path = c.query.get("path");
        if (path === "p.h5") return json(inspection({ file_type: "PRIOR", prior_models: models }));
        if (path === "p2.h5") return json(inspection({ file_type: "PRIOR", prior_models: models.slice(0, 1) }));
        if (path === "d.h5") {
          return json(inspection({ file_type: "DATA", datasets: [dataset("D1"), dataset("D2"), dataset("id")] }));
        }
        if (path === "d1.h5") return json(inspection({ file_type: "DATA", datasets: [dataset("D1")] }));
        return json(inspection({ file_type: "POST" }));
      },
      "GET /api/project/figure": (c) => pngResponse(`call ${c.query.toString()}`),
      ...extra,
    });
  }

  it("lists the models of a PRIOR file with their index and name as text, default first, and requests no model at first", async () => {
    const { calls } = open();
    const { container } = render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "p.h5" }));

    const select = (await screen.findByRole("combobox", { name: "Model" })) as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => o.textContent);
    expect(options).toEqual(["M1 resistivity", "M2 sparse - depth-resistivity", "M3 <img src=x onerror=alert(1)>"]);
    expect(select.value).toBe("1");
    expect(container.querySelector("img[src='x']")).toBeNull();
    expect(figureCalls(calls)).toEqual(["path=p.h5"]);
  });

  it("requests model=2 on change and shows the returned library call", async () => {
    const { calls } = open();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "p.h5" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), { target: { value: "2" } });

    expect(await screen.findByText("Rendered by call path=p.h5&model=2")).toBeTruthy();
    expect(figureCalls(calls)).toEqual(["path=p.h5", "path=p.h5&model=2"]);
    expect((screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe("2");
  });

  it("shows no model selector for a PRIOR file with one model", async () => {
    open();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "p2.h5" }));
    await screen.findByRole("img");
    await screen.findByText("File details");
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("shows a data key selector only when there is more than one D group", async () => {
    const { calls } = open();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "d1.h5" }));
    await screen.findByRole("img");
    await screen.findByText("File details");
    expect(screen.queryByRole("combobox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "d.h5" }));
    const select = (await screen.findByRole("combobox", { name: "Data key" })) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["D1", "D2"]);
    fireEvent.change(select, { target: { value: "D2" } });
    expect(await screen.findByText("Rendered by call path=d.h5&data_key=D2")).toBeTruthy();
    expect(figureCalls(calls).at(-1)).toBe("path=d.h5&data_key=D2");
  });

  it("shows no selector for a POST file", async () => {
    open();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "post.h5" }));
    await screen.findByRole("img");
    await screen.findByText("File details");
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("resets the selection when another file is selected", async () => {
    const { calls } = open();
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "p.h5" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), { target: { value: "3" } });
    await screen.findByText("Rendered by call path=p.h5&model=3");

    fireEvent.click(screen.getByRole("button", { name: "d.h5" }));
    await screen.findByRole("combobox", { name: "Data key" });
    fireEvent.click(screen.getByRole("button", { name: "p.h5" }));
    expect(((await screen.findByRole("combobox", { name: "Model" })) as HTMLSelectElement).value).toBe("1");
    expect(figureCalls(calls).at(-1)).toBe("path=p.h5");
  });

  it("drops a late figure of the model the user already left", async () => {
    const slow: Deferred<Response> = deferred();
    open({
      "GET /api/project/figure": (c) =>
        c.query.get("model") === "2" ? slow.promise : pngResponse(`call ${c.query.toString()}`),
    });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "p.h5" }));
    const select = await screen.findByRole("combobox", { name: "Model" });
    fireEvent.change(select, { target: { value: "2" } });
    fireEvent.change(select, { target: { value: "3" } });
    await screen.findByText("Rendered by call path=p.h5&model=3");

    slow.resolve(pngResponse("call stale-model-2"));
    await slow.promise;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/stale-model-2/)).toBeNull();
    expect(screen.getByText("Rendered by call path=p.h5&model=3")).toBeTruthy();
  });

  it("keeps the first figure when the inspection fails (no selector)", async () => {
    open({ "GET /api/project/h5": () => errorResponse(409) });
    render(<ProjectView />);
    fireEvent.click(await screen.findByRole("button", { name: "p.h5" }));
    expect(await screen.findByRole("img")).toBeTruthy();
    expect(await screen.findByText("The file cannot be read as HDF5")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
