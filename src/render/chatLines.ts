import chalk from 'chalk';
import type { ChatMessage, LocalCurrency } from '../core/types.js';
import { formatCost } from '../core/pricing.js';
import { PROVIDERS } from '../providers/index.js';
import { renderMarkdown, wrapLines } from './markdown.js';

export interface LineOptions {
  width: number;
  showReasoning: boolean;
  streamingIndex?: number;
  currency?: LocalCurrency;
}

function fmtTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

const REASONING_PREVIEW_LINES = 6;

/** Turns chat messages into the colored lines shown on screen. */
export function buildChatLines(messages: ChatMessage[], o: LineOptions): string[] {
  const lines: string[] = [];
  const w = Math.max(20, o.width);

  messages.forEach((m, i) => {
    const streaming = o.streamingIndex === i;
    if (lines.length) lines.push('');

    if (m.role === 'user') {
      lines.push(chalk.bold.cyan('You'));
      lines.push(...wrapLines(m.content, w));
      return;
    }

    // Assistant header: provider · model · tokens · cost
    const who = m.provider ? PROVIDERS[m.provider].label.replace(/ \(.*\)$/, '') : 'Assistant';
    const meta: string[] = [];
    if (m.model) meta.push(m.model);
    if (m.usage) meta.push(`${fmtTokens(m.usage.inputTokens + m.usage.outputTokens)} tokens`);
    if (m.costUsd !== undefined) meta.push(formatCost(m.costUsd, o.currency));
    else if (m.usage && m.provider === 'chatgpt') meta.push('subscription');
    lines.push(chalk.bold.magenta(who) + (meta.length ? chalk.gray(` · ${meta.join(' · ')}`) : ''));

    // Thinking
    if (m.reasoning) {
      const rLines = wrapLines(m.reasoning.trim(), w - 2).map((l) => chalk.gray.italic(`│ ${l}`));
      if (streaming && !m.content) {
        lines.push(chalk.gray('thinking…'));
        lines.push(...rLines.slice(-REASONING_PREVIEW_LINES));
      } else if (o.showReasoning) {
        lines.push(chalk.gray('▾ thinking (ctrl+r to hide)'));
        lines.push(...rLines);
      } else {
        lines.push(chalk.gray(`▸ thought · ${rLines.length} line${rLines.length === 1 ? '' : 's'} (ctrl+r to show)`));
      }
    } else if (streaming && !m.content) {
      lines.push(chalk.gray('writing…'));
    }

    if (m.content) {
      const body = [...renderMarkdown(m.content, w)]; // copy, so the cached array isn't changed
      if (streaming) body[body.length - 1] += chalk.cyan('▍');
      lines.push(...body);
    }
    if (m.error) lines.push(...wrapLines(chalk.red(`✗ ${m.error}`), w));
  });

  return lines;
}
