// A file's changes drawn as lines of the screen: in one column, or side by
// side. The text comes from the file, so it is always made safe first.
import chalk from 'chalk';
import stringWidth from 'string-width';
import type { DiffLine, Gap, SplitRow, UnifiedRow } from '@diptych/client/files/git.js';
import { cut, safeLine, safeText } from './text.js';

/** `text` cut to `width` with a gray mark, or padded out to it. */
function fit(text: string, width: number, pad: boolean): string {
  if (width <= 0) return '';
  const w = stringWidth(text);
  if (w > width) return cut(text, width - 1, '') + chalk.gray('›');
  return pad ? text + ' '.repeat(width - w) : text;
}

const paint = (kind: DiffLine['kind'], text: string) => (kind === 'add' ? chalk.green(text) : kind === 'del' ? chalk.red(text) : text);
const markOf = (kind: DiffLine['kind']) => (kind === 'add' ? '+' : kind === 'del' ? '-' : ' ');

function gapLine(g: Gap, width: number): string {
  const header = g.header ? `  ${safeText(g.header)}` : '';
  return chalk.cyan(cut(`⋯ line ${g.line}${header}`, width));
}

/**
 * Rows `from` to `from + count` in one column: the line's number in the last
 * commit, its number now, then the line, marked `-` when removed and `+` when added.
 */
export function unifiedLines(rows: UnifiedRow[], from: number, count: number, width: number, digits: number): string[] {
  const textWidth = Math.max(1, width - digits * 2 - 3);
  return rows.slice(from, from + count).map((r) => {
    if (r.kind === 'gap') return gapLine(r, width);
    const l = r.line;
    const nums = chalk.gray(`${String(l.old ?? '').padStart(digits)} ${String(l.new ?? '').padStart(digits)} `);
    return nums + paint(l.kind, markOf(l.kind) + fit(safeLine(l.text), textWidth, false));
  });
}

function half(l: DiffLine | undefined, no: number | undefined, width: number, digits: number): string {
  if (!l) return ' '.repeat(width);
  const textWidth = Math.max(1, width - digits - 2);
  const kind = l.kind;
  return chalk.gray(`${String(no ?? '').padStart(digits)} `) + paint(kind, markOf(kind) + fit(safeLine(l.text), textWidth, true));
}

/** Rows `from` to `from + count` side by side: the last commit on the left, the file now on the right. */
export function sideBySideLines(rows: SplitRow[], from: number, count: number, width: number, digits: number): string[] {
  const left = Math.floor((width - 1) / 2);
  const right = width - 1 - left;
  return rows.slice(from, from + count).map((r) => {
    if (r.kind === 'gap') return gapLine(r, width);
    return `${half(r.left, r.left?.old, left, digits)}${chalk.gray('│')}${half(r.right, r.right?.new, right, digits)}`;
  });
}
