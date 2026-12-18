import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LEGACY_PROVIDERS, currentProvider, paths, type AccountStatus } from '@diptych/protocol';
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
export function writeAtomic(file: string, data: string, mode = 0o644) {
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
    warnings.push(`${name} could not be read. Diptych will not change it; check it in ${path.dirname(file)}.`);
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

/** Diptych starts with no models: chats wait for an extension to be added. */
export const DEFAULT_SETTINGS: StoredSettings = {
  provider: '',
  model: '',
  thinking: true,
  effort: 'high',
  systemPrompt: '',
};

export function loadSettings(): StoredSettings {
  const s: StoredSettings = { ...DEFAULT_SETTINGS, ...readJsonObject<StoredSettings>(paths.settings) };
  if (typeof s.provider !== 'string') s.provider = '';
  // Providers saved before extensions name the extensions that took their place.
  const provider = currentProvider(s.provider);
  if (provider !== s.provider) {
    s.provider = provider;
    saveSettings(s);
  }
  return s;
}

export function saveSettings(s: StoredSettings) {
  writeAtomic(paths.settings, JSON.stringify(s, null, 2));
}

export function loadCredentials(): Credentials {
  const raw = (readJsonObject<Record<string, unknown>>(paths.credentials) ?? {}) as Record<string, unknown>;
  const { creds, moved } = fromLegacy(raw);
  if (moved) saveCredentials(creds);
  return creds;
}

/** What a ChatGPT sign-in kept by an older version means for chatting, as the ChatGPT extension says it. */
function chatGptStatus(r: Record<string, unknown>): AccountStatus {
  if (!r.access_token) return { configured: false };
  return {
    configured: Boolean(r.planUsage),
    account: typeof r.email === 'string' ? r.email : undefined,
    detail: r.planUsage ? 'Plan usage is on.' : 'Plan usage was not allowed. Sign in again and allow it.',
  };
}

/** Keys and sign-ins saved before extensions move, once, to the extensions that took their place. */
function fromLegacy(raw: Record<string, unknown>): { creds: Credentials; moved: boolean } {
  const ext = raw.extensions;
  const creds: Credentials = ext && typeof ext === 'object' && !Array.isArray(ext) ? { extensions: ext as Credentials['extensions'] } : {};
  let moved = false;
  for (const [old, { id }] of Object.entries(LEGACY_PROVIDERS)) {
    const v = raw[old];
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    moved = true;
    creds.extensions ??= {};
    if (creds.extensions[id]) continue;
    const secrets = v as Record<string, unknown>;
    creds.extensions[id] = old === 'chatgpt' ? { secrets, status: chatGptStatus(secrets) } : { secrets: { apiKey: secrets.apiKey } };
  }
  return { creds, moved };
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
    if (typeof c?.id !== 'string' || typeof c.updatedAt !== 'string' || !Array.isArray(c.messages)) continue;
    // Replies saved before extensions name the extensions that took their place.
    for (const m of c.messages) if (typeof m?.provider === 'string') m.provider = currentProvider(m.provider);
    chats.push(c as Chat);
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
