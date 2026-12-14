import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths } from '@panallel/protocol';
import type { Chat, Credentials, StoredSettings } from './types.js';

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Files that could not be read or moved aside. They are never overwritten. */
const blocked = new Set<string>();
const warnings: string[] = [];

/** Returns warnings about damaged data files found since the last call. */
export function takeStoreWarnings(): string[] {
  return warnings.splice(0);
}

/** Writes to a temp file first, then renames it, so a half-written file is never left behind. */
function writeAtomic(file: string, data: string, mode = 0o644) {
  if (blocked.has(file)) return;
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, mode);
  } catch {
    // Permissions work differently on Windows; that's fine.
  }
}

/** Moves a damaged file to `<name>.corrupt-<time>` so it is kept and never overwritten. */
function setAside(file: string) {
  const name = path.basename(file);
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  let backup = `${file}.corrupt-${stamp}`;
  for (let n = 1; fs.existsSync(backup); n++) backup = `${file}.corrupt-${stamp}-${n}`;
  try {
    fs.renameSync(file, backup);
    warnings.push(`${name} was damaged and has been set aside as ${path.basename(backup)}.`);
  } catch {
    blocked.add(file);
    warnings.push(`${name} could not be read. Panallel will not change it; check it in ${path.dirname(file)}.`);
  }
}

/**
 * Reads a JSON object. A missing file gives undefined. A file that can't be read,
 * isn't valid JSON or isn't an object is set aside first, so saving later never destroys it.
 */
function readJsonObject<T extends object>(file: string): Partial<T> | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    setAside(file);
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Partial<T>;
  } catch {
    // not valid JSON
  }
  setAside(file);
  return undefined;
}

export const DEFAULT_SETTINGS: StoredSettings = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  thinking: true,
  effort: 'high',
  systemPrompt: '',
};

export function loadSettings(): StoredSettings {
  const s: StoredSettings = { ...DEFAULT_SETTINGS, ...readJsonObject<StoredSettings>(paths.settings) };
  if (!s.hostId) {
    s.hostId = `urn:uuid:${randomUUID()}`;
    saveSettings(s);
  }
  return s;
}

export function saveSettings(s: StoredSettings) {
  writeAtomic(paths.settings, JSON.stringify(s, null, 2));
}

export function loadCredentials(): Credentials {
  return (readJsonObject<Credentials>(paths.credentials) ?? {}) as Credentials;
}

/** Keys and sign-ins live in a file only this user can read (0600). */
export function saveCredentials(c: Credentials) {
  writeAtomic(paths.credentials, JSON.stringify(c, null, 2), 0o600);
}

export function newChat(): Chat {
  const now = new Date().toISOString();
  return { id: `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`, title: 'New chat', createdAt: now, updatedAt: now, messages: [] };
}

export function listChats(): Chat[] {
  ensureDir(paths.chats);
  const chats: Chat[] = [];
  for (const f of fs.readdirSync(paths.chats)) {
    if (!f.endsWith('.json')) continue;
    const c = readJsonObject<Chat>(path.join(paths.chats, f));
    if (typeof c?.id === 'string' && typeof c.updatedAt === 'string' && Array.isArray(c.messages)) chats.push(c as Chat);
  }
  return chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function saveChat(chat: Chat) {
  if (chat.messages.length === 0) return; // don't write empty chats to disk
  writeAtomic(path.join(paths.chats, `${chat.id}.json`), JSON.stringify(chat, null, 2));
}

export function deleteChat(id: string) {
  try {
    fs.unlinkSync(path.join(paths.chats, `${id}.json`));
  } catch {
    // already gone, nothing to do
  }
}

export function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 40 ? `${t.slice(0, 39)}…` : t || 'New chat';
}
