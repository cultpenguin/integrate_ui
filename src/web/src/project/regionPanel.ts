// The words and the Python of the data browser's region panel (docs/design/data-browser.md "Region data panel"):
// title, layer toggles (with the reason a layer cannot be drawn), caption, Copy as Python and the table rows.
// Pure functions; the only place that reads the fields of `RegionData` / `RegionPosterior` outside the plot.
import { pyString } from "./profileCaption";
import type { RegionData, RegionLayers, RegionPosterior } from "./regionShim";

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
export const NO_NOISE = "This data type has no noise (no d_std): there are no error bars.";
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
  const noise = m.noise_source === "none" || data.std === null ? NO_NOISE : null;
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

/** The caption under the region plot (no library figure draws it). */
export function regionCaption(dataId: number): string {
  return `No exact library figure. Raw data: integrate.plot_data(f_data_h5, i_plot=ii, Dkey='D${dataId}', plType='plot'); statistics: numpy nanpercentile over the region's rows of /D${dataId}/d_obs.`;
}

/** Copy as Python: the region's raw data with the library, and the panel's envelope with numpy. */
export function regionPython(path: string, isPost: boolean, dataId: number, indices: ArrayLike<number>): string {
  const n = new Set(Array.from(indices)).size;
  const file = isPost
    ? [
        "import h5py",
        "import numpy as np",
        "import integrate as ig",
        "",
        `f_post_h5 = ${pyString(path)}`,
        "with h5py.File(f_post_h5, \"r\") as f:",
        "    f_data_h5 = f.attrs[\"f5_data\"]  # the DATA file this posterior names",
      ]
    : ["import numpy as np", "import integrate as ig", "", `f_data_h5 = ${pyString(path)}`];
  return [
    ...file,
    `ii = ${npRuns(indices)}  # the region: ${count(n)} ${n === 1 ? "sounding" : "soundings"} (file indices)`,
    `ig.plot_data(f_data_h5, i_plot=ii, Dkey="D${dataId}", plType="plot")  # raw data of the region`,
    `d_obs = ig.load_data(f_data_h5, id_arr=[${dataId}], ii=ii)["d_obs"][0]`,
    "obs_pct = np.nanpercentile(d_obs, [5, 50, 95], axis=0)  # the panel's envelope, by data number",
    "",
  ].join("\n");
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
