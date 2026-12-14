import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  PROTOCOL,
  ServiceClient,
  ServiceError,
  connectOrStart,
  isNotRunning,
  serviceBuildId,
  type EventName,
  type Events,
  type Method,
  type Methods,
} from '@panallel/protocol';

export const VERSION = (JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const CLIENT = { client: 'tui', version: VERSION };

function serviceMain(): string {
  return fileURLToPath(import.meta.resolve('@panallel/host/main'));
}

/** Starts the chat service in the background, detached from this terminal. */
function startService(): void {
  const child = spawn(process.execPath, [serviceMain()], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    // Don't keep the folder the app was started in busy.
    cwd: os.homedir(),
  });
  child.unref();
}

/** Ids for new chats; the service creates the chat when the first message arrives. */
export function newChatId(): string {
  return `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

/**
 * Connects to the chat service, starting it if needed. A service started from older
 * files is restarted when nothing is running in it, so updates take effect.
 */
export async function openService(): Promise<ServiceClient> {
  let client = await connectOrStart({ ...CLIENT, start: startService });
  const outdated = client.info.protocol !== PROTOCOL || client.info.build !== serviceBuildId(serviceMain());
  if (!outdated) return client;
  const status = await client.call('service.status', {}).catch(() => undefined);
  if (status && status.streaming === 0 && !status.loginActive) {
    await client.call('service.stop', {}).catch(() => undefined);
    await client.closed;
    client = await connectOrStart({ ...CLIENT, start: startService });
  }
  if (client.info.protocol !== PROTOCOL) {
    client.close();
    throw new ServiceError(
      'An older Panallel service is still busy writing a reply. Try again when it is done, or stop it with: panallel service stop',
      'protocol',
    );
  }
  return client;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The app's link to the service. Keeps event subscriptions across reconnects and
 * reconnects on its own (starting the service again if it is gone).
 */
export class ServiceLink {
  private client: ServiceClient | undefined;
  private handlers = new Map<EventName, Set<(params: any) => void>>();
  private statusFns = new Set<(status: 'lost' | 'back') => void>();
  private disposed = false;

  constructor(client: ServiceClient) {
    this.attach(client);
  }

  get connected(): boolean {
    return Boolean(this.client?.isOpen);
  }

  call<M extends Method>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    if (!this.client) return Promise.reject(new ServiceError('Not connected to the Panallel service. Reconnecting…', 'closed'));
    return this.client.call(method, params);
  }

  on<E extends EventName>(event: E, fn: (params: Events[E]) => void): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  onStatus(fn: (status: 'lost' | 'back') => void): () => void {
    this.statusFns.add(fn);
    return () => this.statusFns.delete(fn);
  }

  dispose(): void {
    this.disposed = true;
    this.client?.close();
  }

  private attach(client: ServiceClient): void {
    this.client = client;
    client.onEvent((method, params) => {
      for (const fn of this.handlers.get(method) ?? []) fn(params);
    });
    client.onClose(() => {
      if (this.client !== client) return;
      this.client = undefined;
      if (this.disposed) return;
      for (const fn of this.statusFns) fn('lost');
      void this.reconnect();
    });
  }

  private async reconnect(): Promise<void> {
    for (let delay = 250; !this.disposed; delay = Math.min(delay * 2, 5000)) {
      await sleep(delay);
      try {
        const client = await openService();
        if (this.disposed) {
          client.close();
          return;
        }
        this.attach(client);
        for (const fn of this.statusFns) fn('back');
        return;
      } catch {
        // try again
      }
    }
  }
}

/** `panallel service <status|start|stop>`: manage the background service. */
export async function serviceCommand(args: string[]): Promise<number> {
  const cmd = args[0] ?? 'status';
  if (cmd === 'start') {
    const client = await openService();
    console.log(`The Panallel service is running (process ${client.info.pid}, version ${client.info.version}).`);
    client.close();
    return 0;
  }
  if (cmd !== 'status' && cmd !== 'stop') {
    console.error('Usage: panallel service status | start | stop');
    return 2;
  }
  let client: ServiceClient;
  try {
    client = await ServiceClient.connect(CLIENT);
  } catch (err) {
    if (!isNotRunning(err)) throw err;
    console.log('The Panallel service is not running.');
    return cmd === 'stop' ? 0 : 1;
  }
  if (cmd === 'stop') {
    await client.call('service.stop', {});
    await client.closed;
    console.log('The Panallel service has stopped.');
    return 0;
  }
  const s = await client.call('service.status', {});
  client.close();
  const replies = s.streaming === 1 ? '1 reply' : `${s.streaming} replies`;
  const apps = s.clients - 1 === 1 ? '1 app' : `${s.clients - 1} apps`;
  console.log(`The Panallel service is running (process ${s.pid}, version ${s.version}).`);
  console.log(`Running since ${s.startedAt}; ${apps} connected, ${replies} being written.`);
  return 0;
}
