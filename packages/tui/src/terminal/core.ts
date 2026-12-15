// A client for panallel-core, the program that runs and keeps terminals.
// Each connection runs `panallel-core connect`, which checks that the server
// belongs to this user and relays bytes over standard input and output.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CORE_PROTOCOL = 1;

/** A terminal as panallel-core describes it. */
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

/** What panallel-core tells a subscribed connection. */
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

/** How to run panallel-core: the program and any arguments that come before `connect`. */
export interface CoreCommand {
  file: string;
  args?: string[];
}

export class CoreError extends Error {
  constructor(
    message: string,
    /** A JSON-RPC error code, or `not-running` / `closed` / `spawn`. */
    readonly code?: number | 'not-running' | 'closed' | 'spawn',
  ) {
    super(message);
    this.name = 'CoreError';
  }
}

export const CoreErrorCode = { notFound: -32001, ended: -32002, startFailed: -32003, notWaiting: -32004 } as const;

const EXE = process.platform === 'win32' ? 'panallel-core.exe' : 'panallel-core';

/**
 * Finds panallel-core: `PANALLEL_CORE` when set, otherwise the first match on PATH.
 * Only absolute PATH entries are searched, so a copy in the current folder is never run.
 */
export function findCore(env: NodeJS.ProcessEnv = process.env): CoreCommand | undefined {
  const fromEnv = env.PANALLEL_CORE;
  if (fromEnv) return fs.existsSync(fromEnv) ? { file: path.resolve(fromEnv) } : undefined;
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const file = path.join(dir, EXE);
    try {
      const st = fs.statSync(file);
      if (st.isFile() && (process.platform === 'win32' || (st.mode & 0o111) !== 0)) return { file };
    } catch {
      // not here
    }
  }
  return undefined;
}

export function coreMissingMessage(env: NodeJS.ProcessEnv = process.env): string {
  return env.PANALLEL_CORE
    ? `panallel-core was not found at ${env.PANALLEL_CORE} (set by PANALLEL_CORE).`
    : 'Terminals need panallel-core. Install it and make sure it is on your PATH, or set PANALLEL_CORE to its path.';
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
    if (len > MAX_PAYLOAD) throw new CoreError('panallel-core sent a frame that is too large.', 'closed');
    if (buf.length - at - 5 < len) break;
    frames.push({ kind: buf[at]!, payload: buf.subarray(at + 5, at + 5 + len) });
    at += 5 + len;
  }
  return { frames, rest: buf.subarray(at) };
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

/** One `panallel-core connect` process: JSON-RPC lines, and after an attach, frames. */
class Connection {
  protected child: ChildProcessWithoutNullStreams;
  private buf: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stderr = '';
  private closeFns = new Set<() => void>();
  private framesFn: ((kind: number, payload: Buffer) => void) | undefined;
  /** Receives event notifications. */
  protected eventFn: ((params: unknown) => void) | undefined;
  /** The request whose reply is the last JSON message; frames follow it. */
  private framesId: number | undefined;
  private inFrames = false;
  private ended = false;
  /** Set once the process is gone. */
  closedError: CoreError | undefined;

  constructor(cmd: CoreCommand, start: boolean) {
    const args = [...(cmd.args ?? []), 'connect', ...(start ? [] : ['--no-start'])];
    this.child = spawn(cmd.file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: os.homedir() });
    this.child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    this.child.stderr.on('data', (chunk: Buffer) => {
      if (this.stderr.length < 2000) this.stderr += chunk.toString('utf8');
    });
    this.child.stdin.on('error', () => undefined);
    this.child.on('error', (err: NodeJS.ErrnoException) =>
      this.finish(new CoreError(err.code === 'ENOENT' ? 'panallel-core could not be started: the file was not found.' : `panallel-core could not be started (${err.code ?? 'error'}).`, 'spawn')),
    );
    this.child.on('close', (code) => {
      if (code === 3) return this.finish(new CoreError('The panallel-core server is not running.', 'not-running'));
      const why = this.stderr.trim().split('\n').pop()?.replace(/^panallel-core:\s*/, '');
      this.finish(new CoreError(why ? `panallel-core: ${why}` : 'The connection to panallel-core was closed.', 'closed'));
    });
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
    this.child.stdin.write(bytes);
  }

  /** Ends the connection: closes standard input, and stops the process if it lingers. */
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), 2000);
    timer.unref();
    this.child.once('close', () => clearTimeout(timer));
  }

  private onData(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    try {
      this.drain();
    } catch (err) {
      this.finish(err instanceof CoreError ? err : new CoreError('panallel-core sent something unreadable.', 'closed'));
      this.child.kill();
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
        if (this.buf.length > MAX_LINE) throw new CoreError('panallel-core sent a message that is too large.', 'closed');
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
    const r = await this.request<{ protocol: number }>('hello', { client: 'panallel' });
    if (r.protocol !== CORE_PROTOCOL) {
      this.close();
      throw new CoreError('This version of panallel-core does not match this app. Update both to the same release.', 'closed');
    }
  }
}

/** A connection for requests: list, start and stop terminals. */
export class CoreChannel extends Connection {
  /** Connects, starting the server first when `start` is set. */
  static async open(cmd: CoreCommand, opts: { start: boolean }): Promise<CoreChannel> {
    const ch = new CoreChannel(cmd, opts.start);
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
  /** Subscribes, without starting the server. Fails on a panallel-core too old to send events. */
  static async open(cmd: CoreCommand, onEvent: (event: CoreEvent) => void): Promise<EventStream> {
    const stream = new EventStream(cmd, false);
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

export interface AttachHandlers {
  onData: (data: Buffer) => void;
  /** The program ended; `exitCode` is null when unknown. */
  onExit: (exitCode: number | null) => void;
}

/** A live view of one terminal: its output comes in, key presses and size changes go out. */
export class Attachment extends Connection {
  info!: TerminalInfo;

  static async open(cmd: CoreCommand, id: string, size: { cols: number; rows: number }, handlers: AttachHandlers): Promise<Attachment> {
    const att = new Attachment(cmd, true);
    try {
      await att.hello();
      att.info = await att.requestThenFrames<TerminalInfo>('terminal.attach', { id, cols: size.cols, rows: size.rows }, (kind, payload) => {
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
