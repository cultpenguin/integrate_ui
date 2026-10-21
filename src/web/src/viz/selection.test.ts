import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clear, getSelection, setFocus, setLine, subscribe, subscriberCount, useSelection } from "./selection";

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
