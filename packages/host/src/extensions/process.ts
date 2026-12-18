// One extension running: a process that may read only its own folder, spoken
// to with JSON-RPC over its stdin and stdout.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { EXTENSION_PROTOCOL, LineSplitter, type ExtensionManifest, type ExtensionMethods, type ServiceNotices } from '@diptych/protocol';
import { ProviderError } from '../core/types.js';
import { log } from '../service/log.js';
import { cleanLine } from './clean.js';

/** How long a request may take, unless it says otherwise. */
const REQUEST_MS = 60_000;

/**
 * The sandbox: read only the extension's folder; no writing, programs, workers,
 * native add-ons or WASI. Node 22.13 and later, and the Node inside the desktop app.
 */
export function sandboxFlags(dir: string): string[] {
  const flags = process.allowedNodeEnvironmentFlags;
  if (!flags.has('--permission')) throw new ProviderError('Extensions need Node.js 22.13 or newer. Update Node.js and open Diptych again.', 'old_node');
  const out = ['--permission', `--allow-fs-read=${dir}`];
  // Newer Node versions close the network too; an extension needs it to reach its models.
  if (flags.has('--allow-net')) out.push('--allow-net');
  return out;
}

/** Names from the environment an extension gets: enough to reach the network, and the settings its manifest asks for. */
const PASSED = ['systemroot', 'windir', 'systemdrive', 'http_proxy', 'https_proxy', 'no_proxy', 'node_use_env_proxy'];

/**
 * The environment an extension runs with. Keys and tokens in the person's own
 * environment never reach it. (On Windows the system adds the few names every
 * program needs, such as PATH, TEMP and USERPROFILE.)
 */
export function extensionEnv(manifest: ExtensionManifest): NodeJS.ProcessEnv {
  const keep = new Set([...PASSED, ...(manifest.env ?? []).map((n) => n.toLowerCase())]);
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && keep.has(k.toLowerCase())) env[k] = v;
  // Inside the desktop app, its own program runs the extension as Node.
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

type Method = keyof ExtensionMethods;

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer?: NodeJS.Timeout;
}

export interface ProcessHooks {
  version: string;
  /** A notice from the extension. */
  notice(method: string, params: unknown): void;
  /** The process ended; requests in flight have failed. */
  exited(): void;
}

export class ExtensionProcess {
  private child?: ChildProcess;
  private ready?: Promise<void>;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private stopping = false;
  /** When it last had something to do. */
  lastUsed = Date.now();

  constructor(
    readonly manifest: ExtensionManifest,
    readonly dir: string,
    private hooks: ProcessHooks,
  ) {}

  get running(): boolean {
    return Boolean(this.child);
  }

  /** Requests still waiting for an answer. */
  get busy(): boolean {
    return this.pending.size > 0;
  }

  async request<M extends Method>(method: M, params: ExtensionMethods[M]['params'], opts: { timeoutMs?: number } = {}): Promise<ExtensionMethods[M]['result']> {
    this.ready ??= this.launch();
    await this.ready;
    return this.call(method, params, opts.timeoutMs ?? REQUEST_MS) as Promise<ExtensionMethods[M]['result']>;
  }

  notify<N extends keyof ServiceNotices>(method: N, params: ServiceNotices[N]): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  /** Ends the process and waits until it has. */
  stop(): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    this.stopping = true;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 3000);
      child.once('exit', done);
      child.kill();
    });
  }

  private launch(): Promise<void> {
    const name = this.manifest.name;
    return new Promise<void>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(process.execPath, [...sandboxFlags(this.dir), path.join(this.dir, this.manifest.main)], {
          cwd: this.dir,
          env: extensionEnv(this.manifest),
          // What it writes to stderr is never read or kept: it could hold anything.
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
        });
      } catch (err) {
        this.ready = undefined;
        reject(err instanceof ProviderError ? err : new ProviderError(`${name} could not start.`, 'extension_failed'));
        return;
      }
      this.child = child;
      this.stopping = false;
      const lines = new LineSplitter(
        (line) => this.receive(line),
        () => this.fault('sent a message that is too long'),
      );
      child.stdout!.on('data', (chunk) => lines.push(chunk));
      child.stdin!.on('error', () => undefined); // 'exit' follows
      child.on('error', () => undefined);
      child.on('exit', (code) => this.exited(child, code));
      this.call('initialize', { protocol: EXTENSION_PROTOCOL, host: { name: 'diptych', version: this.hooks.version } }, 15_000).then(
        (res) => {
          if ((res as { protocol?: unknown })?.protocol === EXTENSION_PROTOCOL) resolve();
          else {
            reject(new ProviderError(`${name} was made for another version of Diptych. Update it in Extensions.`, 'extension_protocol'));
            void this.stop();
          }
        },
        (err: Error) => {
          reject(err);
          void this.stop();
        },
      );
    }).catch((err) => {
      this.ready = undefined;
      throw err;
    });
  }

  private write(msg: unknown): void {
    const child = this.child;
    if (!child?.stdin?.writable) return;
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  private call(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (!this.child) return Promise.reject(new ProviderError(`${this.manifest.name} is not running.`, 'extension_exited'));
    this.lastUsed = Date.now();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry: Pending = { resolve, reject };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new ProviderError(`${this.manifest.name} did not answer in time.`, 'timeout'));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private receive(line: string): void {
    // After a fault nothing more it says counts, not even an answer that came with the fault.
    if (this.stopping) return;
    this.lastUsed = Date.now();
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      this.fault('wrote something that is not a message');
      return;
    }
    if (msg?.jsonrpc !== '2.0') return this.fault('wrote something that is not a message');
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(this.failure(msg.error));
      else p.resolve(msg.result);
      return;
    }
    if (typeof msg.method === 'string' && msg.id === undefined) this.hooks.notice(msg.method, msg.params);
  }

  /** The extension's own words for a failure, made safe to show. */
  private failure(error: any): ProviderError {
    if (error?.code === -32601) return new ProviderError(`${this.manifest.name} cannot do that.`, 'unsupported');
    const message = cleanLine(typeof error?.message === 'string' ? error.message : '', 1000) || `${this.manifest.name} could not do that.`;
    const code = typeof error?.data?.code === 'string' ? cleanLine(error.data.code, 100) : undefined;
    return new ProviderError(message, code);
  }

  private fault(what: string): void {
    log(`extension ${this.manifest.id} ${what}`);
    void this.stop();
  }

  private exited(child: ChildProcess, code: number | null): void {
    if (this.child !== child) return;
    if (!this.stopping) log(`extension ${this.manifest.id} exited code=${code}`);
    this.child = undefined;
    this.ready = undefined;
    const failed = [...this.pending.values()];
    this.pending.clear();
    for (const p of failed) {
      clearTimeout(p.timer);
      p.reject(new ProviderError(`${this.manifest.name} stopped unexpectedly. Try again.`, 'extension_exited'));
    }
    this.hooks.exited();
  }
}
