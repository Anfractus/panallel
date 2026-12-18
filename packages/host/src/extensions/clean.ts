// What an extension sends is shown in terminals and windows: nothing in it may
// move the cursor, change colors or hide and turn text around.

// eslint-disable-next-line no-control-regex
const LINE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
// eslint-disable-next-line no-control-regex
const STREAM = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

/** A name, label or message: one line, no control or hiding characters, at most `max` characters. */
export function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(LINE, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max);
}

/** A model's words: lines and tabs stay; escape sequences and other control characters go. */
export function cleanStream(v: unknown): string {
  return typeof v === 'string' ? v.replace(STREAM, '') : '';
}
