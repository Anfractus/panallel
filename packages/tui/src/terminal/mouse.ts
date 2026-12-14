// Mouse reports: reading them from the app's own terminal, and passing them on
// to a program inside a terminal in the form it asked for.

export interface MouseEvent {
  /** 0 left, 1 middle, 2 right, 3 none (a move with no button held). */
  button: number;
  wheel: 'up' | 'down' | null;
  /** The button was let go. */
  release: boolean;
  /** The mouse moved. */
  motion: boolean;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  /** Screen position, counted from 0. */
  x: number;
  y: number;
  /** The report's button code, modifiers included. */
  code: number;
}

export type MouseMode = 'none' | 'x10' | 'vt200' | 'drag' | 'any';
export type MouseEncoding = 'default' | 'utf8' | 'sgr' | 'urxvt';

const SGR_MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

/**
 * Reports turned on in the app's own terminal: buttons, drags (all moves with `any`),
 * in SGR form. Each mode replaces the last one; turning one off would turn off all.
 */
export function mouseOn(any: boolean): string {
  return `\x1b[?1000h${any ? '\x1b[?1003h' : '\x1b[?1002h'}\x1b[?1006h`;
}
export const MOUSE_OFF = '\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l';

/** True for input that is a mouse report as Ink passes it on (without its ESC). */
export function isMouseInput(input: string): boolean {
  return /\[<\d+;\d+;\d+[Mm]/.test(input);
}

/** Takes the mouse reports out of what was read; the rest is key presses. */
export function splitMouse(chunk: string): { keys: string; events: MouseEvent[] } {
  const events: MouseEvent[] = [];
  const keys = chunk.replace(SGR_MOUSE, (_m, c: string, x: string, y: string, kind: string) => {
    const code = Number(c);
    const low = code & 3;
    const wheel = code & 64 ? (low === 0 ? 'up' : low === 1 ? 'down' : null) : null;
    events.push({
      button: code & 64 ? 3 : low,
      wheel,
      release: kind === 'm',
      motion: Boolean(code & 32),
      shift: Boolean(code & 4),
      alt: Boolean(code & 8),
      ctrl: Boolean(code & 16),
      x: Number(x) - 1,
      y: Number(y) - 1,
      code,
    });
    return '';
  });
  return { keys, events };
}

/**
 * A mouse report for a program, at a position counted from 1, or null when the
 * program did not ask for this kind of report.
 */
export function encodeMouse(ev: MouseEvent, x: number, y: number, mode: MouseMode, encoding: MouseEncoding): Buffer | null {
  if (mode === 'none') return null;
  // Sideways wheel buttons are not passed on.
  if (ev.code & 64 && !ev.wheel) return null;
  if (ev.motion) {
    if (mode === 'x10' || mode === 'vt200') return null;
    if (mode === 'drag' && ev.button === 3) return null;
  }
  if (ev.release && (mode === 'x10' || ev.wheel)) return null;
  let code = mode === 'x10' ? ev.code & ~(4 | 8 | 16) : ev.code;
  if (encoding === 'sgr') return Buffer.from(`\x1b[<${code};${x};${y}${ev.release ? 'm' : 'M'}`);
  // The older forms cannot say which button was let go.
  if (ev.release) code = (code & ~3) | 3;
  if (encoding === 'urxvt') return Buffer.from(`\x1b[${32 + code};${x};${y}M`);
  if (encoding === 'utf8') {
    if (x > 2015 || y > 2015) return null;
    return Buffer.from(`\x1b[M${String.fromCharCode(32 + code, 32 + x, 32 + y)}`, 'utf8');
  }
  // The original form: one byte each, so positions stop at 223.
  if (x > 223 || y > 223) return null;
  return Buffer.from([0x1b, 0x5b, 0x4d, 32 + code, 32 + x, 32 + y]);
}
