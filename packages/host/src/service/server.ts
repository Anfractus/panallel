import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  LineSplitter,
  PROTOCOL,
  PROVIDER_ORDER,
  ATTACH_LIMITS,
  ATTACHMENT_ID,
  RpcErrorCode,
  isNonce,
  newNonce,
  newToken,
  paths,
  proof,
  readToken,
  sameProof,
  serviceEndpoint,
  type AttachmentInput,
  type Events,
  type ServiceStatus,
  type Settings,
  type SettingsPatch,
} from '@diptych/protocol';
import { login as signIn, logout as signOut } from '../auth/siwc.js';
import { loadCredentials, loadSettings, saveCredentials, saveSettings, takeStoreWarnings } from '../core/store.js';
import type { Credentials, ProviderId, StoredSettings } from '../core/types.js';
import { ProviderError } from '../core/types.js';
import { listModels, providerStatus } from '../providers/index.js';
import { CHAT_ID, Chats } from './chats.js';
import { checkFiles, MAX_BASE64 } from '../core/files.js';
import { errorLocation, log, rotateLog } from './log.js';

/** With no app connected and nothing running, the service exits after this long. */
const IDLE_MS = 30 * 60 * 1000;
/** An app that stops reading is dropped once this much is waiting for it. */
const MAX_BACKLOG = 64 * 1024 * 1024;
const MAX_TEXT = 4 * 1024 * 1024;
const HANDSHAKE_MS = 10_000;

export interface ServiceOptions {
  version: string;
  /** Identifies the files the service runs from; see `serviceBuildId`. */
  build: string;
  idleMs?: number;
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const invalid = (message: string) => new RpcError(RpcErrorCode.InvalidParams, message);

function obj(v: unknown): Record<string, unknown> {
  if (v === undefined) return {};
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  throw invalid('Expected an object.');
}

function str(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || v.length > max) throw invalid(`${name} must be text of at most ${max} characters.`);
  return v;
}

function chatId(v: unknown): string {
  if (typeof v !== 'string' || !CHAT_ID.test(v)) throw invalid('Invalid chat id.');
  return v;
}

/** The files sent with a message, as given: checked further by `checkFiles`. */
function attachmentInputs(v: unknown): AttachmentInput[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > ATTACH_LIMITS.files) throw invalid(`attachments must be a list of up to ${ATTACH_LIMITS.files} files.`);
  return v.map((f) => {
    const o = obj(f);
    return { name: str(o.name, 'name', 1000), type: str(o.type, 'type', 200), data: str(o.data, 'data', MAX_BASE64) };
  });
}

function providerId(v: unknown): ProviderId {
  if (typeof v !== 'string' || !PROVIDER_ORDER.includes(v as ProviderId)) throw invalid('Unknown provider.');
  return v as ProviderId;
}

function validatePatch(v: unknown): SettingsPatch {
  const out: SettingsPatch = {};
  for (const [key, val] of Object.entries(obj(v))) {
    switch (key) {
      case 'provider':
        out.provider = providerId(val);
        break;
      case 'model':
        out.model = str(val, 'model', 200);
        break;
      case 'thinking':
        if (typeof val !== 'boolean') throw invalid('thinking must be true or false.');
        out.thinking = val;
        break;
      case 'effort':
        if (val !== 'low' && val !== 'high' && val !== 'max') throw invalid('effort must be low, high or max.');
        out.effort = val;
        break;
      case 'systemPrompt':
        out.systemPrompt = str(val, 'systemPrompt', 100_000);
        break;
      case 'currency': {
        if (val === null) {
          out.currency = null;
          break;
        }
        const { code, rate } = obj(val);
        if (typeof code !== 'string' || !/^[A-Z]{3}$/.test(code) || typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
          throw invalid('currency needs a three-letter code and a positive rate.');
        }
        out.currency = { code, rate };
        break;
      }
      case 'budget':
        if (val === null) {
          out.budget = null;
          break;
        }
        if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0 || val > 1e9) throw invalid('budget must be an amount above zero.');
        out.budget = val;
        break;
      default:
        throw invalid(`Unknown setting: ${key}`);
    }
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function listen(server: net.Server, endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen(endpoint, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function answers(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createConnection(endpoint);
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

/** Takes the endpoint, which also makes sure only one service runs per data folder. */
async function listenExclusive(server: net.Server, endpoint: string): Promise<void> {
  try {
    await listen(server, endpoint);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || process.platform === 'win32') throw err;
  }
  // A Unix socket file is left behind when a service is killed. Replace it only if nobody answers.
  if (await answers(endpoint)) throw Object.assign(new Error('Another Diptych service is already running.'), { code: 'EADDRINUSE' });
  fs.unlinkSync(endpoint);
  await listen(server, endpoint);
}

/** The data folder holds keys, so only this user may open it. */
function prepareFolders(endpoint: string): void {
  fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  fs.chmodSync(paths.root, 0o700);
  const dir = path.dirname(endpoint);
  if (dir === paths.root) return;
  // The socket lives in a shared temp folder: use a private subfolder and check who owns it.
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0) {
    throw new Error(`${dir} is not a private folder of this user.`);
  }
}

/** Created once and kept, so apps never see a token that is about to change. */
function ensureToken(): string {
  const existing = readToken(paths.serviceToken);
  if (existing) return existing;
  const token = newToken();
  const tmp = `${paths.serviceToken}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, token, { mode: 0o600 });
  fs.renameSync(tmp, paths.serviceToken);
  return token;
}

class Conn {
  authed = false;
  appNonce?: string;
  serviceNonce?: string;

  constructor(readonly socket: net.Socket) {}

  send(line: string): void {
    if (this.socket.destroyed) return;
    if (this.socket.writableLength > MAX_BACKLOG) {
      this.socket.destroy();
      return;
    }
    this.socket.write(line);
  }

  reply(id: unknown, result: unknown): void {
    this.send(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
  }

  fail(id: unknown, code: number, message: string): void {
    this.send(`${JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })}\n`);
  }
}

/** Starts the chat service: takes the endpoint, then loads settings, keys and chats. */
export async function startService(opts: ServiceOptions): Promise<ChatService> {
  const endpoint = serviceEndpoint();
  prepareFolders(endpoint);
  rotateLog();
  const server = net.createServer();
  await listenExclusive(server, endpoint);
  return new ChatService(server, endpoint, ensureToken(), opts);
}

export class ChatService {
  private conns = new Set<Conn>();
  private settings: StoredSettings;
  private creds: Credentials;
  private chats: Chats;
  private warnings: string[];
  private login?: { ctrl: AbortController; url: Promise<string> };
  private idleTimer?: NodeJS.Timeout;
  private stopping?: Promise<void>;
  private readonly startedAt = new Date().toISOString();
  private readonly idleMs: number;
  private markClosed!: () => void;
  /** Settles when the service has stopped. */
  readonly closed = new Promise<void>((r) => (this.markClosed = r));

  constructor(
    private server: net.Server,
    readonly endpoint: string,
    private token: string,
    private opts: ServiceOptions,
  ) {
    this.idleMs = opts.idleMs ?? IDLE_MS;
    this.settings = loadSettings();
    this.creds = loadCredentials();
    this.chats = new Chats({
      emit: (event, params) => this.broadcast(event, params),
      settings: () => this.settings,
      creds: () => this.creds,
      saveCreds: (c) => this.saveRefreshed(c),
      onBusyChange: () => this.checkIdle(),
      warn: (message) => this.warn(message),
    });
    this.warnings = takeStoreWarnings();
    server.on('connection', (socket) => this.accept(socket));
    server.on('error', (err) => log(`server error: ${errorLocation(err)}`));
    log(`started version=${opts.version} protocol=${PROTOCOL}`);
    this.checkIdle();
  }

  /** Stops replies in progress (they are saved), closes every connection and settles `closed`. */
  stop(reason: string): Promise<void> {
    this.stopping ??= (async () => {
      log(`stopping: ${reason}`);
      clearTimeout(this.idleTimer);
      this.server.close();
      this.login?.ctrl.abort();
      await this.chats.stopAll();
      const open = [...this.conns].map((c) => new Promise((r) => c.socket.once('close', r)));
      for (const c of this.conns) c.socket.end();
      await Promise.race([Promise.all(open), sleep(1000)]);
      for (const c of this.conns) c.socket.destroy();
      this.markClosed();
    })();
    return this.stopping;
  }

  private accept(socket: net.Socket): void {
    if (this.stopping) {
      socket.destroy();
      return;
    }
    const conn = new Conn(socket);
    this.conns.add(conn);
    const lines = new LineSplitter(
      (line) => void this.receive(conn, line),
      () => socket.destroy(),
    );
    const handshake = setTimeout(() => {
      if (!conn.authed) socket.destroy();
    }, HANDSHAKE_MS);
    socket.on('data', (chunk) => lines.push(chunk));
    socket.on('error', () => undefined); // 'close' follows
    socket.on('close', () => {
      clearTimeout(handshake);
      this.conns.delete(conn);
      if (conn.authed) this.checkIdle();
    });
  }

  private async receive(conn: Conn, line: string): Promise<void> {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      conn.fail(null, RpcErrorCode.ParseError, 'Invalid JSON.');
      conn.socket.end();
      return;
    }
    const id = msg?.id;
    if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string' || (typeof id !== 'number' && typeof id !== 'string')) {
      conn.fail(id, RpcErrorCode.InvalidRequest, 'Invalid request.');
      if (!conn.authed) conn.socket.end();
      return;
    }
    if (!conn.authed) {
      if (msg.method === 'hello') return this.hello(conn, id, msg.params);
      if (msg.method === 'auth') return this.auth(conn, id, msg.params);
      conn.fail(id, RpcErrorCode.NotAuthenticated, 'Not authenticated.');
      conn.socket.end();
      return;
    }
    // Nothing new may start once replies are being stopped and saved.
    if (this.stopping) {
      conn.fail(id, RpcErrorCode.Failed, 'The Diptych service is stopping.');
      return;
    }
    const handler = Object.hasOwn(this.handlers, msg.method) ? this.handlers[msg.method] : undefined;
    if (!handler) {
      conn.fail(id, RpcErrorCode.MethodNotFound, `Unknown method: ${msg.method.slice(0, 100)}`);
      return;
    }
    try {
      conn.reply(id, await handler(msg.params));
    } catch (err) {
      if (err instanceof RpcError) conn.fail(id, err.code, err.message);
      else {
        if (!(err instanceof ProviderError)) log(`${msg.method} failed: ${errorLocation(err)}`);
        conn.fail(id, RpcErrorCode.Failed, err instanceof Error ? err.message : 'Something went wrong.');
      }
    }
  }

  private hello(conn: Conn, id: unknown, params: unknown): void {
    const nonce = (params as { nonce?: unknown } | undefined)?.nonce;
    if (conn.serviceNonce || !isNonce(nonce)) {
      conn.fail(id, RpcErrorCode.InvalidParams, 'Invalid hello.');
      conn.socket.end();
      return;
    }
    conn.appNonce = nonce;
    conn.serviceNonce = newNonce();
    conn.reply(id, {
      protocol: PROTOCOL,
      version: this.opts.version,
      build: this.opts.build,
      pid: process.pid,
      nonce: conn.serviceNonce,
      proof: proof(this.token, 'service', conn.appNonce, conn.serviceNonce),
    });
  }

  private auth(conn: Conn, id: unknown, params: unknown): void {
    const given = (params as { proof?: unknown } | undefined)?.proof;
    if (!conn.serviceNonce || !conn.appNonce || !sameProof(given, proof(this.token, 'app', conn.serviceNonce, conn.appNonce))) {
      conn.fail(id, RpcErrorCode.NotAuthenticated, 'The app could not prove it may use this service.');
      conn.socket.end();
      return;
    }
    conn.authed = true;
    this.checkIdle();
    conn.reply(id, {});
  }

  private readonly handlers: Record<string, (params: unknown) => unknown> = {
    'state.get': () => ({
      settings: this.publicSettings(),
      providers: providerStatus(this.creds),
      chats: this.chats.list(),
      streaming: this.chats.streamingIds(),
      warnings: this.warnings.splice(0),
    }),
    'settings.set': (p) => this.setSettings(validatePatch(obj(p).patch)),
    'keys.set': (p) => {
      const o = obj(p);
      if (o.provider !== 'deepseek' && o.provider !== 'openai') throw invalid('Keys can be set for deepseek and openai.');
      const apiKey = str(o.apiKey, 'apiKey', 1000).trim();
      if (!apiKey) throw invalid('The key is empty.');
      this.saveCreds({ ...this.creds, [o.provider]: { apiKey } });
      return providerStatus(this.creds);
    },
    'models.list': (p) => listModels(providerId(obj(p).provider), this.creds, (c) => this.saveRefreshed(c)),
    'chat.list': () => this.chats.list(),
    'usage.summary': () => this.chats.usage(),
    'chat.get': (p) => this.chats.snapshot(chatId(obj(p).id)),
    'chat.send': (p) => {
      const o = obj(p);
      const id = chatId(o.chatId);
      const text = str(o.text, 'text', MAX_TEXT);
      const files = checkFiles(attachmentInputs(o.attachments));
      if (!text.trim() && !files.length) throw invalid('The message is empty.');
      this.chats.send(id, text, files);
      return { chatId: id };
    },
    'chat.attachment': (p) => {
      const o = obj(p);
      if (typeof o.id !== 'string' || !ATTACHMENT_ID.test(o.id)) throw invalid('Invalid file id.');
      return this.chats.attachment(chatId(o.chatId), o.id);
    },
    'chat.stop': (p) => ({ stopped: this.chats.stop(chatId(obj(p).chatId)) }),
    'chat.delete': (p) => {
      this.chats.delete(chatId(obj(p).id));
      return {};
    },
    'login.start': (p) => {
      if (obj(p).provider !== 'chatgpt') throw invalid('Only chatgpt supports sign-in.');
      return this.startLogin();
    },
    'login.cancel': () => {
      this.login?.ctrl.abort();
      return {};
    },
    logout: (p) => {
      if (obj(p).provider !== 'chatgpt') throw invalid('Only chatgpt supports sign-out.');
      return this.logout();
    },
    'service.status': (): ServiceStatus => ({
      protocol: PROTOCOL,
      version: this.opts.version,
      build: this.opts.build,
      pid: process.pid,
      startedAt: this.startedAt,
      clients: [...this.conns].filter((c) => c.authed).length,
      streaming: this.chats.streamingCount,
      loginActive: Boolean(this.login),
    }),
    'service.stop': () => {
      setImmediate(() => void this.stop('requested by an app'));
      return {};
    },
  };

  private broadcast<E extends keyof Events>(event: E, params: Events[E]): void {
    const line = `${JSON.stringify({ jsonrpc: '2.0', method: event, params })}\n`;
    for (const c of this.conns) if (c.authed) c.send(line);
  }

  private warn(message: string): void {
    this.broadcast('warning', { message });
  }

  private publicSettings(): Settings {
    const { hostId: _hostId, ...rest } = this.settings;
    return rest;
  }

  private setSettings(patch: SettingsPatch): Settings {
    const next: StoredSettings = { ...this.settings };
    for (const [key, value] of Object.entries(patch)) {
      if ((key === 'currency' || key === 'budget') && value === null) delete next[key];
      else (next as unknown as Record<string, unknown>)[key] = value;
    }
    saveSettings(next);
    this.settings = next;
    const settings = this.publicSettings();
    this.broadcast('settings.updated', { settings });
    return settings;
  }

  private saveCreds(c: Credentials): void {
    saveCredentials(c);
    this.creds = c;
    this.broadcast('providers.updated', { providers: providerStatus(c) });
  }

  /** Token refreshes only change the ChatGPT record; keep anything saved meanwhile. */
  private saveRefreshed(c: Credentials): void {
    this.saveCreds({ ...this.creds, chatgpt: c.chatgpt });
  }

  private async startLogin(): Promise<{ url: string }> {
    if (this.login) return { url: await this.login.url };
    const ctrl = new AbortController();
    let gotUrl!: (url: string) => void;
    const url = new Promise<string>((r) => (gotUrl = r));
    const entry = { ctrl, url };
    this.login = entry;
    this.checkIdle();
    let announced = false;
    const prev = this.creds.chatgpt;
    const run = signIn({
      hostId: this.settings.hostId!,
      existing: prev?.client_id ? prev : undefined,
      onUrl: gotUrl,
      signal: ctrl.signal,
    });
    run
      .then(
        (rec) => {
          this.saveCreds({ ...this.creds, chatgpt: rec });
          this.broadcast('login.finished', { ok: true, email: rec.email, planUsage: Boolean(rec.planUsage) });
        },
        (err: Error) => {
          if (announced) this.broadcast('login.finished', { ok: false, message: err.message });
        },
      )
      .finally(() => {
        if (this.login === entry) this.login = undefined;
        this.checkIdle();
      });
    // Fails here if the sign-in could not even start (for example, no free port).
    const address = await Promise.race([url, run.then(() => '')]);
    announced = true;
    return { url: address };
  }

  private async logout(): Promise<{ revoked: boolean }> {
    const rec = this.creds.chatgpt;
    if (!rec?.access_token) throw new ProviderError('You are not connected to ChatGPT.', 'not_signed_in');
    const { revoked } = await signOut(rec);
    this.saveCreds({ ...this.creds, chatgpt: { ...rec, access_token: undefined, refresh_token: undefined, expires_at: undefined } });
    return { revoked };
  }

  private checkIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.stopping) return;
    const inUse = [...this.conns].some((c) => c.authed) || this.chats.streamingCount > 0 || Boolean(this.login);
    if (!inUse) this.idleTimer = setTimeout(() => void this.stop('idle'), this.idleMs);
  }
}
