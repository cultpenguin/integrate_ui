// Keyboard navigation between built columns (design §4: `[` / `]` step through the built soundings in sounding order).

/** The built sounding before (-1) / after (+1) `current` in sounding order, wrapping at the ends; for null, the first / last. */
export function stepBuiltSounding(sounding: ArrayLike<number>, current: number | null, dir: 1 | -1): number | null {
  const sorted = Array.from(sounding).sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return null;
  if (current === null) return sorted[dir === 1 ? 0 : n - 1] ?? null;
  let i = sorted.findIndex((s) => s >= current);
  if (i < 0) i = n;
  const exact = sorted[i] === current;
  const j = dir === 1 ? (exact ? i + 1 : i) : i - 1;
  return sorted[(j + n) % n] ?? null;
}
