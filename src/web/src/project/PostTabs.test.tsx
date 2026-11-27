import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PostTabs from "./PostTabs";

function Mounted({ label, onMount }: { label: string; onMount?: () => void }) {
  const [once] = useState(() => {
    onMount?.();
    return true;
  });
  void once;
  return <p>{label}</p>;
}

describe("PostTabs", () => {
  it("is an accessible tab list with Explore selected first", () => {
    render(<PostTabs path="a.h5" explore={<p>explore content</p>} decision={<p>decision content</p>} view3d={<p>3d content</p>} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Explore", "3D", "Ask"]);
    expect(screen.getByRole("tablist", { name: "View of this posterior" })).toBeTruthy();
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("false");
    expect(tabs[1]?.getAttribute("tabindex")).toBe("-1");
    expect(screen.getByRole("tabpanel", { name: "Explore" })).toBeTruthy();
    expect(screen.getByText("explore content")).toBeTruthy();
  });

  it("mounts the Ask content only when it is first shown, then keeps it mounted while hidden", () => {
    const onMount = vi.fn();
    render(<PostTabs path="a.h5" explore={<p>explore content</p>} decision={<Mounted label="decision content" onMount={onMount} />} view3d={<p>3d content</p>} />);
    expect(onMount).not.toHaveBeenCalled();
    expect(screen.queryByText("decision content")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Ask" }));
    expect(onMount).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("tabpanel", { name: "Ask" })).toBeTruthy();
    expect(screen.queryByRole("tabpanel", { name: "Explore" })).toBeNull(); // hidden panels leave the accessibility tree
    expect(screen.getByText("explore content")).toBeTruthy(); // still mounted

    fireEvent.click(screen.getByRole("tab", { name: "Explore" }));
    expect(screen.getByText("decision content")).toBeTruthy();
    expect(onMount).toHaveBeenCalledTimes(1);
  });

  it("moves between tabs with the arrow keys, Home and End", () => {
    render(<PostTabs path="a.h5" explore={<p>e</p>} decision={<p>d</p>} view3d={<p>3d</p>} />);
    const explore = screen.getByRole("tab", { name: "Explore" });
    fireEvent.keyDown(explore, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "3D" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "3D" }));
    fireEvent.keyDown(screen.getByRole("tab", { name: "3D" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Ask" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Ask" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Explore" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Explore" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "Ask" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Ask" }), { key: "Home" });
    expect(screen.getByRole("tab", { name: "Explore" }).getAttribute("aria-selected")).toBe("true");
  });

  it("remembers the tab per file", () => {
    const { rerender } = render(<PostTabs path="a.h5" explore={<p>e</p>} decision={<p>d</p>} view3d={<p>3d</p>} />);
    fireEvent.click(screen.getByRole("tab", { name: "Ask" }));
    rerender(<PostTabs path="b.h5" explore={<p>e</p>} decision={<p>d</p>} view3d={<p>3d</p>} />);
    expect(screen.getByRole("tab", { name: "Explore" }).getAttribute("aria-selected")).toBe("true");
    rerender(<PostTabs path="a.h5" explore={<p>e</p>} decision={<p>d</p>} view3d={<p>3d</p>} />);
    expect(screen.getByRole("tab", { name: "Ask" }).getAttribute("aria-selected")).toBe("true");
  });

  it("has a 3D tab before Ask, mounted on first visit and then only hidden", () => {
    const onMount = vi.fn();
    render(<PostTabs path="a.h5" explore={<p>e</p>} decision={<p>d</p>} view3d={<Mounted label="3d content" onMount={onMount} />} />);
    expect(onMount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "3D" }));
    expect(screen.getByRole("tabpanel", { name: "3D" })).toBeTruthy();
    expect(screen.getByText("3d content")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Explore" }));
    expect(screen.queryByRole("tabpanel", { name: "3D" })).toBeNull();
    expect(screen.getByText("3d content")).toBeTruthy(); // hidden, still mounted
    fireEvent.click(screen.getByRole("tab", { name: "3D" }));
    expect(onMount).toHaveBeenCalledTimes(1);
  });

  it("keeps the Ask tab under the module id `decision`: Ask is the tab that shows the decision content", () => {
    render(<PostTabs path="a.h5" explore={<p>e</p>} decision={<p>ask content</p>} view3d={<p>3d</p>} />);
    const ask = screen.getByRole("tab", { name: "Ask" });
    expect(ask.id.endsWith("-tab-decision")).toBe(true);
    fireEvent.click(ask);
    expect(screen.getByRole("tabpanel", { name: "Ask" }).textContent).toBe("ask content");
    expect(screen.queryByRole("tab", { name: "Decision" })).toBeNull();
  });
});
