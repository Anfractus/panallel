// What a terminal is called on screen. No Node modules here: the desktop
// app's window uses it too.
import type { TerminalInfo } from './core.js';

const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:[\\/])/;

/** The last part of a path, without a Windows program's extension. */
function baseName(p: string): string {
  const parts = p.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
  return (parts[parts.length - 1] ?? '').replace(/\.exe$/i, '');
}

/** A short name for a terminal: its name, else its title, else its program. */
export function terminalName(t: TerminalInfo): string {
  if (t.name) return t.name;
  if (t.title) return ABSOLUTE.test(t.title) ? baseName(t.title) : t.title;
  if (t.argv[0]) return baseName(t.argv[0]);
  return `Terminal ${t.id}`;
}
