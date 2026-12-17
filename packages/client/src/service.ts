// How an app reaches the chat service: connecting, starting it when it is not
// running, and staying connected.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  PROTOCOL,
  ServiceClient,
  ServiceError,
  connectOrStart,
  serviceBuildId,
  type EventName,
  type Events,
  type Method,
  type Methods,
} from '@diptych/protocol';

/** Which app connects, as the service is told: "tui", "desktop". */
export interface AppInfo {
  client: string;
  version: string;
}

let ownServiceMain: string | undefined;

/**
 * Names the service's program when the app carries its own copy, as a
 * packaged desktop app does; otherwise it is found among the installed packages.
 */
export function setServiceMain(file: string): void {
  ownServiceMain = file;
}

function serviceMain(): string {
  return ownServiceMain ?? fileURLToPath(import.meta.resolve('@diptych/host/main'));
}

/** Starts the chat service in the background, detached from this app. */
function startService(): void {
  // In the desktop app this program is Electron, which runs a script as Node when asked to.
  const env = process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
  const child = spawn(process.execPath, [serviceMain()], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    // Don't keep the folder the app was started in busy.
    cwd: os.homedir(),
    env,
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
export async function openService(app: AppInfo): Promise<ServiceClient> {
  let client = await connectOrStart({ ...app, start: startService });
  const outdated = client.info.protocol !== PROTOCOL || client.info.build !== serviceBuildId(serviceMain());
  if (!outdated) return client;
  const status = await client.call('service.status', {}).catch(() => undefined);
  if (status && status.streaming === 0 && !status.loginActive) {
    await client.call('service.stop', {}).catch(() => undefined);
    await client.closed;
    client = await connectOrStart({ ...app, start: startService });
  }
  if (client.info.protocol !== PROTOCOL) {
    client.close();
    throw new ServiceError(
      'An older Diptych service is still busy writing a reply. Try again when it is done, or stop it with: diptych service stop',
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

  constructor(
    client: ServiceClient,
    private readonly app: AppInfo,
  ) {
    this.attach(client);
  }

  get connected(): boolean {
    return Boolean(this.client?.isOpen);
  }

  call<M extends Method>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    if (!this.client) return Promise.reject(new ServiceError('Not connected to the Diptych service. Reconnecting…', 'closed'));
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
        const client = await openService(this.app);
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
