// File names and contents made safe to show. They come from disk, possibly
// from another machine, so nothing in them may reach the terminal as a
// command: control characters are shown as symbols, never obeyed.
import chalk from 'chalk';
import stringWidth from 'string-width';

// Characters that are invisible or turn text around, which could make text
// look like something it is not.
const HIDDEN = /[؜​-‏‪-‮⁠-⁩﻿]/g;
const TAB_WIDTH = 4;

function controlSymbol(c: string): string {
  const n = c.charCodeAt(0);
  if (n < 0x20) return String.fromCharCode(0x2400 + n); // ␀ … ␟
  if (n === 0x7f) return '␡'; // ␡
  return '�';
}

/** A name or other short text, safe to show on one line. */
export function safeText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, controlSymbol).replace(HIDDEN, '�');
}

/** One line of a file, tabs spread out, safe to show. */
export function safeLine(line: string): string {
  let out = '';
  let col = 0;
  const parts = line.split('\t');
  parts.forEach((part, i) => {
    const shown = part.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g, controlSymbol).replace(HIDDEN, '�');
    out += shown;
    col += stringWidth(shown);
    if (i < parts.length - 1) {
      const pad = TAB_WIDTH - (col % TAB_WIDTH);
      out += ' '.repeat(pad);
      col += pad;
    }
  });
  return out;
}

/** A file's text as lines: without a byte order mark, line ends of either kind. */
export function splitLines(content: string): string[] {
  const text = content.startsWith('﻿') ? content.slice(1) : content;
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Text cut to `width` columns, with `mark` at the end when something was cut. */
export function cut(text: string, width: number, mark = '…'): string {
  if (stringWidth(text) <= width) return text;
  const room = Math.max(0, width - stringWidth(mark));
  let out = '';
  let w = 0;
  for (const ch of text) {
    const cw = stringWidth(ch);
    if (w + cw > room) break;
    out += ch;
    w += cw;
  }
  return out + mark;
}

/** Text cut from the start, so its end stays in view. */
export function cutStart(text: string, width: number): string {
  if (stringWidth(text) <= width) return text;
  const chars = [...text];
  let out = '';
  let w = 1;
  for (let i = chars.length - 1; i >= 0; i--) {
    const cw = stringWidth(chars[i]!);
    if (w + cw > width) break;
    out = chars[i] + out;
    w += cw;
  }
  return `…${out}`;
}

/** Lines `from` to `from + count` of a file, numbered and cut to `width`. */
export function numberedLines(lines: string[], from: number, count: number, width: number): string[] {
  const digits = String(Math.max(1, lines.length)).length;
  const textWidth = Math.max(1, width - digits - 2);
  return lines.slice(from, from + count).map((line, i) => {
    const n = String(from + i + 1).padStart(digits);
    const shown = safeLine(line);
    const text = stringWidth(shown) > textWidth ? cut(shown, textWidth - 1, '') + chalk.gray('›') : shown;
    return `${chalk.gray(n)}  ${text}`;
  });
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1024;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}
