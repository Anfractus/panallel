// Requests from the window are checked here before anything acts on them.
// The window shows text from chats, terminals and other machines; if a page
// ever ran something it should not, it still could only ask for these.
import type { TermRef } from '@diptych/client/terminal/link.js';
import { CHAT_METHODS, FILES_ACTIONS, type ChatMethod, type FilesAction, type FilesKind } from '../shared/api.js';

/** The same rule diptych-core has for machine names. */
const MACHINE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TERM_ID = /^[A-Za-z0-9._-]{1,64}$/;
/** The most text one key press or paste may carry. */
export const MAX_INPUT = 1024 * 1024;

export class BadRequest extends Error {}

export function chatMethod(v: unknown): ChatMethod {
  if (typeof v === 'string' && (CHAT_METHODS as readonly string[]).includes(v)) return v as ChatMethod;
  throw new BadRequest('The window may not ask for that.');
}

export function plainObject(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype) return v as Record<string, unknown>;
  throw new BadRequest('Bad request.');
}

/** A machine's name, or undefined for this computer. */
export function machine(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'string' && MACHINE.test(v)) return v;
  throw new BadRequest('Bad machine name.');
}

export function termRef(v: unknown): TermRef {
  const o = plainObject(v);
  if (typeof o.id !== 'string' || !TERM_ID.test(o.id)) throw new BadRequest('Bad terminal.');
  const m = machine(o.machine);
  return m ? { machine: m, id: o.id } : { id: o.id };
}

export function size(cols: unknown, rows: unknown): { cols: number; rows: number } {
  const ok = (n: unknown, max: number): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max;
  if (!ok(cols, 1000) || !ok(rows, 500)) throw new BadRequest('Bad size.');
  return { cols, rows };
}

export function seq(v: unknown): number {
  if (Number.isSafeInteger(v) && (v as number) >= 0) return v as number;
  throw new BadRequest('Bad request.');
}

export function text(v: unknown, max = MAX_INPUT): string {
  if (typeof v === 'string' && v.length <= max) return v;
  throw new BadRequest('Bad text.');
}

export function filesKind(v: unknown): FilesKind {
  if (v === 'tree' || v === 'changes') return v;
  throw new BadRequest('Bad request.');
}

export function filesAction(v: unknown): FilesAction {
  if (typeof v === 'string' && (FILES_ACTIONS as readonly string[]).includes(v)) return v as FilesAction;
  throw new BadRequest('Bad request.');
}

/** A path of a file or folder, on this computer or a machine. */
export function filePath(v: unknown): string {
  if (typeof v === 'string' && v.length > 0 && v.length <= 4096 && !v.includes('\0')) return v;
  throw new BadRequest('Bad path.');
}

export function optionalPath(v: unknown): string | undefined {
  return v === undefined || v === null || v === '' ? undefined : filePath(v);
}

/** A web address to open in the browser; anything else is refused. */
export function webLink(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 8192) return undefined;
  try {
    const url = new URL(v);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}
