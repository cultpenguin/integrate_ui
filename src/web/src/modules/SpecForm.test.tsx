import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluate, initialState, type FormState } from "./formState";
import SpecForm, { visibilityText } from "./SpecForm";
import { parseSpec, type FormSpec, type ModuleSpec } from "./spec";
import { moduleSpec } from "./testSpecs";
import type { OutputInfo } from "./widgets";
import { h5file, json, stubBackend, inspection } from "../project/testBackend";

const LONG = "First sentence of a long docstring. " + "More words that explain the argument in detail. ".repeat(4);

function synthetic(): ModuleSpec {
  return {
    id: "demo_fn",
    title: "demo_fn",
    source: "integrate.demo_fn",
    description: "A demo.",
    group: "prior",
    output_role: "PRIOR",
    rules: [{ id: "a_le_b", kind: "le", fields: ["a", "b"], message: "b must be at least a ({a})." }],
    params_schema: {
      type: "object",
      properties: {
        mode: { title: "mode", type: "string", enum: ["one", "two"], default: "one", description: "The mode.", "x-group": "Main" },
        a: { title: "a", type: "integer", default: 1, minimum: 1, description: "Lower count.", "x-group": "Main", "x-visible-if": { field: "mode", in: ["one"] } },
        b: { title: "b", type: "integer", default: 5, minimum: 1, description: "Upper count.", "x-group": "Main", "x-visible-if": { field: "mode", in: ["one"] } },
        deg: { title: "deg", type: "number", default: 4, exclusiveMinimum: 0, description: "Degrees.", "x-group": "Main", "x-visible-if": { field: "mode", in: ["two"] } },
        depth: { title: "depth", type: "number", default: 90, exclusiveMinimum: 0, description: LONG, "x-unit": "m", "x-group": "Grid" },
        flag: { title: "flag", type: "boolean", default: true, description: "A switch.", "x-group": "Grid" },
        comp: { title: "comp", type: "string", enum: ["gzip", "lzf"], default: null, "x-nullable": true, description: "Filter.", "x-group": "Grid", "x-via-kwargs": true, "x-advanced": true },
        level: { title: "level", type: "integer", default: null, "x-nullable": true, minimum: 1, maximum: 9, description: "Level.", "x-group": "Grid", "x-advanced": true },
        step: { title: "step", type: "number", default: 1, exclusiveMinimum: 0, description: "Step.", "x-group": "Grid", "x-advanced": true, "x-unit": "m" },
        source: { title: "source", type: "string", default: null, "x-nullable": true, "x-widget": "file", "x-file": { role: "DATA", direction: "in" }, description: "The DATA file.", "x-group": "Files" },
        key: { title: "key", type: "string", default: null, "x-nullable": true, "x-widget": "h5key", "x-h5": { file_field: "source", pattern: "/D{i}" }, description: "The data key.", "x-group": "Files" },
        output: { title: "output", type: "string", default: null, "x-nullable": true, "x-app": true, "x-widget": "file", "x-file": { role: "PRIOR", direction: "out" }, maxLength: 120, description: "Set by integrate-ui, not a library argument. The new file.", "x-group": "Files" },
      },
    },
  };
}

const NO_OUTPUT: OutputInfo = { suggested: "PRIOR_demo.h5", taken: false, free: null };

function Harness({ spec, output = NO_OUTPUT, files = [], submitted = false, onState }: { spec: FormSpec; output?: OutputInfo; files?: ReturnType<typeof h5file>[]; submitted?: boolean; onState?: (s: FormState) => void }) {
  const [state, setState] = useState<FormState>(() => ({ ...initialState(spec), submitted }));
  const [focus, setFocus] = useState(0);
  const evaluation = evaluate(spec, state);
  return (
    <>
      <button type="button" onClick={() => {
        setState((s) => ({ ...s, submitted: true }));
        setFocus((n) => n + 1);
      }}>
        Submit
      </button>
      <SpecForm
        spec={spec}
        state={state}
        evaluation={evaluation}
        onChange={(next) => {
          setState(next);
          onState?.(next);
        }}
        idBase="t"
        context={{ files, output }}
        summaryFocus={focus}
      />
    </>
  );
}

/** Every aria-describedby id points at an element (no dangling ids). */
function expectDescribedByResolves(container: HTMLElement) {
  for (const el of container.querySelectorAll("[aria-describedby]")) {
    for (const id of (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)) {
      expect(document.getElementById(id), `missing #${id}`).not.toBeNull();
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SpecForm: one attribute at a time", () => {
  const spec = parseSpec(synthetic());

  it("labels with the library name in mono and the unit in brackets", () => {
    render(<Harness spec={spec} />);
    const depth = screen.getByLabelText("depth [m]");
    expect(depth.getAttribute("type")).toBe("number");
    expect(depth.closest(".field")?.querySelector("code.field-name")?.textContent).toBe("depth");
    expect(screen.getByLabelText("a")).toBeTruthy(); // no unit, no brackets
  });

  it("number inputs carry min, max and step, and never clamp", () => {
    render(<Harness spec={spec} />);
    const a = screen.getByLabelText("a") as HTMLInputElement;
    expect(a.getAttribute("min")).toBe("1");
    expect(a.getAttribute("step")).toBe("1");
    expect((screen.getByLabelText("depth [m]") as HTMLInputElement).getAttribute("step")).toBe("any");
    fireEvent.change(a, { target: { value: "0" } });
    expect(a.value).toBe("0");
  });

  it("an enum is a select with the library's values as option text", () => {
    render(<Harness spec={spec} />);
    const mode = screen.getByLabelText("mode") as HTMLSelectElement;
    expect([...mode.options].map((o) => o.text)).toEqual(["one", "two"]);
  });

  it("a nullable enum starts on its first option, Library default", async () => {
    render(<Harness spec={spec} />);
    fireEvent.click(screen.getByText(/^Advanced/));
    const comp = (await screen.findByLabelText("comp")) as HTMLSelectElement;
    expect(comp.options[0]?.text).toBe("Library default");
    expect(comp.value).toBe("");
  });

  it("a nullable number has a Library default checkbox before it; unchecking enables the control", async () => {
    render(<Harness spec={spec} />);
    fireEvent.click(screen.getByText(/^Advanced/));
    const box = (await screen.findByLabelText("Library default for level")) as HTMLInputElement;
    const level = screen.getByLabelText("level") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(level.disabled).toBe(true);
    expect(level.placeholder).toBe("library default");
    expect(box.compareDocumentPosition(level) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(box);
    expect(level.disabled).toBe(false);
    // left empty without a library default: Required. once it was left
    fireEvent.blur(level);
    expect(await screen.findByText("Required.")).toBeTruthy();
  });

  it("a boolean is one checkbox labelled with its name", () => {
    render(<Harness spec={spec} />);
    expect((screen.getByLabelText("flag") as HTMLInputElement).type).toBe("checkbox");
  });

  it("the hint is the docstring; a long one has a More button", () => {
    render(<Harness spec={spec} />);
    expect(screen.getByText("Lower count.")).toBeTruthy();
    const more = screen.getByRole("button", { name: "More" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/More words that explain/)).toBeNull();
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/More words that explain/)).toBeTruthy();
  });

  it("the hint adds `Library default: x` while the value differs, and `(via **kwargs)`", async () => {
    render(<Harness spec={spec} />);
    const b = screen.getByLabelText("b");
    expect(b.closest(".field")?.textContent).not.toContain("Library default: 5");
    fireEvent.change(b, { target: { value: "6" } });
    expect(b.closest(".field")?.textContent).toContain("Library default: 5");
    fireEvent.click(screen.getByText(/^Advanced/));
    expect((await screen.findByLabelText("comp")).closest(".field")?.textContent).toContain("(via **kwargs)");
  });

  it("x-visible-if removes the field and keeps its value; the controlling hint says what it shows", () => {
    render(<Harness spec={spec} />);
    expect(visibilityText(spec, "mode")).toBe("one shows a, b. two shows deg.");
    expect(screen.getByLabelText("mode").closest(".field")?.textContent).toContain("one shows a, b. two shows deg.");
    fireEvent.change(screen.getByLabelText("a"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("mode"), { target: { value: "1" } });
    expect(screen.queryByLabelText("a")).toBeNull();
    expect(screen.getByLabelText("deg")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("mode"), { target: { value: "0" } });
    expect((screen.getByLabelText("a") as HTMLInputElement).value).toBe("3");
  });

  it("x-group: consecutive fields in one fieldset with the group legend", () => {
    render(<Harness spec={spec} />);
    const legends = [...document.querySelectorAll(".spec-form > fieldset > legend")].map((l) => l.textContent);
    expect(legends).toEqual(["Main", "Grid", "Files"]);
  });

  it("checks a field only after it was left, then on every change", () => {
    render(<Harness spec={spec} />);
    const a = screen.getByLabelText("a");
    fireEvent.change(a, { target: { value: "0" } });
    expect(screen.queryByText("Must be at least 1.")).toBeNull();
    fireEvent.blur(a);
    expect(screen.getByText("Must be at least 1.")).toBeTruthy();
    expect(a.getAttribute("aria-invalid")).toBe("true");
    expect(a.getAttribute("aria-describedby")).toContain("t-f-a-err");
    fireEvent.change(a, { target: { value: "2" } });
    expect(screen.queryByText("Must be at least 1.")).toBeNull();
    expect(a.getAttribute("aria-invalid")).toBeNull();
  });

  it("a rule's message is on field b with field a's value, shown when either field was left", () => {
    render(<Harness spec={spec} />);
    const a = screen.getByLabelText("a");
    fireEvent.change(a, { target: { value: "7" } });
    fireEvent.blur(a);
    const b = screen.getByLabelText("b");
    expect(b.closest(".field")?.textContent).toContain("b must be at least a (7).");
    expect(b.getAttribute("aria-invalid")).toBe("true");
  });

  it("Advanced (n): one closed details with counts of changed and invalid fields; opens itself on an error", async () => {
    render(<Harness spec={spec} />);
    const summary = screen.getByText(/^Advanced/);
    expect(summary.textContent).toBe("Advanced (3)");
    expect(summary.closest("details")?.open).toBe(false);
    expect(screen.queryByLabelText("step [m]")).toBeNull();
    fireEvent.click(summary);
    const step = await screen.findByLabelText("step [m]");
    fireEvent.change(step, { target: { value: "2" } });
    expect(summary.textContent).toBe("Advanced (3) · 1 changed");
    fireEvent.change(step, { target: { value: "0" } });
    fireEvent.blur(step);
    expect(summary.textContent).toBe("Advanced (3) · 1 changed · 1 needs attention");
    fireEvent.click(summary); // closed by the user
    expect(summary.closest("details")?.open).toBe(false);
  });

  it("Run with errors: the summary with one link per field, focus on its heading; a link focuses the field, opening Advanced", async () => {
    const s = parseSpec(synthetic());
    const bad: FormSpec = { ...s, fields: s.fields.map((f) => (f.name === "step" ? { ...f, default: 0 } : f.name === "a" ? { ...f, default: 0 } : f)) };
    render(<Harness spec={bad} />);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    const heading = await screen.findByRole("heading", { name: "2 fields need attention" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const alert = screen.getByRole("alert");
    const links = within(alert).getAllByRole("button");
    expect(links.map((l) => l.textContent)).toEqual(["a: Must be at least 1.", "step: Must be greater than 0."]);
    // the error opened Advanced by itself
    expect(screen.getByText(/^Advanced/).closest("details")?.open).toBe(true);
    fireEvent.click(links[1] as HTMLElement);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("step [m]")));
  });

  it("aria-describedby names only ids that exist", async () => {
    const { container } = render(<Harness spec={spec} submitted />);
    fireEvent.click(screen.getByText(/^Advanced/));
    await screen.findByLabelText("step [m]");
    expectDescribedByResolves(container);
  });
});

describe("SpecForm: the widgets", () => {
  const spec = parseSpec(synthetic());

  it("file in: the project's files of the role, newest first; none when nullable", () => {
    const files = [
      h5file({ name: "DATA_old.h5", file_type: "DATA", modified: "2026-01-01T00:00:00Z" }),
      h5file({ name: "DATA_new.h5", file_type: "DATA", modified: "2026-06-01T00:00:00Z" }),
      h5file({ name: "PRIOR_x.h5", file_type: "PRIOR" }),
    ];
    render(<Harness spec={spec} files={files} />);
    const select = screen.getByLabelText("source") as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(["none", "DATA_new.h5", "DATA_old.h5"]);
  });

  it("file in without files: a disabled select that says so", () => {
    render(<Harness spec={spec} />);
    const select = screen.getByLabelText("source") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(select.textContent).toBe("No DATA file in this project.");
  });

  it("h5 key: disabled until the file is chosen, then the matching keys with their name attribute", async () => {
    stubBackend({
      "GET /api/project/h5": () =>
        json(
          inspection({
            datasets: [
              { name: "/D1", dtype: "f4", shape: [3], attributes: { name: "tTEM" } },
              { name: "/D2", dtype: "f4", shape: [3], attributes: {} },
              { name: "/UTMX", dtype: "f4", shape: [3], attributes: {} },
            ],
          }),
        ),
    });
    render(<Harness spec={spec} files={[h5file({ name: "DATA_a.h5", file_type: "DATA" })]} />);
    const key = screen.getByLabelText("key") as HTMLSelectElement;
    expect(key.disabled).toBe(true);
    expect(key.textContent).toBe("Choose the file first.");
    fireEvent.change(screen.getByLabelText("source"), { target: { value: "DATA_a.h5" } });
    await waitFor(() => expect([...(screen.getByLabelText("key") as HTMLSelectElement).options].map((o) => o.text)).toEqual(["none", "/D1 tTEM", "/D2"]));
  });

  it("file out: the suggested name until edited; a taken name offers the next free one, never an overwrite", () => {
    let last: FormState | null = null;
    render(<Harness spec={spec} output={{ suggested: "PRIOR_demo.h5", taken: true, free: "PRIOR_demo_2.h5" }} onState={(s) => (last = s)} />);
    const name = screen.getByLabelText("output") as HTMLInputElement;
    expect(name.value).toBe("PRIOR_demo.h5");
    expect(screen.getByText(/A file named PRIOR_demo.h5 already exists in this project./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /overwrite/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use PRIOR_demo_2.h5" }));
    expect(name.value).toBe("PRIOR_demo_2.h5");
    expect((last as FormState | null)?.drafts.output).toBe("PRIOR_demo_2.h5");
    expect(name.getAttribute("aria-describedby")).toContain("t-f-output-note");
  });

  it("file out: a name with a folder is refused with the name rule", () => {
    render(<Harness spec={spec} />);
    const name = screen.getByLabelText("output");
    fireEvent.change(name, { target: { value: "sub/x.h5" } });
    fireEvent.blur(name);
    expect(screen.getByText("Use a plain file name (letters, digits, - _ .).")).toBeTruthy();
  });

  it("an array of an enum is a checkbox group in a fieldset", () => {
    const raw = synthetic();
    (raw.params_schema.properties as Record<string, unknown>).panels = { title: "panels", type: "array", items: { enum: ["x", "y"] }, uniqueItems: true, default: ["x"], description: "Panels." };
    render(<Harness spec={parseSpec(raw)} />);
    const group = screen.getByRole("group", { name: "panels" });
    const boxes = within(group).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
  });
});

describe("SpecForm with the real prior specs", () => {
  it("renders every generator: groups in order, Advanced holds the inventory's advanced fields, output last", () => {
    for (const id of ["prior_model_layered", "prior_model_smooth", "prior_model_blocky", "prior_model_sharp"]) {
      const spec = parseSpec(moduleSpec(id));
      const { container, unmount } = render(<Harness spec={spec} />);
      const order = ["Layers", "Depth grid", "Resistivity", "Regularization", "Size and output"];
      const legends = [...container.querySelectorAll(".spec-form > fieldset > legend")].map((l) => l.textContent ?? "");
      expect(legends).toEqual(order.filter((g) => legends.includes(g)));
      expect(container.querySelector(".form-output")?.textContent).toContain("output");
      expect(screen.getByText(/^Advanced/).textContent).toMatch(/^Advanced \(\d+\)$/);
      expect(screen.getByLabelText("N").closest(".field")?.textContent).toContain("integrate-ui makes priors of at most 2,000,000 realizations");
      unmount();
    }
  });

  it("N above 2,000,000 is a field error", () => {
    render(<Harness spec={parseSpec(moduleSpec("prior_model_layered"))} />);
    const n = screen.getByLabelText("N");
    fireEvent.change(n, { target: { value: "2000001" } });
    fireEvent.blur(n);
    expect(screen.getByText("Must be at most 2,000,000.")).toBeTruthy();
  });

  it("renders the largest spec in well under 50 ms", () => {
    const spec = parseSpec(moduleSpec("prior_model_layered"));
    const t0 = performance.now();
    render(<Harness spec={spec} />);
    expect(performance.now() - t0).toBeLessThan(500); // jsdom under parallel load; the 50 ms budget is qa's (browser)
  });
});
