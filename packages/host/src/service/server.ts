import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  EXTENSION_ID,
  LineSplitter,
  PROTOCOL,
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
import { loadCredentials, loadSettings, saveCredentials, saveSettings, takeStoreWarnings } from '../core/store.js';
import type { Credentials, ProviderId, StoredSettings } from '../core/types.js';
import { ProviderError } from '../core/types.js';
import { Extensions } from '../extensions/registry.js';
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

function extensionId(v: unknown): string {
  if (typeof v !== 'string' || !EXTENSION_ID.test(v)) throw invalid('Unknown extension.');
  return v;
}

/** The extension chats use: an extension id, or empty for none. */
function providerId(v: unknown): ProviderId {
  return v === '' ? '' : extensionId(v);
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
  private extensions: Extensions;
  private warnings: string[];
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
    this.extensions = new Extensions({
      version: opts.version,
      creds: () => this.creds,
      saveCreds: (c) => {
        saveCredentials(c);
        this.creds = c;
      },
      changed: () => this.broadcast('extensions.updated', { extensions: this.extensions.infos() }),
      signinFinished: (extension, ok, message, account) => {
        this.broadcast('login.finished', { extension, ok, message, account });
        this.checkIdle();
      },
    });
    this.chats = new Chats({
      emit: (event, params) => this.broadcast(event, params),
      settings: () => this.settings,
      extensions: this.extensions,
      onBusyChange: () => this.checkIdle(),
      warn: (message) => this.warn(message),
    });
    this.warnings = [...takeStoreWarnings(), ...this.extensions.problems];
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
      await this.extensions.cancelSignIn();
      await this.chats.stopAll();
      await this.extensions.stopAll();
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
      extensions: this.extensions.infos(),
      chats: this.chats.list(),
      streaming: this.chats.streamingIds(),
      warnings: this.warnings.splice(0),
    }),
    'settings.set': (p) => {
      const patch = validatePatch(obj(p).patch);
      if (patch.provider && !this.extensions.find(patch.provider)) throw invalid('That extension is not installed.');
      return this.setSettings(patch);
    },
    'keys.set': (p) => {
      const o = obj(p);
      const id = extensionId(o.extension);
      const apiKey = str(o.apiKey, 'apiKey', 1000).trim();
      if (!apiKey) throw invalid('The key is empty.');
      this.extensions.setKey(id, apiKey);
      return this.extensions.infos();
    },
    'models.list': (p) => this.extensions.listModels(extensionId(obj(p).extension)),
    'extensions.list': () => this.extensions.infos(),
    'extensions.addLocal': async (p) => {
      await this.extensions.addLocal(str(obj(p).path, 'path', 4096));
      return this.extensions.infos();
    },
    'extensions.remove': async (p) => {
      await this.extensions.remove(extensionId(obj(p).id));
      return this.extensions.infos();
    },
    'chat.list': () => this.chats.list(),
    'usage.summary': () => this.chats.usage(),
    'chat.get': (p) => this.chats.snapshot(chatId(obj(p).id)),
    'chat.send': (p) => {
      const o = obj(p);
      const id = chatId(o.chatId);
      const text = str(o.text, 'text', MAX_TEXT);
      const files = checkFiles(attachmentInputs(o.attachments));
      if (!text.trim() && !files.length) throw invalid('The message is empty.');
      return this.chats.send(id, text, files).then(() => ({ chatId: id }));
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
    'login.start': async (p) => {
      const url = this.extensions.signIn(extensionId(obj(p).extension));
      this.checkIdle();
      return url.finally(() => this.checkIdle());
    },
    'login.cancel': async () => {
      await this.extensions.cancelSignIn();
      return {};
    },
    logout: (p) => this.extensions.signOut(extensionId(obj(p).extension)),
    'service.status': (): ServiceStatus => ({
      protocol: PROTOCOL,
      version: this.opts.version,
      build: this.opts.build,
      pid: process.pid,
      startedAt: this.startedAt,
      clients: [...this.conns].filter((c) => c.authed).length,
      streaming: this.chats.streamingCount,
      loginActive: Boolean(this.extensions.signingIn),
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

  private checkIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.stopping) return;
    const inUse = [...this.conns].some((c) => c.authed) || this.chats.streamingCount > 0 || Boolean(this.extensions.signingIn);
    if (!inUse) this.idleTimer = setTimeout(() => void this.stop('idle'), this.idleMs);
  }
}
