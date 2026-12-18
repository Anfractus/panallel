import type { Usage } from './types.js';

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

/**
 * Claude prices (USD per 1M tokens).
 * Source: platform.claude.com/docs/en/about-claude/pricing, checked December 2026.
 * `write` is the 5-minute cache write, the only kind this app asks for.
 */
interface ClaudePrice {
  input: number;
  write: number;
  read: number;
  output: number;
}

/** Claude Opus 5 and the Opus 4 models. */
const OPUS: ClaudePrice = { input: 5, write: 6.25, read: 0.5, output: 25 };
const FABLE_5_2: ClaudePrice = { input: 8, write: 10, read: 0.2, output: 40 };
const FABLE_5_1: ClaudePrice = { input: 10, write: 12.5, read: 0.25, output: 50 };
const FABLE_5: ClaudePrice = { input: 10, write: 12.5, read: 1, output: 50 };

const CLAUDE: Record<string, ClaudePrice> = {
  'claude-fable-5-2': FABLE_5_2,
  'claude-mythos-5-2': FABLE_5_2,
  'claude-fable-5-1': FABLE_5_1,
  'claude-mythos-5-1': FABLE_5_1,
  'claude-fable-5': FABLE_5,
  'claude-mythos-5': FABLE_5,
  'claude-opus-5-5': { input: 4, write: 5, read: 0.2, output: 20 },
  'claude-opus-5': OPUS,
  'claude-opus-4-8': OPUS,
  'claude-opus-4-7': OPUS,
  'claude-opus-4-6': OPUS,
  'claude-opus-4-5': OPUS,
  'claude-sonnet-5-5': { input: 2, write: 2.5, read: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, write: 2.5, read: 0.2, output: 10 },
  'claude-sonnet-4-6': { input: 3, write: 3.75, read: 0.3, output: 15 },
  'claude-haiku-5-5': { input: 0.1, write: 0.125, read: 0.01, output: 0.5 },
  'claude-haiku-4-5': { input: 1, write: 1.25, read: 0.1, output: 5 },
};

/** Claude Haiku 5.5 when a request's prompt (input, cache writes and reads together) is over 100K tokens: every rate. */
const HAIKU_5_5_LONG: ClaudePrice = { input: 0.5, write: 0.625, read: 0.05, output: 2.5 };

/** One request's tokens, as Claude counts them: `input` excludes the cache writes and reads. */
export interface ClaudeTokens {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export function claudeCost(model: string, t: ClaudeTokens): number | undefined {
  // A dated id (claude-haiku-4-5-20251001) costs what its alias does.
  const id = model.replace(/-\d{8}$/, '');
  let p = CLAUDE[id];
  if (!p) return undefined;
  if (id === 'claude-haiku-5-5' && t.input + t.cacheWrite + t.cacheRead > 100_000) p = HAIKU_5_5_LONG;
  return (t.input * p.input + t.cacheWrite * p.write + t.cacheRead * p.read + t.output * p.output) / 1e6;
}
