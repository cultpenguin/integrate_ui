import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

// Like the real inspection: datasets are listed by path, `D1/d_obs`, `D1/d_std`, ...
function dataGroup(key: string, n: number) {
  return ["d_obs", "d_std"].map((name) => ({
    name: `${key}/${name}`,
    dtype: "float64",
    shape: name === "d_obs" ? [n, 40] : [n, 41],
    attributes: {},
  }));
}
function dataset(name: string) {
  return { name, dtype: "float64", shape: [5], attributes: {} };
}

const files = [
  h5file({ name: "p.h5", file_type: "PRIOR" }),
  h5file({ name: "p2.h5", file_type: "PRIOR" }),
  h5file({ name: "d.h5", file_type: "DATA" }),
  h5file({ name: "d1.h5", file_type: "DATA" }),
  h5file({ name: "post.h5", file_type: "POST" }),
  h5file({ name: "tiny.h5", file_type: "DATA" }),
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
          return json(inspection({ file_type: "DATA", datasets: [...dataGroup("D2", 50), ...dataGroup("D1", 100), dataset("LINE")] }));
        }
        if (path === "d1.h5") return json(inspection({ file_type: "DATA", datasets: dataGroup("D1", 11693) }));
        if (path === "tiny.h5") return json(inspection({ file_type: "DATA", datasets: dataGroup("D1", 1) }));
        return json(inspection({ file_type: "POST" }));
      },
      "GET /api/project/figure": (c) => pngResponse(`call ${c.query.toString()}`),
      // these tests look at the library figure: the data browser finds nothing to browse (it then opens the figure)
      "GET /api/project/data/summary": () => json({ detail: "not a data file with the needed arrays" }, 409),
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

  describe("sounding", () => {
    async function openData(name = "d1.h5") {
      const backend = open();
      const view = render(<ProjectView />);
      fireEvent.click(await screen.findByRole("button", { name }));
      const input = (await screen.findByRole("textbox", { name: "Sounding" })) as HTMLInputElement;
      // The stubbed fetch records a call only after reading its body (a task later): wait until the first figure
      // request is on record, so counts taken now are not overtaken by it (the flake seen under load).
      await waitFor(() => expect(figureCalls(backend.calls)).toHaveLength(1));
      return { ...backend, ...view, input };
    }

    it("shows N from the dataset shape, an honest hint, and sends sounding on Show", async () => {
      const { calls, input } = await openData();
      expect(screen.getByText("of 11693")).toBeTruthy();
      expect(screen.getByText(/a window of up to 51/)).toBeTruthy();
      expect(figureCalls(calls)).toEqual(["path=d1.h5"]);

      fireEvent.change(input, { target: { value: "500" } });
      expect(figureCalls(calls)).toEqual(["path=d1.h5"]); // no refetch per keystroke
      fireEvent.click(screen.getByRole("button", { name: "Show" }));

      expect(await screen.findByText("Rendered by call path=d1.h5&sounding=500")).toBeTruthy();
      const centre = 500; // not a literal, so the colour guard does not read the hash sign as a hex colour
      expect(screen.getByText(`Shows the soundings around #${centre} (a window of up to 51)`)).toBeTruthy();
      expect(figureCalls(calls)).toEqual(["path=d1.h5", "path=d1.h5&sounding=500"]);
    });

    it("applies on Enter", async () => {
      const { calls, input } = await openData();
      fireEvent.change(input, { target: { value: "7" } });
      fireEvent.submit(input.closest("form") as HTMLFormElement);
      await screen.findByText("Rendered by call path=d1.h5&sounding=7");
      expect(figureCalls(calls).at(-1)).toBe("path=d1.h5&sounding=7");
    });

    it.each(["", "-1", "1.5", "abc", "11693", "99999999999", "<img src=x onerror=alert(1)>"])(
      "rejects the input %j inline and sends nothing",
      async (value) => {
        const { calls, input, container } = await openData();
        const before = figureCalls(calls).length;
        fireEvent.change(input, { target: { value } });
        fireEvent.click(screen.getByRole("button", { name: "Show" }));

        expect((await screen.findByRole("alert")).textContent).toBe("Enter a whole number from 0 to 11692");
        expect(figureCalls(calls)).toHaveLength(before);
        expect(container.querySelector("img[src='x']")).toBeNull();
      },
    );

    it("accepts the last valid sounding and clears an error after a valid one", async () => {
      const { calls, input } = await openData();
      fireEvent.change(input, { target: { value: "x" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      await screen.findByRole("alert");
      fireEvent.change(input, { target: { value: "11692" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      await screen.findByText("Rendered by call path=d1.h5&sounding=11692");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(figureCalls(calls).at(-1)).toBe("path=d1.h5&sounding=11692");
    });

    it("Clear returns to the default figure", async () => {
      const { calls, input } = await openData();
      fireEvent.change(input, { target: { value: "500" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      await screen.findByText("Rendered by call path=d1.h5&sounding=500");

      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
      await screen.findByText("Rendered by call path=d1.h5");
      expect(figureCalls(calls).at(-1)).toBe("path=d1.h5");
      expect((screen.getByRole("textbox", { name: "Sounding" }) as HTMLInputElement).value).toBe("");
    });

    it("combines with the data key, takes N from that group and drops the sounding when the key changes", async () => {
      const { calls, input } = await openData("d.h5");
      expect(screen.getByText("of 100")).toBeTruthy();
      fireEvent.change(input, { target: { value: "60" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      await screen.findByText("Rendered by call path=d.h5&sounding=60");

      fireEvent.change(screen.getByRole("combobox", { name: "Data key" }), { target: { value: "D2" } });
      await screen.findByText("Rendered by call path=d.h5&data_key=D2");
      expect(screen.getByText("of 50")).toBeTruthy();
      const second = screen.getByRole("textbox", { name: "Sounding" }) as HTMLInputElement;
      expect(second.value).toBe("");

      fireEvent.change(second, { target: { value: "60" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      expect((await screen.findByRole("alert")).textContent).toBe("Enter a whole number from 0 to 49");
      fireEvent.change(second, { target: { value: "49" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      await screen.findByText("Rendered by call path=d.h5&data_key=D2&sounding=49");
      expect(figureCalls(calls).at(-1)).toBe("path=d.h5&data_key=D2&sounding=49");
    });

    it("resets when another file is selected", async () => {
      const { calls, input } = await openData();
      fireEvent.change(input, { target: { value: "500" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      await screen.findByText("Rendered by call path=d1.h5&sounding=500");

      fireEvent.click(screen.getByRole("button", { name: "d.h5" }));
      await screen.findByText("of 100");
      fireEvent.click(screen.getByRole("button", { name: "d1.h5" }));
      await screen.findByText("of 11693");
      expect((screen.getByRole("textbox", { name: "Sounding" }) as HTMLInputElement).value).toBe("");
      expect(figureCalls(calls).at(-1)).toBe("path=d1.h5");
    });

    it("shows no sounding input for PRIOR, POST or a file with fewer than two soundings", async () => {
      open();
      render(<ProjectView />);
      for (const name of ["p.h5", "post.h5", "tiny.h5"]) {
        fireEvent.click(await screen.findByRole("button", { name }));
        await screen.findByRole("img");
        await screen.findByText("File details");
        await waitFor(() => expect(screen.queryByRole("textbox", { name: "Sounding" })).toBeNull());
      }
    });

    it("drops a late figure of the sounding the user already left", async () => {
      const slow: Deferred<Response> = deferred();
      open({
        "GET /api/project/figure": (c) =>
          c.query.get("sounding") === "1" ? slow.promise : pngResponse(`call ${c.query.toString()}`),
      });
      render(<ProjectView />);
      fireEvent.click(await screen.findByRole("button", { name: "d1.h5" }));
      const input = await screen.findByRole("textbox", { name: "Sounding" });
      fireEvent.change(input, { target: { value: "1" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      fireEvent.change(input, { target: { value: "2" } });
      fireEvent.click(screen.getByRole("button", { name: "Show" }));
      await screen.findByText("Rendered by call path=d1.h5&sounding=2");

      slow.resolve(pngResponse("call stale-sounding-1"));
      await slow.promise;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByText(/stale-sounding-1/)).toBeNull();
      expect(screen.getByText("Rendered by call path=d1.h5&sounding=2")).toBeTruthy();
    });
  });
});
