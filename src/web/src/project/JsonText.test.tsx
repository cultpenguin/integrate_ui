import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import JsonText, { jsonText } from "./JsonText";

describe("jsonText (R68)", () => {
  it("shows scalars as plain text", () => {
    expect(jsonText("PRIOR")).toBe("PRIOR");
    expect(jsonText(3)).toBe("3");
    expect(jsonText(true)).toBe("true");
    expect(jsonText(null)).toBe("null");
  });

  it("shows arrays and objects as compact JSON", () => {
    expect(jsonText([1, "a", null])).toBe('[1,"a",null]');
    expect(jsonText({ a: 1, b: [true] })).toBe('{"a":1,"b":[true]}');
  });

  it("keeps a hostile key such as __proto__ as data", () => {
    const value = JSON.parse('{"__proto__": {"x": 1}, "constructor": 2}');
    expect(jsonText(value)).toBe('{"__proto__":{"x":1},"constructor":2}');
    expect(({} as Record<string, unknown>)["x"]).toBeUndefined();
  });

  it("cuts a 10 MB string with an explicit count", () => {
    const out = jsonText("x".repeat(10 * 1024 * 1024));
    expect(out.endsWith("...(+10485560 chars)")).toBe(true);
    expect(out.length).toBeLessThan(260);
  });

  it("bounds a deeply nested array and a huge array without recursing without limit", () => {
    let deep: unknown[] = [];
    for (let i = 0; i < 100_000; i += 1) deep = [deep];
    const out = jsonText(deep as never);
    expect(out.length).toBeLessThan(260);
    expect(jsonText(Array.from({ length: 1_000_000 }, (_, i) => i)).length).toBeLessThan(260);
  });

  it("makes control and bidi characters visible", () => {
    expect(jsonText("a‮b")).toBe("a\\u202eb");
  });

  it("renders markup as text, not elements", () => {
    const { container } = render(<JsonText value="<img src=x onerror=alert(1)>" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("<img src=x onerror=alert(1)>");
  });
});
