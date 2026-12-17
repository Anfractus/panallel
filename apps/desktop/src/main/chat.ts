// The window's way to the chat service. Chats live in the service, so they
// keep going when the window closes; this only relays.
import { ServiceLink, openService, type AppInfo } from '@diptych/client/service.js';
import { CHAT_EVENTS, type ChatEvent } from '../shared/api.js';
import { chatMethod, plainObject } from './checks.js';

export interface ChatHandlers {
  event: (e: ChatEvent) => void;
  status: (status: 'lost' | 'back') => void;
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
      link.onStatus((status) => this.on.status(status));
      return link;
    });
    attempt.catch(() => {
      if (this.link === attempt) this.link = null;
    });
    this.link = attempt;
    return attempt;
  }

  async call(method: unknown, params: unknown): Promise<unknown> {
    const m = chatMethod(method);
    const p = plainObject(params);
    let link: ServiceLink;
    try {
      link = await this.connect();
    } catch (err) {
      throw new Error(`Could not connect to the Diptych service: ${(err as Error).message}`);
    }
    return link.call(m, p as never);
  }

  dispose(): void {
    this.disposed = true;
    this.link?.then((l) => l.dispose(), () => undefined);
  }
}
