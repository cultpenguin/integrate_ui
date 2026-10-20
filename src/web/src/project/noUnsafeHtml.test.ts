/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

// Rendering of file-derived data is plain React text only (Review Focus 3).
const all = import.meta.glob(["../**/*.ts", "../**/*.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const sources = Object.fromEntries(Object.entries(all).filter(([path]) => !/\.test\.tsx?$/.test(path)));

describe("web sources", () => {
  it("finds the sources it scans", () => {
    expect(Object.keys(sources).some((path) => path.endsWith("useProject.ts"))).toBe(true);
  });

  it("never use raw HTML injection", () => {
    for (const [path, text] of Object.entries(sources)) {
      expect(text, path).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|document\.write/);
    }
  });
});
