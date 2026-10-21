import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clear, clearRegion, getSelection, setFocus, setLine, setRegion, subscribe, subscriberCount, useSelection } from "./selection";

afterEach(() => clear());

describe("selection store", () => {
  it("starts empty and sets focus with its line", () => {
    expect(getSelection()).toEqual({ line: null, focus: null });
    setFocus(42, 7);
    expect(getSelection()).toEqual({ line: 7, focus: 42 });
  });

  it("notifies on change only, and unsubscribes", () => {
    const fn = vi.fn();
    const off = subscribe(fn);
    setFocus(1, 2);
    setFocus(1, 2);
    expect(fn).toHaveBeenCalledTimes(1);
    setLine(3);
    expect(getSelection()).toEqual({ line: 3, focus: null });
    clear();
    clear();
    expect(fn).toHaveBeenCalledTimes(3);
    off();
    setFocus(5, null);
    expect(fn).toHaveBeenCalledTimes(3);
    expect(subscriberCount()).toBe(0);
  });

  it("rejects a non-finite focus and turns a non-finite line into null", () => {
    setFocus(Number.NaN, 1);
    expect(getSelection().focus).toBeNull();
    setFocus(3, Number.NaN);
    expect(getSelection()).toEqual({ line: null, focus: 3 });
  });

  it("is frozen and the snapshot is stable until a change", () => {
    setFocus(1, 1);
    const a = getSelection();
    expect(getSelection()).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
  });

  it("drives React readers and leaves no subscriber after unmount", () => {
    const { result, unmount } = renderHook(() => useSelection());
    expect(result.current.focus).toBeNull();
    act(() => setFocus(9, 4));
    expect(result.current).toEqual({ line: 4, focus: 9 });
    unmount();
    expect(subscriberCount()).toBe(0);
  });
});

describe("region in the selection store", () => {
  const mask = (...on: number[]): Uint8Array => {
    const m = new Uint8Array(6);
    for (const i of on) m[i] = 1;
    return m;
  };

  it("holds a region next to focus and line, with a version that changes with every region", () => {
    expect(getSelection().region).toBeUndefined();
    setRegion(mask(1, 2), 2, "lasso");
    const a = getSelection().region;
    expect(a).toMatchObject({ count: 2, source: "lasso" });
    expect(Array.from(a?.mask ?? [])).toEqual([0, 1, 1, 0, 0, 0]);
    setRegion(mask(1, 2), 2, "lasso");
    expect(getSelection().region?.version).toBeGreaterThan(a?.version ?? 0);
  });

  it("keeps the region when focus or line change, drops it with clearRegion and with clear", () => {
    setRegion(mask(3), 1, "rect");
    const region = getSelection().region;
    setFocus(2, 9);
    expect(getSelection()).toMatchObject({ line: 9, focus: 2, region });
    setLine(4);
    expect(getSelection().region).toBe(region);
    clearRegion();
    expect(getSelection()).toEqual({ line: 4, focus: null });
    setRegion(mask(3), 1, "range");
    clear();
    expect(getSelection()).toEqual({ line: null, focus: null });
  });

  it("notifies on region changes only and refuses a count that cannot be right", () => {
    const fn = vi.fn();
    const off = subscribe(fn);
    clearRegion(); // nothing to clear
    expect(fn).not.toHaveBeenCalled();
    setRegion(mask(0), 99, "lasso");
    setRegion(mask(0), -1, "lasso");
    setRegion(mask(0), 1.5, "lasso");
    expect(fn).not.toHaveBeenCalled();
    setRegion(mask(0), 1, "lasso");
    clearRegion();
    expect(fn).toHaveBeenCalledTimes(2);
    off();
  });

  it("is read by useSelection", () => {
    const { result } = renderHook(() => useSelection());
    act(() => setRegion(mask(0, 1), 2, "range"));
    expect(result.current.region?.count).toBe(2);
  });
});
