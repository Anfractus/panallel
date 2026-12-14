import net from 'node:net';
import path from 'node:path';
import { paths, serviceEndpoint } from './paths.js';
import { PROTOCOL, type EventName, type Events, type HelloResult, type Method, type Methods } from './rpc.js';
import { LineSplitter, newNonce, proof, readToken, sameProof } from './wire.js';

export class ServiceError extends Error {
  constructor(
    message: string,
    public code: number | string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

/** True if the error means no service is listening (so one can be started). */
export function isNotRunning(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  return code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'not_running';
}

export interface ConnectOptions {
  /** Which app is connecting, e.g. "tui". */
  client: string;
  version: string;
  /** Data folder; defaults to the user's Panallel folder. */
  root?: string;
  timeoutMs?: number;
}

function openSocket(endpoint: string, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new ServiceError('The Panallel service did not answer.', 'timeout'));
    }, timeoutMs);
    const onError = (err: Error) => {
      clearTimeout(timer);
      reject(err);
    };
    socket.once('error', onError);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.off('error', onError);
      resolve(socket);
    });
  });
}

type EventFn = (method: EventName, params: unknown) => void;

/** A connection to the chat service. */
export class ServiceClient {
  info!: HelloResult;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private eventFns = new Set<EventFn>();
  private closeFns = new Set<() => void>();
  private isClosed = false;
  /** Settles when the connection has closed. */
  readonly closed: Promise<void>;

  private constructor(private socket: net.Socket) {
    let markClosed!: () => void;
    this.closed = new Promise((r) => (markClosed = r));
    const lines = new LineSplitter(
      (line) => this.receive(line),
      () => socket.destroy(),
    );
    socket.on('data', (chunk) => lines.push(chunk));
    socket.on('error', () => undefined); // 'close' follows
    socket.on('close', () => {
      this.isClosed = true;
      const err = new ServiceError('Lost the connection to the Panallel service.', 'closed');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      for (const fn of this.closeFns) fn();
      markClosed();
    });
  }

  /** Connects and checks that the other side is the real service. */
  static async connect(opts: ConnectOptions): Promise<ServiceClient> {
    const root = path.resolve(opts.root ?? paths.root);
    const token = readToken(path.join(root, 'service-token'));
    if (!token) throw new ServiceError('The Panallel service is not running.', 'not_running');
    const timeoutMs = opts.timeoutMs ?? 5000;
    const socket = await openSocket(serviceEndpoint(root), timeoutMs);
    const client = new ServiceClient(socket);
    const timer = setTimeout(() => socket.destroy(), timeoutMs);
    try {
      const mine = newNonce();
      const hello = await client.call('hello', { protocol: PROTOCOL, client: opts.client, version: opts.version, nonce: mine });
      // Check the service before telling it anything else.
      if (!sameProof(hello.proof, proof(token, 'service', mine, hello.nonce))) {
        throw new ServiceError('The Panallel service could not prove who it is, so the connection was closed.', 'untrusted');
      }
      await client.call('auth', { proof: proof(token, 'app', hello.nonce, mine) });
      client.info = hello;
      return client;
    } catch (err) {
      client.close();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  get isOpen(): boolean {
    return !this.isClosed;
  }

  call<M extends Method>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    if (this.isClosed) return Promise.reject(new ServiceError('Not connected to the Panallel service.', 'closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  /** Calls `fn` for every event. Returns a function that stops it. */
  onEvent(fn: EventFn): () => void {
    this.eventFns.add(fn);
    return () => this.eventFns.delete(fn);
  }

  on<E extends EventName>(event: E, fn: (params: Events[E]) => void): () => void {
    return this.onEvent((m, p) => {
      if (m === event) fn(p as Events[E]);
    });
  }

  onClose(fn: () => void): () => void {
    this.closeFns.add(fn);
    return () => this.closeFns.delete(fn);
  }

  close(): void {
    this.socket.end();
    this.socket.destroy();
  }

  private receive(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      this.socket.destroy();
      return;
    }
    if (msg && typeof msg.id === 'number' && ('result' in msg || 'error' in msg)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new ServiceError(String(msg.error.message ?? 'The Panallel service returned an error.'), msg.error.code ?? 'error'));
      else p.resolve(msg.result);
      return;
    }
    if (msg && typeof msg.method === 'string' && msg.id === undefined) {
      for (const fn of this.eventFns) fn(msg.method as EventName, msg.params);
    }
  }
}

export interface StartOptions extends ConnectOptions {
  /** Starts the service in the background. */
  start: () => void;
  /** How long to wait for a started service. */
  startTimeoutMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Connects to the service, starting it first if it is not running. */
export async function connectOrStart(opts: StartOptions): Promise<ServiceClient> {
  try {
    return await ServiceClient.connect(opts);
  } catch (err) {
    if (!isNotRunning(err)) throw err;
  }
  opts.start();
  const deadline = Date.now() + (opts.startTimeoutMs ?? 15000);
  for (;;) {
    await sleep(100);
    try {
      return await ServiceClient.connect(opts);
    } catch (err) {
      if (!isNotRunning(err)) throw err;
      if (Date.now() > deadline) {
        const log = path.join(opts.root ?? paths.root, 'service.log');
        throw new ServiceError(`The Panallel service did not start. Details may be in ${log}.`, 'start_failed');
      }
    }
  }
}
