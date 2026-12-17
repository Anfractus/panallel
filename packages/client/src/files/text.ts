// File names and contents made safe to show. They come from disk, possibly
// from another machine, so nothing in them may reach a screen as a command:
// control characters are shown as symbols, never obeyed.

// Characters that are invisible or turn text around, which could make text
// look like something it is not.
const HIDDEN = /[؜​-‏‪-‮⁠-⁩﻿]/g;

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

/** A file's text as lines: without a byte order mark, line ends of either kind. */
export function splitLines(content: string): string[] {
  const text = content.startsWith('﻿') ? content.slice(1) : content;
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** A size as people read it: 1536 → "1.5 KB". */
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
