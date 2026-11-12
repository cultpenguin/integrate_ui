import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PythonFold, { BACKEND_UNAVAILABLE, COPIED, COPIED_MS, clipboardFallbackText, libraryFunction, libraryFunctions } from "./PythonFold";

const SNIPPET = "import integrate as ig\nX, Y, LINE, ELEVATION = ig.get_geometry(f_data_h5)\nig.plot_profile(f_post_h5, ii=ii, im=1)\n";

const fold = (container: HTMLElement) => container.querySelector("details.python-fold") as HTMLDetailsElement;
const summary = (container: HTMLElement) => fold(container).querySelector("summary") as HTMLElement;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("libraryFunction", () => {
  it("names the last library call as the library exposes it", () => {
    expect(libraryFunction(SNIPPET)).toBe("integrate.plot_profile");
    expect(libraryFunction("integrate.prior_model_layered(N=1000, f_prior_h5=<temp>)")).toBe("integrate.prior_model_layered");
    expect(libraryFunction("import numpy as np\nimport integrate\nnp.random.seed(7)\nintegrate.prior_model_layered(N=5)")).toBe("integrate.prior_model_layered");
    expect(libraryFunction("integrate_plot.plot_prior_stats(f_prior_h5=<file>, im=1); first figure, PNG at dpi<=100")).toBe("integrate.integrate_plot.plot_prior_stats");
    expect(libraryFunction("integrate.integrate_plot.plot_post_stats(f_post_h5, i_plot=i, im=2)")).toBe("integrate.integrate_plot.plot_post_stats");
    expect(libraryFunction("ig.post_to_voronoi_columns('post.h5', ii=np.arange(5)[::3])")).toBe("integrate.post_to_voronoi_columns");
  });

  it("is null for a text that calls no library function", () => {
    expect(libraryFunction("ii = np.where(LINE == 1)[0]")).toBeNull();
    expect(libraryFunction("call path=p.h5&model=2")).toBeNull();
    expect(libraryFunction("my_integrate.plot(1)")).toBeNull();
  });

  it("lists the functions of several texts without repeats", () => {
    expect(libraryFunctions(["integrate.a(1)", null, "integrate_plot.b(2)", "integrate.a(3)", undefined])).toEqual(["integrate.a", "integrate.integrate_plot.b"]);
  });
});

describe("PythonFold", () => {
  it("shows only the label and a closed Show Python; the text stays in the DOM", () => {
    const { container } = render(<PythonFold code={SNIPPET} subject="the section" copy />);
    const label = screen.getByText(/^Library call:/);
    expect(label.textContent).toBe("Library call: integrate.plot_profile");
    expect(fold(container).open).toBe(false);
    expect(summary(container).textContent).toBe("Show Python");
    expect(summary(container).getAttribute("aria-label")).toBe("Show Python for the section");
    expect(summary(container).getAttribute("aria-describedby")).toBe(label.id);
    expect(screen.getByLabelText("Python").textContent).toBe(SNIPPET);
    expect(screen.getByRole("button", { name: "Copy as Python" }).closest("details")).toBe(fold(container));
  });

  it("names several functions, or none, and has no copy unless asked", () => {
    const { container, rerender } = render(<PythonFold code="a" name={["integrate.f", "integrate.g"]} />);
    expect(container.querySelector(".python-fold-label")?.textContent).toBe("Library calls: integrate.f, integrate.g");
    expect(container.querySelector("button")).toBeNull();
    expect(summary(container).getAttribute("aria-label")).toBeNull();
    rerender(<PythonFold code="call path=p.h5" />);
    expect(container.querySelector(".python-fold-label")?.textContent).toBe("Library call");
  });

  it("opens and closes on its focusable summary (a browser turns Enter and Space into this click), and keeps its state when the text changes", () => {
    const { container, rerender } = render(<PythonFold code={SNIPPET} />);
    summary(container).focus();
    expect(document.activeElement).toBe(summary(container));
    fireEvent.click(summary(container));
    expect(fold(container).open).toBe(true);
    rerender(<PythonFold code={`${SNIPPET}# changed`} />);
    expect(fold(container).open).toBe(true);
    expect(screen.getByLabelText("Python").textContent).toContain("# changed");
    fireEvent.click(summary(container));
    expect(fold(container).open).toBe(false);
  });

  it("is closed again on a new mount", () => {
    const first = render(<PythonFold code={SNIPPET} />);
    fireEvent.click(summary(first.container));
    expect(fold(first.container).open).toBe(true);
    first.unmount();
    const second = render(<PythonFold code={SNIPPET} />);
    expect(fold(second.container).open).toBe(false);
  });

  it("copies the shown text: Copied. for 2 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { container } = render(<PythonFold code={SNIPPET} copy />);
    fireEvent.click(summary(container));
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect(await screen.findByText(COPIED)).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(SNIPPET);
    expect(screen.getByText(COPIED).getAttribute("role")).toBe("status");
    act(() => {
      vi.advanceTimersByTime(COPIED_MS + 10);
    });
    expect(screen.queryByText(COPIED)).toBeNull();
  });

  it("keeps Copied. after a click right after mount (no reset effect), and drops it with a new text", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => undefined) } });
    const { rerender } = render(<PythonFold code="integrate.a(1)" copy />);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect(await screen.findByText(COPIED)).toBeTruthy();
    rerender(<PythonFold code="integrate.a(2)" copy />);
    expect(screen.queryByText(COPIED)).toBeNull();
  });

  it("without a clipboard: the text is selected, focus stays on the button, no textarea", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const { container } = render(<PythonFold code={SNIPPET} copy />);
    fireEvent.click(summary(container));
    const button = screen.getByRole("button", { name: "Copy as Python" });
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByText(clipboardFallbackText())).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe(SNIPPET);
    expect(document.activeElement).toBe(button);
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("says Cmd+C on macOS and Ctrl+C elsewhere", () => {
    expect(clipboardFallbackText(true)).toBe("The clipboard is not available: the Python is selected, press Cmd+C to copy.");
    expect(clipboardFallbackText(false)).toBe("The clipboard is not available: the Python is selected, press Ctrl+C to copy.");
  });

  it("a copy function answers the text at the click; the status survives the page showing that text afterwards", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const copy = vi.fn(async () => "integrate.f(N=5)");
    const { rerender } = render(<PythonFold code={null} name="integrate.f" copy={copy} />);
    expect(screen.queryByLabelText("Python")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect(await screen.findByText(COPIED)).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("integrate.f(N=5)");
    rerender(<PythonFold code="integrate.f(N=5)" name="integrate.f" copy={copy} />);
    expect(screen.getByText(COPIED)).toBeTruthy();
  });

  it("a copy function may answer a status (backend unavailable) or nothing", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { rerender } = render(<PythonFold code={null} copy={async () => ({ status: BACKEND_UNAVAILABLE })} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    expect(await screen.findByText(BACKEND_UNAVAILABLE)).toBeTruthy();
    const none = vi.fn(async () => null);
    rerender(<PythonFold code="integrate.a(1)" copy={none} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy as Python" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(none).toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
