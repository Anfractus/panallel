import type { LocalCurrency, Usage } from './types.js';

/**
 * DeepSeek prices (USD per 1M tokens).
 * Source: api-docs.deepseek.com/quick_start/pricing, checked December 2026.
 * When prices change, this table is the only place to update.
 */
interface Price {
  hit: number;
  miss: number;
  out: number;
}

const DEEPSEEK_PEAK: Record<string, Price> = {
  'deepseek-flash': { hit: 0.006, miss: 0.3, out: 1.2 },
  'deepseek-v4-pro': { hit: 0.044, miss: 1.32, out: 3.96 },
};

/** Older names that now route to the same model. */
const ALIASES: Record<string, string> = {
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
};

/**
 * Peak hours: Monday to Friday, 01:00-04:00 and 06:00-10:00 UTC.
 * All other hours (weekends included) are half price. Chinese public holidays
 * are not taken into account; on those days the shown cost is higher than the real one.
 */
export function isDeepSeekPeak(d = new Date()): boolean {
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

export function deepseekCost(model: string, usage: Usage, at = new Date()): number | undefined {
  const p = DEEPSEEK_PEAK[ALIASES[model] ?? model];
  if (!p) return undefined;
  const factor = isDeepSeekPeak(at) ? 1 : 0.5;
  const hit = usage.cachedInputTokens ?? 0;
  const miss = Math.max(0, usage.inputTokens - hit);
  return ((hit * p.hit + miss * p.miss + usage.outputTokens * p.out) / 1e6) * factor;
}

export function formatCost(usd: number | undefined, local?: LocalCurrency): string {
  if (usd === undefined) return '';
  const dollars = usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`;
  if (!local) return dollars;
  try {
    const amount = usd * local.rate;
    const fmt = new Intl.NumberFormat('en', {
      style: 'currency',
      currency: local.code,
      currencyDisplay: 'narrowSymbol',
      maximumFractionDigits: amount < 0.01 ? 4 : 2,
    });
    return `${dollars} (${fmt.format(amount)})`;
  } catch {
    return dollars;
  }
}
