// The volume bar chart of the decision view: one bar per result, the bar is the 50th percentile (median) and the
// whisker spans the 5th to 95th percentile, as in the library's raw-material example
// (gallery/85_rawmaterial: "bar = P50, whiskers = P5-P95"). It draws numbers the volume jobs already computed
// (`region_volumes`); nothing is computed here but the axis.

export interface VolumeBar {
  key: string | number;
  /** Short text under the bar (`#2`, `This result`). */
  label: string;
  /** The longer description in the tooltip and the accessible text. */
  title: string;
  p5: number;
  p50: number;
  p95: number;
  /** Drawn in the accent colour (the result just computed). */
  current?: boolean;
}

const HEIGHT = 240;
const TOP = 12;
const BOTTOM = 34;
const LEFT = 64;
const RIGHT = 12;
const SLOT = 72;
const BAR = 36;

/** `850`, `12k`, `3.2M`, `1.1G` (m³ in the axis title). */
export function shortVolume(v: number): string {
  const a = Math.abs(v);
  const sig = (x: number): string => String(Number(x.toPrecision(2)));
  if (a < 1e3) return sig(v);
  if (a < 1e6) return `${sig(v / 1e3)}k`;
  if (a < 1e9) return `${sig(v / 1e6)}M`;
  return `${sig(v / 1e9)}G`;
}

/** Ticks 0..top at a 1, 2 or 5 step, about four of them; `top` is the last tick (>= max). */
export function niceTicks(max: number): number[] {
  if (!(max > 0) || !Number.isFinite(max)) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? 10 * mag);
  const ticks: number[] = [];
  for (let t = 0; t < max + step * 1e-9; t += step) ticks.push(t);
  if ((ticks[ticks.length - 1] ?? 0) < max) ticks.push(ticks.length * step);
  return ticks;
}

const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

export default function VolumeChart({ bars, label }: { bars: readonly VolumeBar[]; label: string }) {
  if (bars.length === 0) return null;
  const max = Math.max(...bars.map((b) => finite(b.p95)), ...bars.map((b) => finite(b.p50)));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] ?? 1;
  const width = LEFT + RIGHT + SLOT * bars.length;
  const plot = HEIGHT - TOP - BOTTOM;
  const y = (v: number): number => TOP + plot - (Math.max(0, finite(v)) / top) * plot;
  return (
    <figure className="volume-chart">
      <svg viewBox={`0 0 ${width} ${HEIGHT}`} width={width} height={HEIGHT} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="volume-chart__grid" x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} />
            <text className="volume-chart__tick" x={LEFT - 6} y={y(t)} dy="0.32em" textAnchor="end">
              {shortVolume(t)}
            </text>
          </g>
        ))}
        <text className="volume-chart__tick" transform={`translate(14 ${TOP + plot / 2}) rotate(-90)`} textAnchor="middle">
          Volume (m³)
        </text>
        {bars.map((b, i) => {
          const cx = LEFT + SLOT * i + SLOT / 2;
          return (
            <g key={b.key}>
              <title>{`${b.title}: median ${shortVolume(b.p50)} m³, 5th to 95th percentile ${shortVolume(b.p5)} to ${shortVolume(b.p95)} m³`}</title>
              <rect
                className={`volume-chart__bar${b.current === true ? " volume-chart__bar--current" : ""}`}
                x={cx - BAR / 2}
                y={y(b.p50)}
                width={BAR}
                height={Math.max(0, y(0) - y(b.p50))}
              />
              <line className="volume-chart__whisker" x1={cx} x2={cx} y1={y(b.p5)} y2={y(b.p95)} />
              <line className="volume-chart__whisker" x1={cx - 8} x2={cx + 8} y1={y(b.p5)} y2={y(b.p5)} />
              <line className="volume-chart__whisker" x1={cx - 8} x2={cx + 8} y1={y(b.p95)} y2={y(b.p95)} />
              <text className="volume-chart__label" x={cx} y={HEIGHT - BOTTOM + 16} textAnchor="middle">
                {b.label}
              </text>
            </g>
          );
        })}
        <line className="volume-chart__axis" x1={LEFT} x2={width - RIGHT} y1={y(0)} y2={y(0)} />
      </svg>
      <figcaption className="hint">Bar: the median (50th percentile). Whisker: the 5th to the 95th percentile of the posterior realizations.</figcaption>
    </figure>
  );
}
