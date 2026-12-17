// A client for diptych-core, the program that runs and keeps terminals.
// Each connection runs `diptych-core connect`, or is carried by one shared
// `diptych-core connect --mux`; either checks that the server belongs to this
// user and relays bytes over standard input and output.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installCommand, installedCore } from './install.js';

export const CORE_PROTOCOL = 1;

/** A terminal as diptych-core describes it. */
export interface TerminalInfo {
  id: string;
  name?: string;
  argv: string[];
  cwd?: string;
  labels: Record<string, string>;
  pid?: number;
  cols: number;
  rows: number;
  status: 'running' | 'exited';
  exit_code?: number;
  title?: string;
  attached: number;
  created_at: number;
  /** What the programs in the terminal reported about themselves, parents first. */
  program_status?: ProgramStatus[];
  /** The terminal came back after a restart and runs nothing until it is resumed. */
  waiting?: boolean;
  /** What runs when the terminal is resumed. Its text is untrusted. */
  resume?: ResumeInfo;
}

/** A command to run again after a restart. */
export interface ResumeInfo {
  argv: string[];
  cwd?: string;
  /** A program in the terminal asked for it; otherwise it is what the terminal was started with. */
  reported: boolean;
}

export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error';

/** One record a program reported about itself. Its text is untrusted. */
export interface ProgramStatus {
  /** Absent for the program's main record. */
  id?: string;
  state: ProgramState;
  /** With `blocked`: what the program needs from the user. */
  kind?: 'permission' | 'question' | 'auth';
  /** With `working` or `blocked`: percent done. */
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
  /** When the record took its current state, in milliseconds since the Unix epoch. */
  since: number;
}

/** What diptych-core tells a subscribed connection. */
export type CoreEvent =
  | { event: 'terminal.started' | 'terminal.changed' | 'terminal.exited'; terminal: TerminalInfo }
  | { event: 'terminal.removed'; id: string }
  | { event: 'resync' };

export interface StartParams {
  argv?: string[];
  cwd?: string;
  cols?: number;
  rows?: number;
  name?: string;
  labels?: Record<string, string>;
}

/** How to run diptych-core: the program and any arguments that come before `connect`. */
export interface CoreCommand {
  file: string;
  args?: string[];
}

export class CoreError extends Error {
  constructor(
    message: string,
    /** A JSON-RPC error code, or `not-running` / `closed` / `spawn` / `unsupported` (no `--mux`). */
    readonly code?: number | 'not-running' | 'closed' | 'spawn' | 'unsupported',
  ) {
    super(message);
    this.name = 'CoreError';
  }
}

export const CoreErrorCode = {
  unknownMethod: -32601,
  notFound: -32001,
  ended: -32002,
  startFailed: -32003,
  notWaiting: -32004,
  notText: -32005,
  changed: -32006,
  fileFailed: -32007,
} as const;

/** A file, folder or link, as diptych-core describes it. */
export interface FileInfo {
  kind: 'file' | 'folder' | 'link' | 'other';
  size: number;
  /** Milliseconds since 1970. */
  modified?: number;
  /** Where a link points. Untrusted text. */
  target?: string;
}

/** An entry of a folder. Its name is untrusted text. */
export interface FileEntry extends FileInfo {
  name: string;
}

export interface FolderList {
  /** The folder listed, absolute. Missing from an older diptych-core. */
  path?: string;
  entries: FileEntry[];
  truncated?: boolean;
}

export interface FileReadResult {
  content: string;
  /** Bytes of the file that `content` holds. */
  read: number;
  size: number;
  modified?: number;
}

export type WatchEvent = { event: 'file.changed'; paths: string[] } | { event: 'resync' };

const EXE = process.platform === 'win32' ? 'diptych-core.exe' : 'diptych-core';

function runnable(file: string): boolean {
  try {
    const st = fs.statSync(file);
    return st.isFile() && (process.platform === 'win32' || (st.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

/**
 * Finds diptych-core: `DIPTYCH_CORE` when set, otherwise the first match on
 * PATH, otherwise where its installer puts it. Only absolute PATH entries are
 * searched, so a copy in the current folder is never run.
 */
export function findCore(env: NodeJS.ProcessEnv = process.env): CoreCommand | undefined {
  const fromEnv = env.DIPTYCH_CORE;
  if (fromEnv) return fs.existsSync(fromEnv) ? { file: path.resolve(fromEnv) } : undefined;
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const file = path.join(dir, EXE);
    if (runnable(file)) return { file };
  }
  const installed = installedCore(env);
  return runnable(installed) ? { file: installed } : undefined;
}

export function coreMissingMessage(env: NodeJS.ProcessEnv = process.env): string {
  return env.DIPTYCH_CORE
    ? `diptych-core was not found at ${env.DIPTYCH_CORE} (set by DIPTYCH_CORE).`
    : `Terminals need diptych-core. Install it with: ${installCommand()}`;
}

// Attach frames: kind u8, length u32 little-endian, payload.
export const Frame = { data: 1, resize: 2, exit: 3, detach: 4 } as const;
const MAX_PAYLOAD = 16 * 1024 * 1024;
const MAX_LINE = 16 * 1024 * 1024;

export function encodeFrame(kind: number, payload: Uint8Array = new Uint8Array()): Buffer {
  const out = Buffer.allocUnsafe(5 + payload.length);
  out[0] = kind;
  out.writeUInt32LE(payload.length, 1);
  out.set(payload, 5);
  return out;
}

export function resizePayload(cols: number, rows: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt16LE(Math.max(1, Math.min(65535, cols)), 0);
  b.writeUInt16LE(Math.max(1, Math.min(65535, rows)), 2);
  return b;
}

/** Splits a byte stream into frames. Returns the frames found and the bytes left over. */
export function parseFrames(buf: Buffer): { frames: { kind: number; payload: Buffer }[]; rest: Buffer } {
  const frames: { kind: number; payload: Buffer }[] = [];
  let at = 0;
  while (buf.length - at >= 5) {
    const len = buf.readUInt32LE(at + 1);
    if (len > MAX_PAYLOAD) throw new CoreError('diptych-core sent a frame that is too large.', 'closed');
    if (buf.length - at - 5 < len) break;
    frames.push({ kind: buf[at]!, payload: buf.subarray(at + 5, at + 5 + len) });
    at += 5 + len;
  }
  return { frames, rest: buf.subarray(at) };
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

/** Bytes to and from one server connection. */
interface Transport {
  write(bytes: Buffer): void;
  /** Ends the connection politely; it reports its close when it is gone. */
  end(): void;
  /** Ends the connection now. */
  kill(): void;
  onData(fn: (chunk: Buffer) => void): void;
  /** Called once, with the reason. */
  onClose(fn: (err: CoreError) => void): void;
}

/** How long a connection may linger after it was asked to end. */
const LINGER_MS = 2000;

/** The reason a `diptych-core` process ended, from its exit code and last line of errors. */
function exitError(code: number | null, stderr: string): CoreError {
  if (code === 3) return new CoreError('The diptych-core server is not running.', 'not-running');
  const why = stderr.trim().split('\n').pop()?.trim().replace(/^diptych-core:\s*/, '');
  return new CoreError(why ? `diptych-core: ${why}` : 'The connection to diptych-core was closed.', 'closed');
}

function spawnCore(cmd: CoreCommand, args: string[]): ChildProcessWithoutNullStreams {
  return spawn(cmd.file, [...(cmd.args ?? []), ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: os.homedir() });
}

/** A connection of its own: one `diptych-core connect` process. */
class ProcessTransport implements Transport {
  private child: ChildProcessWithoutNullStreams;
  private stderr = '';
  private dataFn: ((chunk: Buffer) => void) | undefined;
  private closeFn: ((err: CoreError) => void) | undefined;
  private closed: CoreError | undefined;
  private ended = false;

  constructor(cmd: CoreCommand, start: boolean) {
    this.child = spawnCore(cmd, ['connect', ...(start ? [] : ['--no-start'])]);
    this.child.stdout.on('data', (chunk: Buffer) => this.dataFn?.(chunk));
    this.child.stderr.on('data', (chunk: Buffer) => {
      if (this.stderr.length < 2000) this.stderr += chunk.toString('utf8');
    });
    this.child.stdin.on('error', () => undefined);
    this.child.on('error', (err: NodeJS.ErrnoException) =>
      this.finish(new CoreError(err.code === 'ENOENT' ? 'diptych-core could not be started: the file was not found.' : `diptych-core could not be started (${err.code ?? 'error'}).`, 'spawn')),
    );
    this.child.on('close', (code) => this.finish(exitError(code, this.stderr)));
  }

  write(bytes: Buffer): void {
    if (!this.closed && !this.ended) this.child.stdin.write(bytes);
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), LINGER_MS);
    timer.unref();
    this.child.once('close', () => clearTimeout(timer));
  }

  kill(): void {
    this.child.kill();
  }

  onData(fn: (chunk: Buffer) => void): void {
    this.dataFn = fn;
  }

  onClose(fn: (err: CoreError) => void): void {
    if (this.closed) queueMicrotask(() => fn(this.closed!));
    else this.closeFn = fn;
  }

  private finish(err: CoreError): void {
    if (this.closed) return;
    this.closed = err;
    this.closeFn?.(err);
  }
}

// Frames of `connect --mux`: kind u8, stream u32 little-endian, length u32 little-endian, payload.
export const MuxFrame = { open: 1, data: 2, close: 3 } as const;
const MUX_HEADER = 9;
/** The largest payload diptych-core accepts in one frame; longer writes are split. */
const MUX_CHUNK = 64 * 1024;

export function encodeMuxFrame(kind: number, stream: number, payload: Uint8Array = new Uint8Array()): Buffer {
  const out = Buffer.allocUnsafe(MUX_HEADER + payload.length);
  out[0] = kind;
  out.writeUInt32LE(stream, 1);
  out.writeUInt32LE(payload.length, 5);
  out.set(payload, MUX_HEADER);
  return out;
}

/** Splits a byte stream into mux frames. Returns the frames found and the bytes left over. */
export function parseMuxFrames(buf: Buffer): { frames: { kind: number; stream: number; payload: Buffer }[]; rest: Buffer } {
  const frames: { kind: number; stream: number; payload: Buffer }[] = [];
  let at = 0;
  while (buf.length - at >= MUX_HEADER) {
    const len = buf.readUInt32LE(at + 5);
    if (len > MAX_PAYLOAD) throw new CoreError('diptych-core sent a frame that is too large.', 'closed');
    if (buf.length - at - MUX_HEADER < len) break;
    frames.push({ kind: buf[at]!, stream: buf.readUInt32LE(at + 1), payload: buf.subarray(at + MUX_HEADER, at + MUX_HEADER + len) });
    at += MUX_HEADER + len;
  }
  return { frames, rest: buf.subarray(at) };
}

/**
 * One `diptych-core connect --mux` process that carries many connections at
 * once. For a machine, that is one SSH connection for all of them.
 */
export class Mux {
  private child: ChildProcessWithoutNullStreams;
  private buf: Buffer = Buffer.alloc(0);
  private stderr = '';
  private nextStream = 1;
  private streams = new Map<number, MuxStream>();
  private closeFns = new Set<() => void>();
  private ended = false;
  /** Set once the process is gone. */
  closedError: CoreError | undefined;

  constructor(readonly cmd: CoreCommand) {
    this.child = spawnCore(cmd, ['connect', '--mux']);
    this.child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    this.child.stderr.on('data', (chunk: Buffer) => {
      if (this.stderr.length < 2000) this.stderr += chunk.toString('utf8');
    });
    this.child.stdin.on('error', () => undefined);
    this.child.on('error', (err: NodeJS.ErrnoException) =>
      this.finish(new CoreError(err.code === 'ENOENT' ? 'diptych-core could not be started: the file was not found.' : `diptych-core could not be started (${err.code ?? 'error'}).`, 'spawn')),
    );
    this.child.on('close', (code) => {
      // A diptych-core from before `--mux` does not know the option.
      if (code === 2 && this.stderr.includes('--mux')) return this.finish(new CoreError('This diptych-core cannot carry several connections at once.', 'unsupported'));
      this.finish(exitError(code, this.stderr));
    });
  }

  get open(): boolean {
    return !this.closedError && !this.ended;
  }

  /** Called once the process is gone. */
  onClose(fn: () => void): () => void {
    if (this.closedError) queueMicrotask(fn);
    else this.closeFns.add(fn);
    return () => this.closeFns.delete(fn);
  }

  /** A new connection to the server; `start` starts the server when it is not running. */
  stream(start: boolean): Transport {
    const id = this.nextStream++;
    const stream = new MuxStream(this, id);
    if (!this.open) {
      stream.closed(this.closedError ?? new CoreError('The connection to diptych-core was closed.', 'closed'));
      return stream;
    }
    this.streams.set(id, stream);
    this.send(encodeMuxFrame(MuxFrame.open, id, Buffer.from(JSON.stringify({ start }))));
    return stream;
  }

  /** @internal */
  send(bytes: Buffer): void {
    if (this.open) this.child.stdin.write(bytes);
  }

  /** @internal */
  forget(id: number): void {
    this.streams.delete(id);
  }

  /** Ends every connection and the process. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), LINGER_MS);
    timer.unref();
    this.child.once('close', () => clearTimeout(timer));
  }

  private onData(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let frames;
    try {
      ({ frames, rest: this.buf } = parseMuxFrames(this.buf));
    } catch (err) {
      this.finish(err as CoreError);
      this.child.kill();
      return;
    }
    for (const f of frames) {
      const stream = this.streams.get(f.stream);
      if (!stream) continue;
      if (f.kind === MuxFrame.data) stream.data(f.payload);
      else if (f.kind === MuxFrame.close) {
        this.streams.delete(f.stream);
        stream.closed(closeError(f.payload));
      }
    }
  }

  private finish(err: CoreError): void {
    if (this.closedError) return;
    this.closedError = err;
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const s of streams) s.closed(err);
    for (const fn of this.closeFns) fn();
    this.closeFns.clear();
  }
}

/** Why diptych-core closed a stream, from its CLOSE frame. */
function closeError(payload: Buffer): CoreError {
  let reason: { error?: unknown; message?: unknown } = {};
  try {
    if (payload.length) reason = JSON.parse(payload.toString('utf8'));
  } catch {
    // no reason given
  }
  if (reason.error === 'not-running') return new CoreError('The diptych-core server is not running.', 'not-running');
  if (typeof reason.message === 'string' && reason.message) return new CoreError(`diptych-core: ${reason.message}`, 'closed');
  return new CoreError('The connection to diptych-core was closed.', 'closed');
}

/** One connection carried by a Mux. */
class MuxStream implements Transport {
  private dataFn: ((chunk: Buffer) => void) | undefined;
  private closeFn: ((err: CoreError) => void) | undefined;
  private done: CoreError | undefined;
  private ended = false;

  constructor(
    private readonly mux: Mux,
    private readonly id: number,
  ) {}

  write(bytes: Buffer): void {
    if (this.done || this.ended) return;
    for (let at = 0; at < bytes.length; at += MUX_CHUNK) this.mux.send(encodeMuxFrame(MuxFrame.data, this.id, bytes.subarray(at, at + MUX_CHUNK)));
  }

  end(): void {
    if (this.done || this.ended) return;
    this.ended = true;
    this.mux.send(encodeMuxFrame(MuxFrame.close, this.id));
    // diptych-core closes it back; don't wait for that forever.
    const timer = setTimeout(() => this.kill(), LINGER_MS);
    timer.unref();
  }

  kill(): void {
    if (this.done) return;
    if (!this.ended) this.mux.send(encodeMuxFrame(MuxFrame.close, this.id));
    this.ended = true;
    this.mux.forget(this.id);
    this.closed(new CoreError('The connection to diptych-core was closed.', 'closed'));
  }

  onData(fn: (chunk: Buffer) => void): void {
    this.dataFn = fn;
  }

  onClose(fn: (err: CoreError) => void): void {
    if (this.done) queueMicrotask(() => fn(this.done!));
    else this.closeFn = fn;
  }

  /** @internal */
  data(chunk: Buffer): void {
    if (!this.done) this.dataFn?.(chunk);
  }

  /** @internal */
  closed(err: CoreError): void {
    if (this.done) return;
    this.done = err;
    this.closeFn?.(err);
  }
}

/** Where connections go: a process of their own each, or a shared Mux. */
export type CoreTarget = CoreCommand | Mux;

function openTransport(target: CoreTarget, start: boolean): Transport {
  return target instanceof Mux ? target.stream(start) : new ProcessTransport(target, start);
}

/** One connection to the server: JSON-RPC lines, and after an attach, frames. */
class Connection {
  private transport: Transport;
  private buf: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private closeFns = new Set<() => void>();
  private framesFn: ((kind: number, payload: Buffer) => void) | undefined;
  /** Receives event notifications. */
  protected eventFn: ((params: unknown) => void) | undefined;
  /** The request whose reply is the last JSON message; frames follow it. */
  private framesId: number | undefined;
  private inFrames = false;
  private ended = false;
  /** Set once the connection is gone. */
  closedError: CoreError | undefined;

  constructor(target: CoreTarget, start: boolean) {
    this.transport = openTransport(target, start);
    this.transport.onData((chunk) => this.onData(chunk));
    this.transport.onClose((err) => this.finish(err));
  }

  get open(): boolean {
    return !this.closedError;
  }

  onClose(fn: () => void): () => void {
    if (this.closedError) queueMicrotask(fn);
    else this.closeFns.add(fn);
    return () => this.closeFns.delete(fn);
  }

  request<T = any>(method: string, params: object = {}): Promise<T> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'));
    });
  }

  /** Sends a request whose reply switches the connection to frames, which go to `onFrame`. */
  protected requestThenFrames<T>(method: string, params: object, onFrame: (kind: number, payload: Buffer) => void): Promise<T> {
    this.framesFn = onFrame;
    const reply = this.request<T>(method, params);
    this.framesId = this.nextId - 1;
    return reply;
  }

  protected send(bytes: Buffer): void {
    if (this.closedError || this.ended) return;
    this.transport.write(bytes);
  }

  /** Ends the connection, and cuts it if it lingers. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.transport.end();
  }

  private onData(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    try {
      this.drain();
    } catch (err) {
      this.finish(err instanceof CoreError ? err : new CoreError('diptych-core sent something unreadable.', 'closed'));
      this.transport.kill();
    }
  }

  private drain(): void {
    while (this.buf.length) {
      if (this.inFrames) {
        const { frames, rest } = parseFrames(this.buf);
        this.buf = rest;
        for (const f of frames) this.framesFn?.(f.kind, f.payload);
        return;
      }
      const nl = this.buf.indexOf(0x0a);
      if (nl < 0) {
        if (this.buf.length > MAX_LINE) throw new CoreError('diptych-core sent a message that is too large.', 'closed');
        return;
      }
      const line = this.buf.subarray(0, nl).toString('utf8');
      this.buf = this.buf.subarray(nl + 1);
      if (line.trim()) this.onMessage(JSON.parse(line));
    }
  }

  private onMessage(msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } }): void {
    if (msg.method === 'event') return this.eventFn?.(msg.params);
    if (typeof msg.id !== 'number') return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error) {
      p.reject(new CoreError(msg.error.message, msg.error.code));
      return;
    }
    if (msg.id === this.framesId) this.inFrames = true;
    p.resolve(msg.result);
  }

  private finish(err: CoreError): void {
    if (this.closedError) return;
    this.closedError = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    for (const fn of this.closeFns) fn();
    this.closeFns.clear();
  }

  protected async hello(): Promise<void> {
    const r = await this.request<{ protocol: number }>('hello', { client: 'diptych' });
    if (r.protocol !== CORE_PROTOCOL) {
      this.close();
      throw new CoreError('This version of diptych-core does not match this app. Update both to the same release.', 'closed');
    }
  }
}

/** A connection for requests: list, start and stop terminals. */
export class CoreChannel extends Connection {
  /** Connects, starting the server first when `start` is set. */
  static async open(target: CoreTarget, opts: { start: boolean }): Promise<CoreChannel> {
    const ch = new CoreChannel(target, opts.start);
    try {
      await ch.hello();
    } catch (err) {
      ch.close();
      throw err;
    }
    return ch;
  }

  async list(): Promise<TerminalInfo[]> {
    return (await this.request<{ terminals: TerminalInfo[] }>('terminal.list')).terminals;
  }

  start(params: StartParams): Promise<TerminalInfo> {
    return this.request<TerminalInfo>('terminal.start', params);
  }

  kill(id: string): Promise<void> {
    return this.request('terminal.kill', { id });
  }

  /** Runs a waiting terminal's program again, or the user's shell in its folder. */
  resume(id: string, shell: boolean): Promise<TerminalInfo> {
    return this.request<TerminalInfo>('terminal.resume', shell ? { id, shell } : { id });
  }
}

/** A connection that hears about terminals as they start, change, end and go away. */
export class EventStream extends Connection {
  /** Subscribes, without starting the server. Fails on a diptych-core too old to send events. */
  static async open(target: CoreTarget, onEvent: (event: CoreEvent) => void): Promise<EventStream> {
    const stream = new EventStream(target, false);
    try {
      await stream.hello();
      stream.eventFn = (params) => {
        const e = params as CoreEvent | undefined;
        if (e && typeof e.event === 'string') onEvent(e);
      };
      await stream.request('events.subscribe');
    } catch (err) {
      stream.close();
      throw err;
    }
    return stream;
  }
}

/** A connection that hears about changes to files and folders. */
export class WatchStream extends Connection {
  /**
   * Starts watching, without starting the server. Resolves once watching has
   * begun, with the watched paths made absolute.
   */
  static async open(target: CoreTarget, paths: string[], onEvent: (event: WatchEvent) => void): Promise<{ stream: WatchStream; paths: string[] }> {
    const stream = new WatchStream(target, false);
    try {
      await stream.hello();
      stream.eventFn = (params) => {
        const e = params as WatchEvent | undefined;
        if (e && typeof e.event === 'string') onEvent(e);
      };
      const r = await stream.request<{ paths: string[] }>('file.watch', { paths });
      return { stream, paths: r.paths };
    } catch (err) {
      stream.close();
      throw err;
    }
  }
}

export interface AttachHandlers {
  onData: (data: Buffer) => void;
  /** The program ended; `exitCode` is null when unknown. */
  onExit: (exitCode: number | null) => void;
}

/** A live view of one terminal: its output comes in, key presses and size changes go out. */
export class Attachment extends Connection {
  info!: TerminalInfo;

  /**
   * `history`: lines of scrollback to have drawn above the screen first, at most.
   * A diptych-core without the `history` feature sends the screen alone.
   */
  static async open(
    target: CoreTarget,
    id: string,
    size: { cols: number; rows: number },
    handlers: AttachHandlers,
    opts: { history?: number } = {},
  ): Promise<Attachment> {
    const att = new Attachment(target, true);
    const params: Record<string, unknown> = { id, cols: size.cols, rows: size.rows };
    if (opts.history) params.history = opts.history;
    try {
      await att.hello();
      att.info = await att.requestThenFrames<TerminalInfo>('terminal.attach', params, (kind, payload) => {
        if (kind === Frame.data) handlers.onData(payload);
        else if (kind === Frame.exit) {
          let code: number | null = null;
          try {
            const v = JSON.parse(payload.toString('utf8')).exit_code;
            if (typeof v === 'number') code = v;
          } catch {
            // unknown code
          }
          handlers.onExit(code);
        }
      });
    } catch (err) {
      att.close();
      throw err;
    }
    return att;
  }

  write(data: string | Uint8Array): void {
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    if (bytes.length) this.send(encodeFrame(Frame.data, bytes));
  }

  resize(cols: number, rows: number): void {
    this.send(encodeFrame(Frame.resize, resizePayload(cols, rows)));
  }

  detach(): void {
    this.send(encodeFrame(Frame.detach));
    this.close();
  }
}
