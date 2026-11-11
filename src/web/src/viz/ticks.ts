// Axis and colourbar ticks: plain numbers and their labels. No drawing here.

const COUNT = new Intl.NumberFormat("en-US");
/** A count with thousands separators (`1,234`): every count in a view's text. */
export const formatCount = (n: number): string => COUNT.format(n);

/** About `count` "nice" (1, 2, 5 x 10^k) values in [lo, hi], ascending. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || count < 1) return [];
  if (hi < lo) [lo, hi] = [hi, lo];
  if (hi === lo) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
  const first = Math.ceil(lo / step - 1e-9);
  const out: number[] = [];
  for (let k = first; k * step <= hi + step * 1e-9 && out.length < 100; k++) out.push(Number((k * step).toPrecision(12)));
  return out;
}

/** Ticks for a log scale: 1, 2, 5 x 10^k inside [lo, hi] (decades only when too many); lo > 0. */
export function logTicks(lo: number, hi: number): number[] {
  if (!(lo > 0) || !(hi > lo) || !Number.isFinite(hi)) return [];
  const within = (mults: number[]): number[] => {
    const out: number[] = [];
    for (let k = Math.floor(Math.log10(lo)); k <= Math.ceil(Math.log10(hi)) && out.length < 200; k++) {
      for (const m of mults) {
        const v = Number((m * 10 ** k).toPrecision(12));
        if (v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9)) out.push(v);
      }
    }
    return out;
  };
  let out = within([1, 2, 5]);
  if (out.length > 8) out = within([1]);
  if (out.length >= 2) return out;
  return [lo, Math.exp((Math.log(lo) + Math.log(hi)) / 2), hi];
}

/** Compact label: up to 3 significant digits, exponent form for very large or small magnitudes. */
export function formatTick(v: number): string {
  if (!Number.isFinite(v)) return "NaN";
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) return v.toExponential(1).replace(/\.0e/, "e").replace("e+", "e");
  return String(Number(v.toPrecision(3)));
}

/** Position of `v` on [lo, hi] as 0..1 (log-aware, clamped), the same `t` as in `lut.ts` before indexing. */
export function scalePosition(v: number, lo: number, hi: number, log: boolean): number {
  if (!(hi > lo)) return 0;
  const t = log ? (v > 0 ? (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : 0) : (v - lo) / (hi - lo);
  return t > 0 ? Math.min(1, t) : 0;
}
