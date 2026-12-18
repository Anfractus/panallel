// The overview's charts, drawn by hand: a calendar of days, a line over days
// and bars by model. Text stays the page's own size at any window width.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, ChevronDownIcon } from './icons.js';
import { MONTHS, addDays, axis, axisLabel, compact, monthIndex, shortDate, shown, usd, weekday, weekdayName, type Metric, type ModelTotals, type Totals } from './usage.js';

/** An element's width, kept up to date. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(Math.floor(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

// ---------- Activity: one square a day ----------

const LABEL_WIDTH = 30;
const CELL = 20;

/** How many weeks fit `width` at about 20 px a square. */
export function weeksFor(width: number): number {
  if (!width) return 26;
  return Math.max(10, Math.min(53, Math.floor((width - LABEL_WIDTH) / CELL)));
}

/** The first and last day shown for `weeks` weeks ending in the week of `end`. */
export function heatRange(end: string, weeks: number): { start: string; end: string } {
  const lastMonday = addDays(end, -weekday(end));
  return { start: addDays(lastMonday, -(weeks - 1) * 7), end: addDays(lastMonday, 6) };
}

function level(v: number, max: number): number {
  if (v <= 0 || max <= 0) return 0;
  const r = v / max;
  return r <= 0.25 ? 1 : r <= 0.5 ? 2 : r <= 0.75 ? 3 : 4;
}

export function Heatmap({ days, start, weeks, today }: { days: Map<string, Totals>; start: string; weeks: number; today: string }) {
  let max = 0;
  for (let i = 0; i < weeks * 7; i++) max = Math.max(max, days.get(addDays(start, i))?.tokens ?? 0);

  const cells: ReactNode[] = [];
  const months: ReactNode[] = [];
  let lastMonth = -1;
  let lastLabel = -10;
  for (let w = 0; w < weeks; w++) {
    const monday = addDays(start, w * 7);
    const m = monthIndex(monday);
    if (m !== lastMonth) {
      // The first column may be a few days into its month: leave room for the next label.
      if (w - lastLabel >= 3) {
        months.push(
          <span key={`m${w}`} className="heat-month" style={{ gridColumn: `${w + 2} / span 3` }}>
            {MONTHS[m]}
          </span>,
        );
        lastLabel = w;
      }
      lastMonth = m;
    }
    for (let d = 0; d < 7; d++) {
      const day = addDays(monday, d);
      const style = { gridColumn: w + 2, gridRow: d + 2 };
      if (day > today) {
        cells.push(<span key={day} className="heat-cell later" style={style} />);
        continue;
      }
      const t = days.get(day);
      const title = t && t.replies ? `${shortDate(day)}: ${compact(t.tokens)} tokens, ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}, ${usd(t.cost)}` : `${shortDate(day)}: no replies`;
      cells.push(<span key={day} className={`heat-cell l${level(t?.tokens ?? 0, max)}`} style={style} title={title} />);
    }
  }
  return (
    <div className="heat" style={{ gridTemplateColumns: `${LABEL_WIDTH}px repeat(${weeks}, minmax(0, 1fr))` }} role="img" aria-label="Tokens by day">
      {months}
      {['Mon', 'Wed', 'Fri'].map((name, i) => (
        <span key={name} className="heat-day" style={{ gridRow: i * 2 + 2 }}>
          {name}
        </span>
      ))}
      {cells}
    </div>
  );
}

export function HeatLegend() {
  return (
    <span className="heat-legend">
      Less
      {[0, 1, 2, 3, 4].map((l) => (
        <span key={l} className={`heat-cell l${l}`} />
      ))}
      More
    </span>
  );
}

// ---------- Daily usage: a line over days ----------

export interface Point {
  day: string;
  value: number;
}

/** A smooth line through the points that never swings past them (monotone cubic). */
function smooth(xs: number[], ys: number[]): string {
  const n = xs.length;
  if (n === 0) return '';
  if (n === 1) return `M${xs[0]},${ys[0]}`;
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) slope.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const t = new Array<number>(n);
  t[0] = slope[0];
  t[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / slope[i];
    const b = t[i + 1] / slope[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * slope[i];
      t[i + 1] = k * b * slope[i];
    }
  }
  let d = `M${xs[0]},${ys[0]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    d += `C${xs[i] + h},${ys[i] + t[i] * h} ${xs[i + 1] - h},${ys[i + 1] - t[i + 1] * h} ${xs[i + 1]},${ys[i + 1]}`;
  }
  return d;
}

const PAD = { left: 44, right: 10, top: 14, bottom: 26 };
const HEIGHT = 210;

export function LineChart({ points, metric, guide }: { points: Point[]; metric: Metric; guide?: { value: number; label: string } }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const fill = `fill${useId().replace(/[^A-Za-z0-9]/g, '')}`;
  const n = points.length;
  const max = Math.max(0, ...points.map((p) => p.value), guide?.value ?? 0);
  const { top, step } = axis(max);
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (n === 1 ? plotW / 2 : (i * plotW) / (n - 1));
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const xs = points.map((_, i) => x(i));
  const ys = points.map((p) => y(p.value));
  const line = smooth(xs, ys);
  const base = PAD.top + plotH;
  const area = n > 1 ? `${line}L${xs[n - 1]},${base}L${xs[0]},${base}Z` : '';
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
  // Day names for a week; for longer, dates far enough apart to read, the last day always among them.
  const every = n <= 7 ? 1 : Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 72))));
  const labels = points.map((p, i) => ((n - 1 - i) % every === 0 ? (n <= 7 ? weekdayName(p.day) : shortDate(p.day)) : null));

  const move = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!n) return;
    const r = e.currentTarget.getBoundingClientRect();
    const at = e.clientX - r.left;
    const i = n === 1 ? 0 : Math.round(((at - PAD.left) / plotW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const h = hover !== null && hover < n ? hover : null;

  return (
    <div className="chart" ref={ref}>
      {width > 0 ? (
        <svg width={width} height={HEIGHT} onMouseMove={move} onMouseLeave={() => setHover(null)} role="img" aria-label={`${metric === 'tokens' ? 'Tokens' : 'Cost'} by day`}>
          <defs>
            <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity="0.22" />
              <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.map((v) => (
            <g key={v}>
              <line className="chart-grid" x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
              <text className="chart-axis" x={PAD.left - 8} y={y(v)} dy="0.35em" textAnchor="end">
                {axisLabel(metric, v)}
              </text>
            </g>
          ))}
          {labels.map((l, i) =>
            l ? (
              <text key={points[i].day} className="chart-axis" x={x(i)} y={HEIGHT - 6} textAnchor={n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle'}>
                {l}
              </text>
            ) : null,
          )}
          {guide && guide.value > 0 ? (
            <g>
              <line className="chart-guide" x1={PAD.left} x2={width - PAD.right} y1={y(guide.value)} y2={y(guide.value)} />
              <text className="chart-guide-label" x={width - PAD.right} y={y(guide.value) - 6} textAnchor="end">
                {guide.label}
              </text>
            </g>
          ) : null}
          {area ? <path d={area} fill={`url(#${fill})`} /> : null}
          {line ? <path className="chart-line" d={line} /> : null}
          {h !== null ? (
            <g>
              <line className="chart-hover" x1={xs[h]} x2={xs[h]} y1={PAD.top} y2={base} />
              <circle className="chart-dot" cx={xs[h]} cy={ys[h]} r={4} />
            </g>
          ) : null}
        </svg>
      ) : null}
      {h !== null ? (
        <div className={`chart-tip${xs[h] > width / 2 ? ' left' : ''}`} style={{ left: xs[h], top: ys[h] }}>
          <span className="chart-tip-day">{shortDate(points[h].day)}</span>
          {shown(metric, points[h].value)}
          {metric === 'tokens' ? ' tokens' : ''}
        </div>
      ) : null}
    </div>
  );
}

// ---------- Usage by model: bars ----------

const MAX_BARS = 6;

/** Draws one bar for each model, with its provider's letter (`markOf`) on it. */
export function BarChart({ items, metric, markOf }: { items: ModelTotals[]; metric: Metric; markOf: (provider: string) => string }) {
  const initial = (m: ModelTotals | { provider?: undefined }) => (m.provider ? markOf(m.provider) : '+');
  let bars: (ModelTotals | (Totals & { model: string; provider?: undefined }))[] = items.slice(0, MAX_BARS);
  if (items.length > MAX_BARS) {
    const rest = items.slice(MAX_BARS - 1);
    bars = [
      ...items.slice(0, MAX_BARS - 1),
      {
        model: `${rest.length} more`,
        tokens: rest.reduce((s, r) => s + r.tokens, 0),
        cost: rest.reduce((s, r) => s + r.cost, 0),
        replies: rest.reduce((s, r) => s + r.replies, 0),
      },
    ];
  }
  const max = Math.max(0, ...bars.map((b) => b[metric]));
  const { top, step } = axis(max);
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
  return (
    <div className="bars" role="img" aria-label={`${metric === 'tokens' ? 'Tokens' : 'Cost'} by model`}>
      <div className="bars-plot">
        {ticks.map((v) => (
          <div key={v} className="bars-line" style={{ bottom: `${(v / top) * 100}%` }}>
            <span className="bars-tick">{axisLabel(metric, v)}</span>
          </div>
        ))}
        <div className="bars-cols">
          {bars.map((b) => (
            <div key={`${b.provider}/${b.model}`} className="bars-col" title={`${b.model}: ${compact(b.tokens)} tokens, ${b.replies} ${b.replies === 1 ? 'reply' : 'replies'}, ${usd(b.cost)}`}>
              <div className="bars-stack" style={{ height: `${top ? (b[metric] / top) * 100 : 0}%` }}>
                <span className="bars-badge">{initial(b)}</span>
                <div className="bars-bar" />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="bars-names">
        {bars.map((b) => (
          <span key={`${b.provider}/${b.model}`} className="bars-name">
            {b.model}
          </span>
        ))}
      </div>
    </div>
  );
}

// ---------- Controls ----------

export function MetricSwitch({ value, onChange }: { value: Metric; onChange: (m: Metric) => void }) {
  return (
    <div className="segmented small" role="group" aria-label="Show">
      {(['tokens', 'cost'] as const).map((m) => (
        <button key={m} type="button" className={value === m ? 'on' : ''} aria-pressed={value === m} onClick={() => onChange(m)}>
          {m === 'tokens' ? 'Tokens' : 'Cost'}
        </button>
      ))}
    </div>
  );
}

export const RANGES = [7, 30, 90] as const;

/** How many days back a chart shows. */
export function RangePicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    // Esc closes the menu, and only the menu.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  return (
    <div className="range" ref={box}>
      <button type="button" className="secondary small" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {value} days
        <ChevronDownIcon size={14} />
      </button>
      {open ? (
        <div className="menu range-menu" role="menu">
          {RANGES.map((d) => (
            <button
              key={d}
              type="button"
              role="menuitemradio"
              aria-checked={d === value}
              className={`menu-item${d === value ? ' current' : ''}`}
              onClick={() => {
                onChange(d);
                setOpen(false);
              }}
            >
              <span className="menu-label">Last {d} days</span>
              {d === value ? <CheckIcon size={14} className="menu-check" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
