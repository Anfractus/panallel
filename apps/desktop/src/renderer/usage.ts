// Usage counted from saved chats, shaped for the overview's cards and charts.
// Days are YYYY-MM-DD in the service's time zone; the arithmetic here works
// on them at noon UTC, so no change of clocks ever moves a day.
import type { LocalCurrency, ProviderId, UsageSummary } from '@diptych/protocol/types.js';

export type Metric = 'tokens' | 'cost';

export interface Totals {
  tokens: number;
  cost: number;
  replies: number;
}

export interface ModelTotals extends Totals {
  model: string;
  provider: ProviderId;
}

const zero = (): Totals => ({ tokens: 0, cost: 0, replies: 0 });

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function parseDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setUTCDate(d.getUTCDate() + n);
  return dayOf(d);
}

/** 0 for Monday, 6 for Sunday. */
export function weekday(day: string): number {
  return (parseDay(day).getUTCDay() + 6) % 7;
}

export const weekdayName = (day: string): string => WEEKDAYS[weekday(day)];
export const monthIndex = (day: string): number => Number(day.slice(5, 7)) - 1;
export const shortDate = (day: string): string => `${MONTHS[monthIndex(day)]} ${Number(day.slice(8, 10))}`;
export const monthName = (month: string): string => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** The first day of the month after `day`'s. */
export function nextMonth(day: string): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

export function daysInMonth(day: string): number {
  return Number(addDays(nextMonth(day), -1).slice(8, 10));
}

/** The month before `day`'s, as YYYY-MM. */
export function previousMonth(day: string): string {
  return addDays(`${day.slice(0, 7)}-01`, -1).slice(0, 7);
}

const rowTokens = (r: { inputTokens: number; outputTokens: number }) => r.inputTokens + r.outputTokens;

export function byDay(s: UsageSummary): Map<string, Totals> {
  const out = new Map<string, Totals>();
  for (const r of s.rows) {
    const t = out.get(r.day) ?? zero();
    t.tokens += rowTokens(r);
    t.cost += r.costUsd;
    t.replies += r.replies;
    out.set(r.day, t);
  }
  return out;
}

/** Totals by month, YYYY-MM, newest first. */
export function byMonth(s: UsageSummary): [string, Totals][] {
  const out = new Map<string, Totals>();
  for (const r of s.rows) {
    const key = r.day.slice(0, 7);
    const t = out.get(key) ?? zero();
    t.tokens += rowTokens(r);
    t.cost += r.costUsd;
    t.replies += r.replies;
    out.set(key, t);
  }
  return [...out.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

/** Totals from `from` to `to`, both included. */
export function between(s: UsageSummary, from: string, to: string): Totals {
  const t = zero();
  for (const r of s.rows) {
    if (r.day < from || r.day > to) continue;
    t.tokens += rowTokens(r);
    t.cost += r.costUsd;
    t.replies += r.replies;
  }
  return t;
}

/** Each model's totals from `from` to `to`, the largest first by `metric`. */
export function byModel(s: UsageSummary, from: string, to: string, metric: Metric): ModelTotals[] {
  const out = new Map<string, ModelTotals>();
  for (const r of s.rows) {
    if (r.day < from || r.day > to) continue;
    const key = `${r.provider}\n${r.model}`;
    const t = out.get(key) ?? { ...zero(), model: r.model || 'Unknown model', provider: r.provider };
    t.tokens += rowTokens(r);
    t.cost += r.costUsd;
    t.replies += r.replies;
    out.set(key, t);
  }
  return [...out.values()].sort((a, b) => b[metric] - a[metric] || a.model.localeCompare(b.model));
}

/** 1234 → 1.2k, 4000000 → 4M. */
export function compact(n: number): string {
  const units: [number, string][] = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ];
  for (const [size, unit] of units) {
    if (n >= size * 0.9995) {
      const x = n / size;
      return `${x >= 100 ? Math.round(x) : x.toFixed(1).replace(/\.0$/, '')}${unit}`;
    }
  }
  return String(Math.round(n));
}

/** A cost in US dollars: cents when it is that much, else enough digits to see it. */
export function usd(n: number): string {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return new Intl.NumberFormat('en', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}

/** The same cost in the local currency, when one is set. */
export function localCost(n: number, currency: LocalCurrency | undefined): string | undefined {
  if (!currency) return undefined;
  try {
    const amount = n * currency.rate;
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency: currency.code,
      currencyDisplay: 'narrowSymbol',
      maximumFractionDigits: amount > 0 && amount < 0.01 ? 4 : 2,
    }).format(amount);
  } catch {
    return undefined;
  }
}

/** A value of `metric`, short. */
export function shown(metric: Metric, n: number): string {
  return metric === 'tokens' ? compact(n) : usd(n);
}

/** Round axis steps: the top of the axis and the step between its lines. */
export function axis(max: number, steps = 4): { top: number; step: number } {
  if (!(max > 0)) return { top: steps, step: 1 };
  const raw = max / steps;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? 10 * mag;
  return { top: step * Math.ceil(max / step), step };
}

/** An axis label: short, no needless digits. */
export function axisLabel(metric: Metric, n: number): string {
  if (metric === 'tokens') return compact(n);
  if (n === 0) return '$0';
  if (n >= 1) return `$${compact(n)}`;
  return `$${Number(n.toPrecision(2))}`;
}
