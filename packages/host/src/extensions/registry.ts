// The extensions the service runs: what apps see of them, their keys and
// sign-ins, their models, and the replies they write.
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { shortName, type AccountStatus, type ExtensionInfo, type ModelInfo, type Secrets, type Usage } from '@diptych/protocol';
import { wireMessages } from '../core/parts.js';
import { ProviderError, type Credentials, type StreamEvent, type StreamRequest } from '../core/types.js';
import { cleanLine, cleanStream } from './clean.js';
import { copyIn, folderOf, readInstalled, readManifest, removeFolders, writeInstalled, type Loaded } from './installed.js';
import { ExtensionProcess } from './process.js';

/** An extension with nothing to do for this long is stopped; it starts again when needed. */
const IDLE_MS = 10 * 60 * 1000;
/** A stopped reply that the extension does not end is given up on after this long. */
const STOP_GRACE_MS = 5000;
const MAX_SECRETS = 256 * 1024;
const MAX_MODELS = 500;

export interface RegistryDeps {
  version: string;
  creds(): Credentials;
  saveCreds(c: Credentials): void;
  /** An extension was added or removed, or an account changed. */
  changed(): void;
  signinFinished(extension: string, ok: boolean, message?: string, account?: string): void;
}

interface Stream {
  extension: string;
  push(ev: StreamEvent): void;
}

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);

function cleanStatus(v: unknown): AccountStatus {
  const s = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out: AccountStatus = { configured: s.configured === true };
  const account = cleanLine(s.account, 200);
  const detail = cleanLine(s.detail, 300);
  const link = cleanLine(s.link, 300);
  if (account) out.account = account;
  if (detail) out.detail = detail;
  if (/^https?:\/\//.test(link)) out.link = link;
  return out;
}

function cleanUsage(v: unknown): Usage {
  const u = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out: Usage = { inputTokens: count(u.inputTokens), outputTokens: count(u.outputTokens) };
  if (u.cachedInputTokens !== undefined) out.cachedInputTokens = count(u.cachedInputTokens);
  if (u.reasoningTokens !== undefined) out.reasoningTokens = count(u.reasoningTokens);
  return out;
}

/** The address to open for signing in: a web page, never anything else. */
function signInUrl(v: unknown, name: string): string {
  let url: URL | undefined;
  try {
    url = new URL(String(v));
  } catch {
    // not an address
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new ProviderError(`${name} gave a sign-in address that cannot be opened.`, 'bad_url');
  return url.href;
}

export class Extensions {
  private loaded: Loaded[];
  private procs = new Map<string, ExtensionProcess>();
  private models = new Map<string, ModelInfo[]>();
  private streams = new Map<string, Stream>();
  private idleTimer: NodeJS.Timeout;
  private signin?: { id: string; timer: NodeJS.Timeout };
  /** Problems found loading the extensions, for apps to show. */
  readonly problems: string[];

  constructor(private deps: RegistryDeps) {
    const { loaded, problems } = readInstalled();
    this.loaded = loaded;
    this.problems = problems;
    this.idleTimer = setInterval(() => this.stopIdle(), 60_000);
    this.idleTimer.unref();
  }

  /** The extension being signed in to, if any. */
  get signingIn(): string | undefined {
    return this.signin?.id;
  }

  find(id: string): Loaded | undefined {
    return this.loaded.find((l) => l.id === id);
  }

  infos(): ExtensionInfo[] {
    return this.loaded.map((l) => {
      const p = l.manifest.provider;
      return {
        id: l.id,
        name: l.manifest.name,
        publisher: l.manifest.publisher,
        version: l.version,
        description: l.manifest.description,
        license: l.manifest.license,
        mark: p.mark,
        billing: p.billing,
        auth: p.auth,
        thinking: p.thinking,
        downloads: p.downloads === true,
        local: l.source === 'local',
        status: this.status(l),
      };
    });
  }

  /** Whether the extension can chat: its key is there, its sign-in is good, or it needs nothing. */
  status(l: Loaded): AccountStatus {
    const saved = this.deps.creds().extensions?.[l.id];
    const auth = l.manifest.provider.auth;
    if (auth.type === 'apiKey') {
      const key = saved?.secrets?.apiKey;
      return { configured: typeof key === 'string' && key.length > 0, link: auth.keyUrl };
    }
    if (auth.type === 'signin') return saved?.status ? cleanStatus(saved.status) : { configured: false };
    return saved?.status ? cleanStatus(saved.status) : { configured: true };
  }

  /** How to set an extension up, in a few words for an error message. */
  setupHint(l: Loaded): string {
    const name = l.manifest.name;
    const auth = l.manifest.provider.auth;
    if (auth.type === 'apiKey') return `${name} needs your API key. Add it in Settings, or type /key ${shortName(l.id)}.`;
    if (auth.type === 'signin') return this.status(l).detail ?? `Sign in to ${name} in Settings, or type /login ${shortName(l.id)}.`;
    return this.status(l).detail ?? `${name} is not ready.`;
  }

  async listModels(id: string): Promise<ModelInfo[]> {
    const l = this.need(id);
    const res = await this.proc(l).request('models.list', { secrets: this.secrets(id) });
    const seen = new Set<string>();
    const models: ModelInfo[] = [];
    for (const m of Array.isArray(res?.models) ? res.models.slice(0, MAX_MODELS) : []) {
      const mid = cleanLine(m?.id, 200);
      if (!mid || seen.has(mid)) continue;
      seen.add(mid);
      const info: ModelInfo = { id: mid, label: cleanLine(m.label, 100) || mid, provider: id };
      if (typeof m.thinking === 'boolean') info.thinking = m.thinking;
      if (typeof m.images === 'boolean') info.images = m.images;
      const note = cleanLine(m.note, 100);
      if (note) info.note = note;
      models.push(info);
    }
    this.models.set(id, models);
    return models;
  }

  /** What is known of a model: from the last list, or a new one. Undefined if it cannot be found out. */
  async modelInfo(id: string, model: string): Promise<ModelInfo | undefined> {
    const known = this.models.get(id)?.find((m) => m.id === model);
    if (known) return known;
    const listed = await this.listModels(id).catch(() => []);
    return listed.find((m) => m.id === model);
  }

  /** Writes a reply: what the model writes, as it comes. */
  async *stream(id: string, req: StreamRequest, images: boolean, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const l = this.need(id);
    const proc = this.proc(l);
    const sid = randomBytes(8).toString('hex');
    const queue: StreamEvent[] = [];
    let wake: (() => void) | undefined;
    let finished = false;
    let failure: unknown;
    const finish = (err?: unknown) => {
      if (finished) return;
      finished = true;
      failure = err;
      wake?.();
    };
    this.streams.set(sid, {
      extension: id,
      push: (ev) => {
        queue.push(ev);
        wake?.();
      },
    });
    let grace: NodeJS.Timeout | undefined;
    const onAbort = () => {
      proc.notify('chat.cancel', { id: sid });
      grace = setTimeout(() => finish(new ProviderError('Stopped.', 'aborted')), STOP_GRACE_MS);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    proc
      .request(
        'chat.stream',
        {
          id: sid,
          secrets: this.secrets(id),
          model: req.model,
          messages: wireMessages(req.messages, images),
          system: req.system,
          thinking: req.thinking,
          effort: req.effort,
        },
        { timeoutMs: 0 },
      )
      .then(
        () => finish(),
        (err) => finish(err),
      );
    try {
      for (;;) {
        while (queue.length) yield queue.shift()!;
        if (finished) break;
        await new Promise<void>((r) => (wake = r));
        wake = undefined;
      }
      while (queue.length) yield queue.shift()!;
      if (failure) throw failure;
    } finally {
      clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
      this.streams.delete(sid);
    }
  }

  setKey(id: string, apiKey: string): void {
    const l = this.need(id);
    if (l.manifest.provider.auth.type !== 'apiKey') throw new ProviderError(`${l.manifest.name} is not set up with a key.`, 'no_key_auth');
    this.keep(id, { apiKey }, undefined);
  }

  async signIn(id: string): Promise<{ url: string }> {
    const l = this.need(id);
    if (l.manifest.provider.auth.type !== 'signin') throw new ProviderError(`${l.manifest.name} has no sign-in.`, 'no_signin');
    if (this.signin && this.signin.id !== id) await this.cancelSignIn();
    this.endSignIn();
    // The extension gives up after a few minutes; so does the service, a little later.
    this.signin = { id, timer: setTimeout(() => this.endSignIn(), 6 * 60 * 1000) };
    try {
      const res = await this.proc(l).request('signin.start', { secrets: this.secrets(id) }, { timeoutMs: 30_000 });
      return { url: signInUrl(res?.url, l.manifest.name) };
    } catch (err) {
      this.endSignIn();
      throw err;
    }
  }

  async cancelSignIn(): Promise<void> {
    const s = this.signin;
    if (!s) return;
    const proc = this.procs.get(s.id);
    await proc?.request('signin.cancel', {}, { timeoutMs: 5000 }).catch(() => undefined);
  }

  async signOut(id: string): Promise<{ revoked: boolean }> {
    const l = this.need(id);
    if (l.manifest.provider.auth.type !== 'signin') throw new ProviderError(`${l.manifest.name} has no sign-in.`, 'no_signin');
    const res = await this.proc(l).request('signout', { secrets: this.secrets(id) });
    this.keep(id, res?.secrets, res?.status);
    return { revoked: res?.revoked === true };
  }

  /** Adds an extension from a folder, as it is. */
  async addLocal(folder: string): Promise<void> {
    if (!path.isAbsolute(folder)) throw new ProviderError('Give the full path of the extension folder.', 'bad_path');
    const manifest = readManifest(folder);
    await this.procs.get(manifest.id)?.stop();
    copyIn(folder, manifest);
    this.added({ id: manifest.id, version: manifest.version, source: 'local', installedAt: new Date().toISOString() });
  }

  async remove(id: string): Promise<void> {
    const l = this.need(id);
    if (this.signin?.id === id) this.endSignIn();
    await this.procs.get(id)?.stop();
    this.procs.delete(id);
    this.loaded = this.loaded.filter((x) => x !== l);
    writeInstalled(this.loaded);
    removeFolders(id);
    this.models.delete(id);
    this.deps.changed();
  }

  /** Stops every extension, for the service to exit. */
  async stopAll(): Promise<void> {
    clearInterval(this.idleTimer);
    clearTimeout(this.signin?.timer);
    await Promise.all([...this.procs.values()].map((p) => p.stop()));
  }

  /** Puts a newly copied extension in the list, in place of an older version. */
  private added(entry: { id: string; version: string; source: 'catalog' | 'local'; installedAt: string }): void {
    const dir = folderOf(entry.id, entry.version);
    const next: Loaded = { ...entry, manifest: readManifest(dir), dir };
    const at = this.loaded.findIndex((x) => x.id === entry.id);
    if (at >= 0) this.loaded[at] = next;
    else this.loaded.push(next);
    writeInstalled(this.loaded);
    removeFolders(entry.id, entry.version);
    this.procs.delete(entry.id);
    this.models.delete(entry.id);
    this.deps.changed();
  }

  private need(id: string): Loaded {
    const l = this.find(id);
    if (!l) throw new ProviderError('That extension is not installed. Add it in Extensions.', 'not_installed');
    return l;
  }

  private secrets(id: string): Secrets {
    return this.deps.creds().extensions?.[id]?.secrets ?? {};
  }

  /** Keeps an extension's new secrets and status. */
  private keep(id: string, secrets: unknown, status: unknown): void {
    if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) throw new ProviderError('The extension sent secrets that cannot be kept.', 'bad_secrets');
    if (JSON.stringify(secrets).length > MAX_SECRETS) throw new ProviderError('The extension sent secrets that are too large to keep.', 'bad_secrets');
    const c = this.deps.creds();
    const entry = { secrets: secrets as Secrets, ...(status === undefined ? {} : { status: cleanStatus(status) }) };
    this.deps.saveCreds({ ...c, extensions: { ...c.extensions, [id]: entry } });
    this.models.delete(id);
    this.deps.changed();
  }

  private proc(l: Loaded): ExtensionProcess {
    let p = this.procs.get(l.id);
    if (p && p.dir === l.dir) return p;
    p = new ExtensionProcess(l.manifest, l.dir, {
      version: this.deps.version,
      notice: (method, params) => this.notice(l.id, method, params),
      exited: () => {
        if (this.signin?.id === l.id) {
          this.endSignIn();
          this.deps.signinFinished(l.id, false, `${l.manifest.name} stopped while signing in.`);
        }
      },
    });
    this.procs.set(l.id, p);
    return p;
  }

  /** A notice from an extension; it may speak only of its own replies and secrets. */
  private notice(id: string, method: string, params: unknown): void {
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
    if (method === 'chat.text' || method === 'chat.reasoning' || method === 'chat.usage') {
      const s = this.streams.get(String(p.id));
      if (!s || s.extension !== id) return;
      if (method === 'chat.usage') {
        const ev: StreamEvent = { type: 'usage', usage: cleanUsage(p.usage) };
        if (typeof p.costUsd === 'number' && Number.isFinite(p.costUsd) && p.costUsd >= 0) ev.costUsd = p.costUsd;
        const model = cleanLine(p.model, 200);
        if (model) ev.model = model;
        s.push(ev);
        return;
      }
      const text = cleanStream(p.text);
      if (text) s.push({ type: method === 'chat.text' ? 'text' : 'reasoning', text });
      return;
    }
    if (method === 'secrets.update') {
      try {
        this.keep(id, p.secrets, p.status);
      } catch {
        // Nothing is kept from a malformed update.
      }
      return;
    }
    if (method === 'signin.finished' && this.signin?.id === id) {
      this.endSignIn();
      const l = this.find(id);
      const account = l ? this.status(l).account : undefined;
      const message = cleanLine(p.message, 500) || undefined;
      this.deps.signinFinished(id, p.ok === true, message, account);
    }
  }

  private endSignIn(): void {
    clearTimeout(this.signin?.timer);
    this.signin = undefined;
  }

  private stopIdle(): void {
    for (const [id, p] of this.procs) {
      if (!p.running || p.busy || this.signin?.id === id) continue;
      if (Date.now() - p.lastUsed > IDLE_MS) void p.stop();
    }
  }
}

