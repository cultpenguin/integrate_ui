// Design tokens as the canvases need them (AGENT.md rule 7). Colours are read from the CSS custom
// properties of `<html>` with `getComputedStyle` once per draw; there are no colour literals here.
// When a token is empty (jsdom, or the sheet is not loaded) the fallbacks are CSS system keywords.
import { useEffect, useState } from "react";

export interface VizTokens {
  text: string;
  textMuted: string;
  border: string;
  surface: string;
  surfaceRaised: string;
  accent: string;
  /** Text on an accent (or a strong) fill: `--color-accent-text`. */
  accentText: string;
  /** The POST type colour: a translucent fill only (below 3:1 in light, it must not carry information). */
  post: string;
  /** The data/model series colour of the sounding view: legible on both themes (the accent is not on dark). */
  series: string;
  /** The PRIOR type colour (the library draws prior data in wheat). */
  prior: string;
  font: string;
  fontSizePx: number;
}

export function readTokens(): VizTokens {
  const style = globalThis.getComputedStyle(globalThis.document.documentElement);
  const get = (name: string, fallback: string): string => {
    const v = style.getPropertyValue(name).trim();
    return v === "" ? fallback : v;
  };
  const size = Number.parseFloat(get("--size-text-sm", "12"));
  return {
    text: get("--color-text", "CanvasText"),
    textMuted: get("--color-text-muted", "GrayText"),
    border: get("--color-border", "GrayText"),
    surface: get("--color-surface", "Canvas"),
    surfaceRaised: get("--color-surface-raised", "Canvas"),
    accent: get("--color-accent", "Highlight"),
    accentText: get("--color-accent-text", "HighlightText"),
    post: get("--color-kind-post", "Highlight"),
    series: get("--color-kind-data", "Highlight"),
    prior: get("--color-kind-prior", "Mark"),
    font: get("--font-sans", "sans-serif"),
    fontSizePx: Number.isFinite(size) && size > 0 ? size : 12,
  };
}

/** Neutral grey used only when the token cannot be parsed (tests). */
const FALLBACK_RGB: readonly [number, number, number] = [128, 128, 128];

/** `#rgb` / `#rrggbb` (what the token sheet emits) or `rgb(r, g, b)`; anything else -> `null`. */
export function parseCssColour(text: string): [number, number, number] | null {
  const s = text.trim().toLowerCase();
  if (s.startsWith("#")) {
    const h = s.slice(1);
    if (!/^[0-9a-f]+$/.test(h)) return null;
    if (h.length === 3) return [0, 1, 2].map((i) => Number.parseInt(h.charAt(i).repeat(2), 16)) as [number, number, number];
    if (h.length === 6 || h.length === 8) {
      return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
    }
    return null;
  }
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(s);
  if (m === null) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])].map((v) => Math.min(255, v)) as [number, number, number];
}

/** The "no data" colour (a neutral token: `--color-text-muted`). */
export function noDataRgb(tokens: VizTokens = readTokens()): [number, number, number] {
  return parseCssColour(tokens.textMuted) ?? [...FALLBACK_RGB];
}

/** Bumps when the theme changes (`data-theme` on `<html>` or the OS preference), so canvases redraw. */
export function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = (): void => setVersion((v) => v + 1);
    const observer = new MutationObserver(bump);
    observer.observe(globalThis.document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const media = typeof globalThis.matchMedia === "function" ? globalThis.matchMedia("(prefers-color-scheme: dark)") : null;
    media?.addEventListener?.("change", bump);
    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", bump);
    };
  }, []);
  return version;
}
