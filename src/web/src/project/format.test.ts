import { describe, expect, it } from "vitest";
import { breadcrumbs, formatModified, formatSize, isSafeRelative, joinPath, safeText } from "./format";

describe("formatSize", () => {
  it("formats bytes with binary units", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(1023)).toBe("1023 B");
    expect(formatSize(1536)).toBe("1.5 KiB");
    expect(formatSize(5 * 1024 * 1024)).toBe("5.0 MiB");
    expect(formatSize(3 * 1024 ** 3)).toBe("3.0 GiB");
  });

  it("shows a dash when the size is unknown or not a size", () => {
    expect(formatSize(null)).toBe("-");
    expect(formatSize(Number.NaN)).toBe("-");
    expect(formatSize(-1)).toBe("-");
  });
});

describe("formatModified", () => {
  it("formats an ISO timestamp as UTC, independent of the browser locale", () => {
    expect(formatModified("2026-10-19T08:30:15Z")).toBe("2026-10-19 08:30 UTC");
  });

  it("shows a dash for null and an invalid timestamp", () => {
    expect(formatModified(null)).toBe("-");
    expect(formatModified("not a date")).toBe("-");
  });
});

describe("safeText", () => {
  it("passes ordinary text through", () => {
    expect(safeText("PRIOR_N1000.h5")).toBe("PRIOR_N1000.h5");
    expect(safeText("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });

  it("makes control and bidi override characters visible", () => {
    expect(safeText("evil‮gnp.h5")).toBe("evil\\u202egnp.h5");
    expect(safeText("bell\u0007.h5")).toBe("bell\\u0007.h5");
    expect(safeText("a⁦b⁩c")).toBe("a\\u2066b\\u2069c");
  });

  it("truncates with an explicit count and stays cheap for a huge string", () => {
    const huge = "x".repeat(10 * 1024 * 1024);
    const out = safeText(huge);
    expect(out.startsWith("x".repeat(200))).toBe(true);
    expect(out.endsWith("...(+10485560 chars)")).toBe(true);
    expect(out.length).toBeLessThan(260);
  });
});

describe("relative paths", () => {
  it("joins with a slash and never produces a parent reference", () => {
    expect(joinPath("", "a")).toBe("a");
    expect(joinPath("a", "b.h5")).toBe("a/b.h5");
    expect(joinPath("a", "..")).toBeNull();
    expect(joinPath("a", ".")).toBeNull();
    expect(joinPath("a", "")).toBeNull();
    expect(joinPath("a", "b/c")).toBeNull();
    expect(joinPath("a", "b\\c")).toBeNull();
  });

  it("accepts only clean project-relative paths", () => {
    expect(isSafeRelative("")).toBe(true);
    expect(isSafeRelative("a/b")).toBe(true);
    expect(isSafeRelative("../a")).toBe(false);
    expect(isSafeRelative("a/../b")).toBe(false);
    expect(isSafeRelative("/abs")).toBe(false);
    expect(isSafeRelative("a//b")).toBe(false);
    expect(isSafeRelative("a/./b")).toBe(false);
    expect(isSafeRelative("a\\b")).toBe(false);
  });

  it("builds breadcrumbs from the root", () => {
    expect(breadcrumbs("")).toEqual([]);
    expect(breadcrumbs("a/b/c")).toEqual([
      { label: "a", path: "a" },
      { label: "b", path: "a/b" },
      { label: "c", path: "a/b/c" },
    ]);
  });
});
