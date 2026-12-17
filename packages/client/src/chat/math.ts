// Math in a reply, found before the markdown is read. Models write TeX
// between \( \) or $ $ inside a line, and between \[ \] or $$ $$ on its own;
// markdown would take \[ for an escaped bracket and _ for emphasis. Each
// formula becomes a code span with a mark at both ends, which markdown leaves
// alone and an app can draw as math. Nothing inside code is touched.

/** Starts and ends a formula set inside a line. */
export const INLINE_MATH = '';
/** Starts and ends a formula set on a line of its own. */
export const DISPLAY_MATH = '';

export interface MathSpan {
  tex: string;
  display: boolean;
}

/** The formula in a code span made by `markMath`, if it is one. */
export function mathOf(code: string): MathSpan | undefined {
  if (code.length < 2) return undefined;
  const mark = code[0];
  if ((mark !== INLINE_MATH && mark !== DISPLAY_MATH) || code[code.length - 1] !== mark) return undefined;
  return { tex: code.slice(1, -1), display: mark === DISPLAY_MATH };
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The text with each formula outside code turned into a marked code span. */
export function markMath(text: string): string {
  // The marks are the app's own: a reply's copy of them means nothing.
  const clean = text.replace(/[]/g, '�');
  const out: string[] = [];
  let prose: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (prose.length) out.push(new Prose(prose.join('\n')).marked());
    prose = [];
  };
  for (const line of clean.split('\n')) {
    if (fence) {
      out.push(line);
      const close = FENCE.exec(line);
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length && line.trim() === close[1]) fence = null;
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      flush();
      fence = open[1]!;
      out.push(line);
      continue;
    }
    prose.push(line);
  }
  flush();
  return out.join('\n');
}

/** Something TeX would read as math, not a word in brackets like [1]. */
const TEX_SIGN = /[\\^_=+\-*/<>{}|]/;

/** Text with no fenced code in it, read once from start to end. */
class Prose {
  private out = '';
  /** For each closing sign, where a search for it last ran out. */
  private noneBefore = new Map<string, number>();

  constructor(private readonly text: string) {}

  marked(): string {
    const text = this.text;
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === '`') {
        // A code span: copied as it is, up to a run of as many backticks.
        const run = runOf(text, i, '`');
        const end = this.findRun(i + run, run);
        const to = end < 0 ? i + run : end + run;
        this.out += text.slice(i, to);
        i = to;
        continue;
      }
      if (ch === '\\') {
        const next = text[i + 1];
        if (next === '[' || next === '(') {
          const display = next === '[';
          const end = this.findClose(i + 2, display ? '\\]' : '\\)');
          const tex = end < 0 ? '' : text.slice(i + 2, end);
          if (tex.trim() && (!display || TEX_SIGN.test(tex) || this.alone(i, end + 2))) {
            this.formula(tex, display, i, end + 2);
            i = end + 2;
            continue;
          }
        }
        // Any other escape, \$ among them, stays as it is.
        this.out += text.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '$' && text[i + 1] === '$') {
        const end = this.findClose(i + 2, '$$');
        if (end >= 0 && text.slice(i + 2, end).trim()) {
          this.formula(text.slice(i + 2, end), true, i, end + 2);
          i = end + 2;
        } else {
          this.out += '$$';
          i += 2;
        }
        continue;
      }
      if (ch === '$') {
        const end = this.singleDollar(i);
        if (end >= 0) {
          this.formula(text.slice(i + 1, end), false, i, end + 1);
          i = end + 1;
          continue;
        }
      }
      this.out += ch;
      i++;
    }
    return this.out;
  }

  /** Where a run of exactly `n` backticks starts, before a blank line; -1 if none. */
  private findRun(from: number, n: number): number {
    const key = '`'.repeat(n);
    if (from < (this.noneBefore.get(key) ?? -1)) return -1;
    const text = this.text;
    for (let i = from; i < text.length; i++) {
      if (text[i] === '\n' && blankAfter(text, i)) return this.none(key, i);
      if (text[i] !== '`') continue;
      const run = runOf(text, i, '`');
      if (run === n) return i;
      i += run - 1;
    }
    return this.none(key, text.length);
  }

  /** Where `close` is, before a blank line; -1 if it is not there. */
  private findClose(from: number, close: string): number {
    if (from < (this.noneBefore.get(close) ?? -1)) return -1;
    const text = this.text;
    for (let i = from; i < text.length; i++) {
      if (text.startsWith(close, i)) return i;
      if (text[i] === '\\') i++;
      else if (text[i] === '\n' && blankAfter(text, i)) return this.none(close, i);
    }
    return this.none(close, text.length);
  }

  /** Notes that `sign` is not found before `at`: a later search from before there fails too. */
  private none(sign: string, at: number): number {
    this.noneBefore.set(sign, at);
    return -1;
  }

  /**
   * Where a $ formula opened at `at` ends, by the usual rules that keep prices
   * apart: no space just inside either $, nothing but a line between them, and
   * no digit right after the closing one. -1 if this $ opens none.
   */
  private singleDollar(at: number): number {
    const text = this.text;
    const first = text[at + 1];
    if (first === undefined || /\s/.test(first)) return -1;
    for (let i = at + 1; i < text.length; i++) {
      const c = text[i]!;
      if (c === '\n') return -1;
      if (c === '\\') {
        i++;
        continue;
      }
      if (c !== '$') continue;
      if (/\s/.test(text[i - 1]!)) return -1;
      if (/\d/.test(text[i + 1] ?? '')) return -1;
      return i;
    }
    return -1;
  }

  /** Whether text[start, end) has nothing else on its lines. */
  private alone(start: number, end: number): boolean {
    return !this.before(start).trim() && !this.after(end).trim();
  }

  private before(at: number): string {
    return this.text.slice(this.text.lastIndexOf('\n', at - 1) + 1, at);
  }

  private after(at: number): string {
    const end = this.text.indexOf('\n', at);
    return this.text.slice(at, end < 0 ? this.text.length : end);
  }

  /** Writes the formula found at text[start, end) as a code span on one line. */
  private formula(tex: string, display: boolean, start: number, end: number): void {
    let body = tex
      .split('\n')
      // A % starts a comment to the end of its line; on one line it would hide the rest.
      .map((l) => l.replace(/(^|[^\\])%.*$/, '$1'))
      .join(' ')
      .trim();
    // In a table a | ends the cell, even inside code. In a formula these mean the same.
    if (this.before(start).includes('|') || this.after(end).includes('|')) {
      body = body.replace(/\\\|/g, '\\Vert{}').replace(/\|/g, '\\vert{}');
    }
    const mark = display ? DISPLAY_MATH : INLINE_MATH;
    let longest = 0;
    for (const m of body.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
    const ticks = '`'.repeat(longest + 1);
    this.out += `${ticks}${mark}${body}${mark}${ticks}`;
  }
}

function runOf(text: string, at: number, ch: string): number {
  let n = 0;
  while (text[at + n] === ch) n++;
  return n;
}

/** Whether the line break at `at` ends a paragraph. */
function blankAfter(text: string, at: number): boolean {
  for (let i = at + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') return true;
    if (c !== ' ' && c !== '\t' && c !== '\r') return false;
  }
  return true;
}
