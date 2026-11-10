// The words and the Python of the data browser's region panel (docs/design/data-browser.md "Region data panel"):
// title, layer toggles (with the reason a layer cannot be drawn), caption, Copy as Python and the table rows.
// Pure functions; the only place that reads the fields of `RegionData` / `RegionPosterior` outside the plot.
import { pyString } from "./profileCaption";
import { statsOf, type MapTool, type RegionData, type RegionLayers, type RegionPosterior } from "../viz";

export type RegionLayer = keyof RegionLayers;

/** Thousands separators, the same in every locale (the design's `1,234`). */
export const count = (n: number): string => n.toLocaleString("en-US");

export const ordinal = (n: number): string => {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th"}`;
};

export const REGION_EMPTY = "The region holds no soundings of this map.";
export const REGION_LOADING = "Loading the data of the region…";

// ---- finding the region data (docs/design/data-browser.md "Finding the region data (2026-11-10)") ----

/** Under the map while there is no region: the lasso and box exist and what they do. */
export const REGION_DRAW_HINT = "Draw a lasso (L) or a box (B) on the map to plot all data of the soundings inside.";
/** Where the panel opens, while there is no region or the region holds no soundings. */
export const REGION_PLACEHOLDER = `Region data appear here. ${REGION_DRAW_HINT}`;

const soundingsWord = (n: number): string => `${count(n)} ${n === 1 ? "sounding" : "soundings"}`;

/** The jump button's visible words; the arrow `↓` follows in an aria-hidden span. */
export const regionJumpText = (n: number): string => `Region: ${soundingsWord(n)} — data below`;
export const REGION_JUMP_ARROW = "↓";
/** The jump button's accessible name (the arrow is not read). */
export const regionJumpLabel = (n: number): string => `Region of ${soundingsWord(n)}: go to its data plot`;

/**
 * The map tool purpose lines of the data browser (docs/design/data-browser.md "Map tool hints in the data browser",
 * changed 2026-11-10: name the key and say the plot scrolls into view). Passed to `MapView` as `toolPurpose`.
 */
export const DATA_BROWSER_MAP_PURPOSE: Readonly<Partial<Record<MapTool, string>>> = {
  pan: "Pan: drag to move, wheel to zoom. Click a dot to see its data.",
  lasso: "Lasso (L): select soundings to plot all their data. Drag a free shape; the plot opens below the map and scrolls into view.",
  box: "Box (B): select soundings to plot all their data. Drag a rectangle; the plot opens below the map and scrolls into view.",
};
export const REGION_POSTERIOR_SOUNDINGS = 200;
export const REGION_CURVES = 1000;
export const REGION_POSTERIOR_NR = 100;

/** `Data of 1,234 soundings in the region (D1); 1,000 curves drawn` (or `; all drawn`, or the one-sounding note). */
export function regionTitle(nSelected: number, dataId: number, nCurves: number | null): string {
  const head = `Data of ${count(nSelected)} ${nSelected === 1 ? "sounding" : "soundings"} in the region (D${dataId})`;
  if (nCurves === null) return head;
  if (nSelected === 1) return `${head}; one sounding: no spread`;
  return nCurves < nSelected ? `${head}; ${count(nCurves)} curves drawn` : `${head}; all drawn`;
}

export const strideHint = (stride: number): string => `The map shows every ${ordinal(stride)} sounding; the region holds the drawn ones.`;

/** The soundings that give the posterior band: the subsample size before the answer, its `m` after. */
export const posteriorSoundings = (nSelected: number, posterior: RegionPosterior | null): number =>
  posterior?.nPost ?? Math.min(REGION_POSTERIOR_SOUNDINGS, nSelected);

export const posteriorLoadingText = (m: number): string => `Computing posterior predicted data of ${count(m)} ${m === 1 ? "sounding" : "soundings"}…`;

export interface LayerState {
  readonly key: RegionLayer;
  readonly label: string;
  /** Null when the layer can be drawn, else why not (the disabled button's title). */
  readonly reason: string | null;
}

export interface LayerContext {
  readonly isPost: boolean;
  /** A DATA file with a PRIOR chosen in the picker. */
  readonly priorChosen: boolean;
}

export const NO_PRIOR_CHOSEN = "Choose a PRIOR file to see its data band.";
export const PRIOR_UNFIT = "The chosen PRIOR has no data of this type: there is no prior band.";
export const POST_PRIOR_MISSING = "The PRIOR this posterior names was not found or has no data of this type: there is no prior band.";
export const PRIOR_MERGED = "This posterior is merged from flight-height intervals, each with its own prior: there is no single prior band.";
export const NO_NOISE = "This data type has no noise (no d_std or Cd): there are no error bars.";
export const NEED_POST = "Posterior predicted data need a POST file.";
export const NO_PREDICTED = "None of the region's soundings has posterior predicted data.";
export const ONE_SOUNDING = "One sounding has no spread.";

/** The legend toggles of the region plot, back to front, with the reason a layer cannot be drawn. */
export function layerStates(data: RegionData, posterior: RegionPosterior | null, ctx: LayerContext): LayerState[] {
  const m = data.meta;
  const one = m.n_selected === 1;
  const prior =
    m.prior_source === "first_rows" && data.prior !== null
      ? null
      : m.prior_source === "merged"
        ? PRIOR_MERGED
        : ctx.isPost
          ? POST_PRIOR_MISSING
          : ctx.priorChosen
            ? PRIOR_UNFIT
            : NO_PRIOR_CHOSEN;
  // the error bars are the route's noise band (absent without noise, or from an older server)
  const noise = (data.noiseBand ?? null) === null ? NO_NOISE : null;
  const post = !ctx.isPost ? NEED_POST : posterior !== null && posterior.nPost === 0 ? NO_PREDICTED : null;
  const nPost = posteriorSoundings(m.n_selected, posterior);
  const soundings = (n: number) => `${count(n)} ${n === 1 ? "sounding" : "soundings"}`;
  return [
    { key: "prior", label: "Prior data p5–p95", reason: prior },
    { key: "curves", label: `Observed, ${soundings(data.nCurves)}`, reason: null },
    { key: "envelope", label: `Observed p5–p95 (all ${count(m.n_selected)})`, reason: one ? ONE_SOUNDING : null },
    { key: "noise", label: `±2·median d_std (${m.noise_source})`, reason: noise },
    { key: "posterior", label: one ? `Posterior predicted p50 (${soundings(nPost)})` : `Posterior predicted p5–p95 and p50 (${soundings(nPost)})`, reason: post },
  ];
}

/** Always drawn (no toggle): the legend shows it as a key. */
export const OBSERVED_P50 = "Observed p50";

/** Sorted distinct indices as the shortest `np.r_[...]` runs: `a:b` for steps of 1, `a:b:s` for even steps, else single values. */
export function npRuns(indices: ArrayLike<number>): string {
  const v = Array.from(new Set(Array.from(indices))).sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < v.length) {
    const a = v[i] as number;
    let j = i + 1;
    if (j < v.length) {
      const step = (v[j] as number) - a;
      while (j + 1 < v.length && (v[j + 1] as number) - (v[j] as number) === step) j++;
      // a run needs 3 values or more: two are as short written one by one
      if (j - i + 1 >= 3) {
        const end = (v[j] as number) + step;
        parts.push(step === 1 ? `${a}:${end}` : `${a}:${end}:${step}`);
        i = j + 1;
        continue;
      }
    }
    parts.push(String(a));
    i++;
  }
  return `np.r_[${parts.join(", ")}]`;
}

/** What the caption and Copy as Python say: the files, the region and the answers that were drawn. */
export interface RegionCallInput {
  /** The DATA or POST file of the browser. */
  readonly path: string;
  readonly isPost: boolean;
  readonly dataId: number;
  /** The region's file indices. */
  readonly indices: ArrayLike<number>;
  /** The PRIOR chosen for a DATA file (null: none; a POST file names its own). */
  readonly prior: string | null;
  /** The data type's `noise_model` attribute (null: missing; `plot_data` then fails). */
  readonly noiseModel: string | null;
  readonly data: RegionData | null;
  readonly posterior: RegionPosterior | null;
}

/** `plot_data` reads `/D{id}/d_std` and the `noise_model` attribute: without either it raises. */
const plotDataWorks = (input: RegionCallInput): boolean =>
  input.noiseModel !== null && (input.data === null || input.data.meta.noise_source === "d_std");

const priorBand = (data: RegionData | null): boolean => data !== null && data.meta.prior_source === "first_rows" && data.prior !== null;
const merged = (posterior: RegionPosterior | null): boolean => (posterior?.meta.n_bins ?? 0) > 1;
const postBand = (input: RegionCallInput): boolean => input.isPost && input.posterior !== null && input.posterior.nPost > 0;

/** The caption under the region plot: no library figure draws it, so it says where every layer comes from. */
export function regionCaption(input: RegionCallInput): string {
  const { dataId, data, posterior } = input;
  const raw = plotDataWorks(input)
    ? `Raw data: integrate.plot_data(f_data_h5, i_plot=ii, Dkey='D${dataId}', plType='plot')`
    : `Raw data: the region's rows of /D${dataId}/d_obs (integrate.plot_data needs /D${dataId}/d_std and a noise_model)`;
  const stats = data === null ? null : statsOf(data);
  const sample = stats !== null && stats.subsampled ? ` (a seeded subsample of ${count(stats.nStats)} of the ${count(data?.meta.n_selected ?? 0)} soundings)` : "";
  const parts = [`No exact library figure. ${raw}`, `statistics: numpy nanpercentile over the region's rows of /D${dataId}/d_obs${sample}`];
  if (data !== null && priorBand(data)) {
    parts.push(`prior band: PRIOR /D${data.meta.id_prior}: p5–p95 of the first ${count(data.meta.n_prior_quantile_rows)} realizations`);
  }
  if (posterior !== null && postBand(input)) {
    const pm = posterior.meta;
    parts.push(
      `posterior band: median predicted data of ${count(posterior.nPost)} ${posterior.nPost === 1 ? "sounding" : "soundings"}, ${count(pm.nr)} realizations each, seed ${pm.seed}${merged(posterior) ? `, each from its own flight-height interval (${pm.n_bins})` : ""}`,
    );
  }
  return `${parts.join("; ")}.`;
}

/** Copy as Python: the region's raw data with the library, and every layer of the panel with numpy and h5py. */
export function regionPython(input: RegionCallInput): string {
  const { path, isPost, dataId, indices, data, posterior } = input;
  const n = new Set(Array.from(indices)).size;
  const noise = data?.meta.noise_source ?? "none";
  const prior = priorBand(data);
  const post = postBand(input) && posterior !== null;
  const idPrior = data?.meta.id_prior ?? dataId;
  const needH5 = isPost || prior || noise === "Cd";
  const lines: string[] = [...(needH5 ? ["import h5py"] : []), "import numpy as np", "import integrate as ig", ""];
  if (isPost) {
    lines.push(
      `f_post_h5 = ${pyString(path)}`,
      'with h5py.File(f_post_h5, "r") as f:',
      '    f_data_h5 = f.attrs["f5_data"]  # the DATA file this posterior names',
      '    f_prior_h5 = f.attrs["f5_prior"]  # and its PRIOR file',
    );
  } else {
    lines.push(`f_data_h5 = ${pyString(path)}`);
    if (prior && input.prior !== null) lines.push(`f_prior_h5 = ${pyString(input.prior)}`);
  }
  lines.push(`ii = ${npRuns(indices)}  # the region: ${count(n)} ${n === 1 ? "sounding" : "soundings"} (file indices)`);
  if (plotDataWorks(input)) {
    lines.push(`ig.plot_data(f_data_h5, i_plot=ii, Dkey="D${dataId}", plType="plot", hardcopy=False)  # raw data of the region`);
  } else {
    const why = input.noiseModel === null ? `/D${dataId} has no noise_model attribute` : `/D${dataId} has no d_std${noise === "Cd" ? " (only Cd)" : ""}`;
    lines.push(`# ig.plot_data(f_data_h5, i_plot=ii, Dkey="D${dataId}", plType="plot") is left out: it raises here (${why})`);
  }
  lines.push(`DATA = ig.load_data(f_data_h5, id_arr=[${dataId}], ii=ii)`, 'd_obs = DATA["d_obs"][0]');
  const stats = data === null ? null : statsOf(data);
  if (stats !== null && stats.subsampled) {
    lines.push(`# the panel's statistics used a seeded subsample of ${count(stats.nStats)} of these ${count(n)} soundings; these lines use them all`);
  }
  lines.push("obs_pct = np.nanpercentile(d_obs, [5, 50, 95], axis=0)  # observed p5, p50, p95 by data number (the envelope)");
  if (noise === "d_std") {
    lines.push('std_pct = np.nanpercentile(DATA["d_std"][0], [5, 50, 95], axis=0)  # the same of d_std');
  } else if (noise === "Cd") {
    lines.push(
      `Cd = DATA["Cd"][0]  # the whole /D${dataId}/Cd (load_data does not index it by ii)`,
      "d_std = np.sqrt(np.diagonal(Cd[ii], axis1=1, axis2=2)) if Cd.ndim == 3 else np.sqrt(Cd[ii])",
      "std_pct = np.nanpercentile(d_std, [5, 50, 95], axis=0)  # the same of sqrt(diag(Cd))",
    );
  }
  if (noise !== "none") {
    lines.push(`noise_band = obs_pct[1] + np.array([[-2.0], [2.0]]) * std_pct[1]  # the error bars: observed p50 -/+ 2 * median ${noise === "Cd" ? "sqrt(diag(Cd))" : "d_std"}`);
  }
  if (prior && data !== null) {
    lines.push(
      'with h5py.File(f_prior_h5, "r") as f:',
      `    d_prior = f["/D${idPrior}"][:${data.meta.n_prior_quantile_rows}]  # its first ${count(data.meta.n_prior_quantile_rows)} realizations`,
      "prior_pct = np.nanpercentile(d_prior, [5, 50, 95], axis=0)  # the prior band (p5, p95)",
    );
  }
  if (isPost && posterior !== null && posterior.nPost === 0) {
    lines.push("# no posterior band: none of the region's soundings has predicted data");
  } else if (post && merged(posterior)) {
    lines.push(
      `# the posterior band is left out: this posterior is merged from ${posterior.meta.n_bins} flight-height intervals (f5_post_bin),`,
      "# each sounding's i_use and PRIOR come from its own interval's files, which this script does not read",
    );
  } else if (post) {
    const pm = posterior.meta;
    lines.push(
      `post_index = ${npRuns(posterior.postIndex)}  # the band's ${count(posterior.nPost)} soundings: a seeded subsample (seed ${pm.seed}) of the region`,
      `nr = ${pm.nr}  # accepted realizations per sounding`,
      'with h5py.File(f_post_h5, "r") as f:',
      '    i_use = f["i_use"][post_index, :nr]  # the first nr accepted realizations of each',
      "medians = []",
      'with h5py.File(f_prior_h5, "r") as f:',
      `    d_prior_all = f["/D${idPrior}"]`,
      "    for rows in i_use:",
      "        u, back = np.unique(rows, return_inverse=True)  # h5py reads sorted, distinct rows",
      "        medians.append(np.nanmedian(d_prior_all[u][back], axis=0))  # the sounding's median predicted data",
      "post_pct = np.nanpercentile(medians, [5, 50, 95], axis=0)  # the posterior band and its p50",
    );
  } else if (isPost) {
    lines.push("# the posterior band was still being computed when this was copied");
  }
  lines.push("");
  return lines.join("\n");
}

export interface TableRow {
  readonly gate: number;
  readonly nValid: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  /** Median d_std (NaN without noise). */
  readonly std: number;
  /** Posterior predicted p50 (NaN without a posterior). */
  readonly post: number;
}

/** `Show as table`: one row per data number. */
export function tableRows(data: RegionData, posterior: RegionPosterior | null): TableRow[] {
  const post = posterior !== null && posterior.nGates === data.nGates && posterior.nPost > 0 ? posterior.post.p50 : null;
  return Array.from({ length: data.nGates }, (_, k) => ({
    gate: k,
    nValid: data.nValid[k] ?? 0,
    p5: data.obs.p5[k] ?? NaN,
    p50: data.obs.p50[k] ?? NaN,
    p95: data.obs.p95[k] ?? NaN,
    std: data.std?.p50[k] ?? NaN,
    post: post?.[k] ?? NaN,
  }));
}

/** A table value: 4 significant digits, `-` for a gap. */
export const cell = (v: number): string => (Number.isFinite(v) ? String(Number(v.toPrecision(4))) : "-");
