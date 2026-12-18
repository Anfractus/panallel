// The way to the chat service. Chats live in the service, so they keep going
// when the window closes; this only relays. The main window may call only
// the methods in checks.ts; the main process itself may call any.
import { ServiceLink, openService, type AppInfo } from '@diptych/client/service.js';
import type { Events, Method, Methods } from '@diptych/protocol/rpc.js';
import { CHAT_EVENTS, type ChatEvent } from '../shared/api.js';
import { chatMethod, chatParams } from './checks.js';

export interface ChatHandlers {
  event: (e: ChatEvent) => void;
  status: (status: 'lost' | 'back') => void;
  /** How a ChatGPT sign-in ended. */
  login?: (r: Events['login.finished']) => void;
}

export class ChatBridge {
  private link: Promise<ServiceLink> | null = null;
  private disposed = false;

  constructor(
    private readonly app: AppInfo,
    private readonly on: ChatHandlers,
  ) {}

  /** Connects, starting the service if needed. A failed try is tried again on the next call. */
  connect(): Promise<ServiceLink> {
    if (this.link) return this.link;
    const attempt = openService(this.app).then((client) => {
      const link = new ServiceLink(client, this.app);
      if (this.disposed) {
        link.dispose();
        throw new Error('The app is closing.');
      }
      for (const event of CHAT_EVENTS) link.on(event, (params) => this.on.event({ event, params } as ChatEvent));
      link.on('login.finished', (r) => this.on.login?.(r));
      link.onStatus((status) => this.on.status(status));
      return link;
    });
    attempt.catch(() => {
      if (this.link === attempt) this.link = null;
    });
    this.link = attempt;
    return attempt;
  }

  /** A request from the main window: only the methods it may ask for. */
  async call(method: unknown, params: unknown): Promise<unknown> {
    const m = chatMethod(method);
    const p = chatParams(m, params);
    return this.request(m, p as never);
  }

  /** A request from the main process itself. */
  async request<M extends Method>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    let link: ServiceLink;
    try {
      link = await this.connect();
    } catch (err) {
      throw new Error(`Could not connect to the Diptych service: ${(err as Error).message}`);
    }
    return link.call(method, params);
  }

  dispose(): void {
    this.disposed = true;
    this.link?.then((l) => l.dispose(), () => undefined);
  }
}
