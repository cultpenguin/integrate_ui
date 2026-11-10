// Timing helper of the perf budgets (tests/perf): warm up, then the MEDIAN of several runs, so one descheduled run
// does not fail a budget and one lucky run does not hide a regression.

export interface Timing<T> {
  /** Median wall-clock time of the measured runs (ms). */
  readonly median: number;
  /** Every measured run (ms), in order. */
  readonly runs: readonly number[];
  /** The result of the last run (for the checks that go with the timing). */
  readonly result: T;
}

export function timeMedian<T>(work: () => T, opts: { warmup?: number; runs?: number; before?: () => void } = {}): Timing<T> {
  const warmup = opts.warmup ?? 1;
  const n = opts.runs ?? 5;
  for (let i = 0; i < warmup; i++) {
    opts.before?.();
    work();
  }
  const runs: number[] = [];
  let result: T | undefined;
  for (let i = 0; i < n; i++) {
    opts.before?.();
    const t0 = performance.now();
    result = work();
    runs.push(performance.now() - t0);
  }
  const sorted = [...runs].sort((a, b) => a - b);
  const median = sorted.length % 2 === 1 ? (sorted[(sorted.length - 1) / 2] as number) : ((sorted[sorted.length / 2 - 1] as number) + (sorted[sorted.length / 2] as number)) / 2;
  return { median, runs, result: result as T };
}

export const formatRuns = (t: Timing<unknown>): string => `median ${t.median.toFixed(1)} ms (runs ${t.runs.map((v) => v.toFixed(1)).join(", ")})`;
