import type { LocalCurrency } from './types.js';

/** Formats a cost in USD, followed by the local currency when one is set. */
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
