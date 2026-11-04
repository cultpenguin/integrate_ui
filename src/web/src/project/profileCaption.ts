// The library call that draws the section shown in Explore (AGENT.md §9, docs/design/explore-profile.md §5): a short
// caption under the section and the full, runnable snippet behind "Copy as Python". Text only, built from the view state.
// It must be a call that really draws this view: the panel follows the statistic, and a statistic the library has no
// profile panel for gets no call at all (never a call that draws something else).
import type { Profile, SectionXAxis } from "../viz";

export interface CaptionInput {
  /** The POST file, relative to the project root. */
  path: string;
  /** The library's 1-based model index (`im`). */
  model: number;
  stat: string;
  /** Discrete models: `plot_profile` picks `plot_profile_discrete` itself (panels `mode` / `entropy`, no `key`). */
  discrete: boolean;
  /** The section's source: a drawn profile, else the flight line `line`. */
  profile: Profile | null;
  line: number | null;
  xAxis: SectionXAxis;
  /** Blank gaps wider than this (m); null = off (`gap_threshold=None`). */
  gapThreshold: number | null;
  /**
   * File indices of the profile's soundings in the order the section shows them on the distance axis (the profile
   * route's chainage order). The library's `ii` is in file order; `xaxis='index'` places columns in `ii` order, so the
   * snippet re-orders `ii` to this list. Null when not loaded.
   */
  chainageOrder: ArrayLike<number> | null;
}

export type Caption =
  | {
      readonly kind: "call";
      /** The lines shown under the section (vertices rounded, long lists shortened). */
      readonly short: string;
      /** The full snippet for the clipboard (full-precision vertices, full lists). */
      readonly full: string;
      /** Said when the browser's distance axis has no library equivalent, else null. */
      readonly note: string | null;
    }
  | { readonly kind: "none"; readonly text: string };

export const NO_LIBRARY_CALL = "No library call draws this statistic as a profile";

/** A Python string literal (single quotes, as the library's examples write them). */
export function pyString(s: string): string {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
}

/** A number as Python reads it: integers stay integers, others up to 6 significant digits. */
export function pyNumber(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6)));
}

/** Full precision: JavaScript's shortest round-trip form, which Python parses to the same double. */
const pyExact = (v: number): string => String(v);

function pyList(values: ArrayLike<number>, format: (v: number) => string, shorten: boolean): string {
  const items = Array.from(values, format);
  if (shorten && items.length > 4) return `[${items[0]}, ${items[1]}, …, ${items[items.length - 1]}]`;
  return `[${items.join(", ")}]`;
}

/** The library panel (and `key`) that draws `stat`, or null when no profile panel does. */
export function panelFor(stat: string, discrete: boolean): { panel: string; key: string | null } | null {
  if (discrete) {
    if (stat === "Mode") return { panel: "mode", key: null };
    if (stat === "Entropy") return { panel: "entropy", key: null };
    return null;
  }
  return stat === "Mean" || stat === "Median" || stat === "HarmonicMean" ? { panel: "value", key: stat } : null;
}

const reordered = (input: CaptionInput): boolean =>
  input.profile !== null && input.xAxis === "distance" && input.chainageOrder !== null;

function selectLines(input: CaptionInput, short: boolean): string[] {
  const { profile, line } = input;
  if (profile === null) return [`ii = np.where(LINE == ${line ?? "None"})[0]`];
  const vertex = short ? (v: number) => String(Math.round(v)) : pyExact;
  const xl = pyList(profile.polyline.map((p) => p[0]), vertex, short);
  const yl = pyList(profile.polyline.map((p) => p[1]), vertex, short);
  const tolerance = short ? pyNumber(profile.buffer) : pyExact(profile.buffer);
  const out = [`ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=${xl}, Yl=${yl}, tolerance=${tolerance})`];
  if (reordered(input) && input.chainageOrder !== null) {
    out.push(`ii = np.array(${pyList(input.chainageOrder, (v) => String(Math.round(v)), short)})  # the same soundings in chainage order`);
  }
  return out;
}

function plotLine(input: CaptionInput, file: string, panel: { panel: string; key: string | null }): string {
  const xaxis = input.xAxis === "distance" ? "index" : input.xAxis;
  const gap = input.gapThreshold === null ? "None" : pyNumber(input.gapThreshold);
  const key = panel.key === null ? "" : `, key=${pyString(panel.key)}`;
  return `ig.plot_profile(${file}, ii=ii, im=${input.model}, xaxis='${xaxis}', gap_threshold=${gap}, panels=['${panel.panel}']${key})`;
}

export function profileCaption(input: CaptionInput): Caption {
  const panel = panelFor(input.stat, input.discrete);
  if (panel === null) return { kind: "none", text: NO_LIBRARY_CALL };
  const short = [...selectLines(input, true), plotLine(input, pyString(input.path), panel)].join("\n");
  const numpy = input.profile === null || reordered(input);
  const full = [
    "import integrate as ig",
    ...(numpy ? ["import numpy as np"] : []),
    "",
    `f_post_h5 = ${pyString(input.path)}`,
    "f_data_h5 = f_post_h5  # get_geometry follows the posterior to its DATA file",
    "X, Y, LINE, ELEVATION = ig.get_geometry(f_data_h5)",
    ...selectLines(input, false),
    plotLine(input, "f_post_h5", panel),
    "",
  ].join("\n");
  const along = input.profile === null ? "the line" : "the profile";
  const note =
    input.xAxis === "distance"
      ? `Columns are spaced by distance along ${along} here; the library spaces them evenly (it has no distance axis).`
      : null;
  return { kind: "call", short, full, note };
}
