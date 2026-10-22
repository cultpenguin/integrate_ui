import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOADING_DELAY_MS, LoadingBadge, useDelayedFlag } from "./loading";

describe("useDelayedFlag", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("stays false for the first 400 ms and turns true after them", () => {
    const { result } = renderHook(({ active }) => useDelayedFlag(active), { initialProps: { active: true } });
    expect(LOADING_DELAY_MS).toBe(400);
    expect(result.current).toBe(false);
    act(() => void vi.advanceTimersByTime(399));
    expect(result.current).toBe(false);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it("never turns true for a fast load, and resets at the end of a long one", () => {
    const { result, rerender } = renderHook(({ active }) => useDelayedFlag(active), { initialProps: { active: true } });
    act(() => void vi.advanceTimersByTime(200));
    rerender({ active: false });
    act(() => void vi.advanceTimersByTime(1000));
    expect(result.current).toBe(false);

    rerender({ active: true });
    act(() => void vi.advanceTimersByTime(500));
    expect(result.current).toBe(true);
    rerender({ active: false });
    expect(result.current).toBe(false);
  });

  it("restarts the wait for a new load and clears the timer on unmount (no update afterwards)", () => {
    const { result, rerender, unmount } = renderHook(({ active }) => useDelayedFlag(active), { initialProps: { active: true } });
    act(() => void vi.advanceTimersByTime(300));
    rerender({ active: false });
    rerender({ active: true });
    act(() => void vi.advanceTimersByTime(300));
    expect(result.current).toBe(false); // 300 ms into the second load
    unmount();
    act(() => void vi.advanceTimersByTime(1000)); // a timer that was not cleared would warn here
  });
});

describe("LoadingBadge", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("always renders the same live region; text and badge only after the delay, the badge outside the layout flow", () => {
    const { container, rerender } = render(<LoadingBadge active={false} label="Loading the map…" />);
    const live = container.querySelector("[aria-live='polite']");
    expect(live).toBeTruthy();
    expect(live?.textContent).toBe("");

    rerender(<LoadingBadge active={true} label="Loading the map…" />);
    act(() => void vi.advanceTimersByTime(399));
    expect(container.querySelector("[aria-live='polite']")).toBe(live);
    expect(live?.textContent).toBe("");
    expect(container.querySelector(".loading-badge")).toBeNull();

    act(() => void vi.advanceTimersByTime(1));
    expect(container.querySelector("[aria-live='polite']")).toBe(live); // same node: announced as a change
    expect(live?.textContent).toBe("Loading the map…");
    expect(live?.className).toContain("visually-hidden");
    const badge = container.querySelector(".loading-badge");
    expect(badge?.getAttribute("aria-hidden")).toBe("true");

    rerender(<LoadingBadge active={false} label="Loading the map…" />);
    expect(live?.textContent).toBe("");
    expect(container.querySelector(".loading-badge")).toBeNull();
    expect(screen.queryByText("Loading the map…")).toBeNull();
  });
});
