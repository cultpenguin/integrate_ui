import { afterEach, describe, expect, it } from "vitest";
import fixture from "./fixtures/colours.json";
import { noDataRgb, parseCssColour, readTokens } from "./tokens";

afterEach(() => globalThis.document.documentElement.removeAttribute("style"));

describe("tokens", () => {
  it("parses the colour formats it supports and refuses the rest", () => {
    for (const c of fixture.parse) expect(parseCssColour(c.input), c.input).toEqual(c.rgb);
  });

  it("reads custom properties from <html>, with system fallbacks when absent", () => {
    expect(readTokens().text).toBe("CanvasText");
    expect(noDataRgb()).toEqual([128, 128, 128]);
    globalThis.document.documentElement.style.setProperty("--color-text-muted", fixture.muted.input);
    globalThis.document.documentElement.style.setProperty("--size-text-sm", "12px");
    expect(readTokens().textMuted).toBe(fixture.muted.input);
    expect(readTokens().fontSizePx).toBe(12);
    expect(noDataRgb()).toEqual(fixture.muted.rgb);
  });
});
