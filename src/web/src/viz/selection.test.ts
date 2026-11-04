import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clear,
  clearProfile,
  clearRegion,
  getSelection,
  normaliseProfile,
  polylineLength,
  setFocus,
  setLine,
  setProfile,
  setRegion,
  subscribe,
  subscriberCount,
  useSelection,
} from "./selection";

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

describe("profile in the selection store (explore-profile.md §1)", () => {
  const LINE: [number, number][] = [
    [600000, 6100000],
    [600300, 6100400],
    [600900, 6100400],
  ];
  const along = (n: number): [number, number][] => Array.from({ length: n }, (_, i) => [i, 0] as [number, number]);

  it("sets a frozen profile with a version, keeping focus, line and region", () => {
    const m = new Uint8Array(4);
    m[1] = 1;
    setFocus(12, 3);
    setRegion(m, 1, "lasso");
    const region = getSelection().region;
    setProfile(LINE, 100);
    const s = getSelection();
    expect(s).toMatchObject({ line: 3, focus: 12, region });
    expect(s.profile?.polyline).toEqual(LINE);
    expect(s.profile?.buffer).toBe(100);
    expect(Object.isFrozen(s.profile)).toBe(true);
    expect(Object.isFrozen(s.profile?.polyline)).toBe(true);
    // only the buffer changes: a new profile with a new version
    const before = s.profile;
    setProfile(LINE, 250);
    expect(getSelection().profile?.buffer).toBe(250);
    expect(getSelection().profile?.version).toBeGreaterThan(before?.version ?? 0);
    expect(getSelection().profile).not.toBe(before);
  });

  it("does not keep a reference to the caller's array", () => {
    const line = LINE.map((v) => [...v] as [number, number]);
    setProfile(line, 100);
    (line[0] as [number, number])[0] = 0;
    expect(getSelection().profile?.polyline[0]).toEqual([600000, 6100000]);
  });

  it("drops consecutive vertices closer than 0.5 m and refuses unusable polylines without publishing", () => {
    setProfile([[0, 0], [0.3, 0], [10, 0], [10, 0.2]], 5);
    expect(getSelection().profile?.polyline).toEqual([[0, 0], [10, 0]]);
    clear();
    const fn = vi.fn();
    const off = subscribe(fn);
    setProfile([[0, 0]], 5);
    setProfile([[0, 0], [0.4, 0]], 5); // one vertex after merging
    setProfile(LINE, 0);
    setProfile(LINE, -1);
    setProfile(LINE, Number.NaN);
    setProfile(LINE, Number.POSITIVE_INFINITY);
    setProfile([[0, 0], [Number.NaN, 1]], 5);
    setProfile(along(201), 5);
    expect(fn).not.toHaveBeenCalled();
    expect(getSelection().profile).toBeUndefined();
    setProfile(along(200), 5);
    expect(getSelection().profile?.polyline.length).toBe(200);
    off();
  });

  it("setLine clears the profile; setFocus and the region keep it", () => {
    setProfile(LINE, 100);
    const profile = getSelection().profile;
    setFocus(7, 2);
    expect(getSelection().profile).toBe(profile);
    expect(getSelection().line).toBe(2); // the focus's line is still stored
    const m = new Uint8Array(3);
    m[0] = 1;
    setRegion(m, 1, "rect");
    expect(getSelection().profile).toBe(profile);
    clearRegion();
    expect(getSelection().profile).toBe(profile);
    setLine(2);
    expect(getSelection()).toEqual({ line: 2, focus: null });
    expect("profile" in getSelection()).toBe(false);
  });

  it("clearProfile drops only the profile; clear drops everything", () => {
    const m = new Uint8Array(3);
    m[2] = 1;
    setFocus(7, 2);
    setRegion(m, 1, "rect");
    setProfile(LINE, 100);
    const fn = vi.fn();
    const off = subscribe(fn);
    clearProfile();
    expect(getSelection().profile).toBeUndefined();
    expect(getSelection()).toMatchObject({ line: 2, focus: 7 });
    expect(getSelection().region?.count).toBe(1);
    clearProfile(); // nothing to clear: no notification
    expect(fn).toHaveBeenCalledTimes(1);
    setProfile(LINE, 100);
    clear();
    expect(getSelection()).toEqual({ line: null, focus: null });
    expect("profile" in getSelection()).toBe(false);
    off();
  });

  it("measures and normalises polylines", () => {
    expect(polylineLength([[0, 0], [3, 4], [3, 10]])).toBe(11);
    expect(normaliseProfile([[1, 2]])).toBeNull();
    expect(normaliseProfile([[1, 2], [4, 6]])).toEqual([[1, 2], [4, 6]]);
  });

  it("drives React readers", () => {
    const { result } = renderHook(() => useSelection());
    act(() => setProfile(LINE, 30));
    expect(result.current.profile?.buffer).toBe(30);
    act(() => clearProfile());
    expect(result.current.profile).toBeUndefined();
  });
});
