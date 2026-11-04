// The library call that draws the section shown in Explore (AGENT.md §9, docs/design/explore-profile.md §5): a short
// caption under the section and the full, runnable snippet behind "Copy as Python". Text only, built from the view state.
import type { Profile, SectionXAxis } from "./profileShim";

export interface CaptionInput {
  /** The POST file, relative to the project root. */
  path: string;
  /** The library's 1-based model index (`im`). */
  model: number;
  stat: string;
  /** Discrete models: `plot_profile` picks `plot_profile_discrete` itself and takes no `key`. */
  discrete: boolean;
  /** The section's source: a drawn profile, else the flight line `line`. */
  profile: Profile | null;
  line: number | null;
  xAxis: SectionXAxis;
  /** Blank gaps wider than this (m); null = off (`gap_threshold=None`). */
  gapThreshold: number | null;
}

export interface Caption {
  /** The two (or one) lines shown under the section. */
  short: string;
  /** The full snippet for the clipboard. */
  full: string;
  /** Said when the browser's distance axis has no library equivalent, else null. */
  note: string | null;
}

/** A Python string literal (single quotes, as the library's examples write them). */
export function pyString(s: string): string {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
}

/** A number as Python reads it: integers stay integers, others up to 6 significant digits. */
export function pyNumber(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6)));
}

function pyList(values: readonly number[], shorten: boolean): string {
  const items = values.map((v) => String(Math.round(v)));
  if (shorten && items.length > 4) return `[${items[0]}, ${items[1]}, …, ${items[items.length - 1]}]`;
  return `[${items.join(", ")}]`;
}

function selectLine(input: CaptionInput, shorten: boolean): string {
  const { profile, line } = input;
  if (profile !== null) {
    const xl = pyList(profile.polyline.map((p) => p[0]), shorten);
    const yl = pyList(profile.polyline.map((p) => p[1]), shorten);
    return `ii, _, _ = ig.find_points_along_line_segments(X, Y, Xl=${xl}, Yl=${yl}, tolerance=${pyNumber(profile.buffer)})`;
  }
  return `ii = np.where(LINE == ${line ?? "None"})[0]`;
}

function plotLine(input: CaptionInput, file: string): string {
  const xaxis = input.xAxis === "distance" ? "index" : input.xAxis;
  const gap = input.gapThreshold === null ? "None" : pyNumber(input.gapThreshold);
  const key = input.discrete ? "" : `, key=${pyString(input.stat)}`;
  return `ig.plot_profile(${file}, ii=ii, im=${input.model}, xaxis='${xaxis}', gap_threshold=${gap}, panels=['value']${key})`;
}

export function profileCaption(input: CaptionInput): Caption {
  const short = `${selectLine(input, true)}\n${plotLine(input, pyString(input.path))}`;
  const full = [
    "import integrate as ig",
    ...(input.profile === null ? ["import numpy as np"] : []),
    "",
    `f_post_h5 = ${pyString(input.path)}`,
    "f_data_h5 = f_post_h5  # get_geometry follows the posterior to its DATA file",
    "X, Y, LINE, ELEVATION = ig.get_geometry(f_data_h5)",
    selectLine(input, false),
    plotLine(input, "f_post_h5"),
    "",
  ].join("\n");
  const along = input.profile === null ? "the line" : "the profile";
  const note =
    input.xAxis === "distance"
      ? `Columns are spaced by distance along ${along} here; the library spaces them evenly (it has no distance axis).`
      : null;
  return { short, full, note };
}
