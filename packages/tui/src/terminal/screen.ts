// Keeps a terminal's screen from its output and draws it as lines of text with
// color codes, for showing inside the app.
import xterm from '@xterm/headless';
import unicode11 from '@xterm/addon-unicode11';
import type { IBufferCell as Cell } from '@xterm/headless';
import stringWidth from 'string-width';

const ESC = '\x1b[';

function colorCodes(mode: 'fg' | 'bg', cell: Cell): string {
  const isDefault = mode === 'fg' ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return '';
  const color = mode === 'fg' ? cell.getFgColor() : cell.getBgColor();
  const rgb = mode === 'fg' ? cell.isFgRGB() : cell.isBgRGB();
  const base = mode === 'fg' ? 30 : 40;
  if (rgb) return `${ESC}${base + 8};2;${(color >> 16) & 255};${(color >> 8) & 255};${color & 255}m`;
  if (color < 8) return `${ESC}${base + color}m`;
  if (color < 16) return `${ESC}${base + 60 + color - 8}m`;
  return `${ESC}${base + 8};5;${color}m`;
}

/**
 * The style of a cell as color codes, one code per sequence: the app's layout code
 * reads styles code by code, so `ESC[1;31m` would be misread.
 */
function styleOf(cell: Cell, cursor: boolean): string {
  let s = '';
  if (cell.isBold()) s += `${ESC}1m`;
  if (cell.isDim()) s += `${ESC}2m`;
  if (cell.isItalic()) s += `${ESC}3m`;
  if (cell.isUnderline()) s += `${ESC}4m`;
  if (Boolean(cell.isInverse()) !== cursor) s += `${ESC}7m`;
  if (cell.isInvisible()) s += `${ESC}8m`;
  if (cell.isStrikethrough()) s += `${ESC}9m`;
  return s + colorCodes('fg', cell) + colorCodes('bg', cell);
}

export class TermScreen {
  readonly term: xterm.Terminal;
  private cursorHidden = false;
  private cell: Cell | undefined;

  constructor(cols: number, rows: number) {
    this.term = new xterm.Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true });
    this.term.loadAddon(new unicode11.Unicode11Addon());
    this.term.unicode.activeVersion = '11';
    // Track whether the program hid the cursor (DECTCEM); xterm handles the rest.
    const parser = this.term.parser;
    const watch = (hidden: boolean) => (params: (number | number[])[]) => {
      if (params.includes(25)) this.cursorHidden = hidden;
      return false;
    };
    parser.registerCsiHandler({ prefix: '?', final: 'h' }, watch(false));
    parser.registerCsiHandler({ prefix: '?', final: 'l' }, watch(true));
    parser.registerEscHandler({ final: 'c' }, () => {
      this.cursorHidden = false;
      return false;
    });
  }

  get cols(): number {
    return this.term.cols;
  }

  get rows(): number {
    return this.term.rows;
  }

  /** Cursor keys should be sent as `ESC O x` (the program asked for application mode). */
  get appCursorKeys(): boolean {
    return this.term.modes.applicationCursorKeysMode;
  }

  get bracketedPaste(): boolean {
    return this.term.modes.bracketedPasteMode;
  }

  write(data: Uint8Array | string, done?: () => void): void {
    this.term.write(data, done);
  }

  resize(cols: number, rows: number): void {
    if (cols !== this.term.cols || rows !== this.term.rows) this.term.resize(Math.max(2, cols), Math.max(1, rows));
  }

  dispose(): void {
    this.term.dispose();
  }

  /** The visible screen as `rows` lines, each exactly `cols` columns wide. */
  render(showCursor: boolean): string[] {
    const buf = this.term.buffer.active;
    const cell = (this.cell ??= buf.getNullCell());
    const cursorOn = showCursor && !this.cursorHidden;
    const lines: string[] = [];
    for (let y = 0; y < this.term.rows; y++) {
      const line = buf.getLine(buf.viewportY + y);
      const cursorX = cursorOn && y === buf.cursorY ? buf.cursorX : -1;
      let out = '';
      let style = '';
      let used = 0;
      for (let x = 0; x < this.term.cols; x++) {
        const c = line?.getCell(x, cell);
        let chars = ' ';
        let width = 1;
        let next = x === cursorX ? `${ESC}7m` : '';
        if (c) {
          width = c.getWidth();
          if (width === 0) continue; // the right half of a wide character
          chars = c.getChars() || ' ';
          next = styleOf(c, x === cursorX);
        }
        if (used + width > this.term.cols) break;
        // Keep the line's width what the layout expects, even where widths disagree.
        const w = stringWidth(chars);
        if (w !== width) chars = w < width ? chars + ' '.repeat(width - w) : '�' + ' '.repeat(width - 1);
        if (next !== style) {
          out += (style ? `${ESC}0m` : '') + next;
          style = next;
        }
        out += chars;
        used += width;
      }
      if (style) out += `${ESC}0m`;
      if (used < this.term.cols) out += ' '.repeat(this.term.cols - used);
      lines.push(out);
    }
    return lines;
  }
}

/**
 * Turns key presses read from the app's own terminal into what the program expects:
 * cursor keys in application mode, and pasted text marked only if the program asked.
 */
export function translateInput(chunk: string, opts: { appCursorKeys: boolean; bracketedPaste: boolean }): string {
  let s = chunk;
  if (opts.appCursorKeys) s = s.replace(/\x1b\[([ABCDHF])/g, '\x1bO$1');
  if (!opts.bracketedPaste) s = s.replace(/\x1b\[20[01]~/g, '');
  return s;
}

/** The key that leaves a terminal and goes back to the app: ctrl+]. */
export const LEAVE_KEY = '\x1d';
