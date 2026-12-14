import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths } from './paths.js';
import type { Chat, Credentials, Settings } from './types.js';

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Writes to a temp file first, then renames it, so a half-written file is never left behind. */
function writeAtomic(file: string, data: string, mode = 0o644) {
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

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export const DEFAULT_SETTINGS: Settings = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  thinking: true,
  effort: 'high',
  systemPrompt: '',
};

export function loadSettings(): Settings {
  const s = { ...DEFAULT_SETTINGS, ...readJson<Partial<Settings>>(paths.settings, {}) };
  if (!s.hostId) {
    s.hostId = `urn:uuid:${randomUUID()}`;
    saveSettings(s);
  }
  return s;
}

export function saveSettings(s: Settings) {
  writeAtomic(paths.settings, JSON.stringify(s, null, 2));
}

export function loadCredentials(): Credentials {
  return readJson<Credentials>(paths.credentials, {});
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
    const c = readJson<Chat | null>(path.join(paths.chats, f), null);
    if (c && c.id) chats.push(c);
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
