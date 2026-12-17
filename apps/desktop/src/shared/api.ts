// What the window may ask of the main process, and what it hears back. The
// window has no Node: it reaches the chat service and diptych-core only
// through this, and the main process checks every request.
import type { Events, Methods } from '@diptych/protocol/rpc.js';
import type { LinkState, Term, TermRef } from '@diptych/client/terminal/link.js';

/** Chat service methods the window may call. Keys, sign-in and stopping the service are not among them. */
export const CHAT_METHODS = ['state.get', 'chat.list', 'chat.get', 'chat.send', 'chat.stop', 'chat.delete', 'settings.set', 'models.list'] as const;
export type ChatMethod = (typeof CHAT_METHODS)[number];

/** Chat service events passed on to the window. */
export const CHAT_EVENTS = ['chat.updated', 'chat.delta', 'chat.deleted', 'settings.updated', 'providers.updated', 'warning'] as const;
export type ChatEventName = (typeof CHAT_EVENTS)[number];
export type ChatEvent = { [E in ChatEventName]: { event: E; params: Events[E] } }[ChatEventName];

export type Tone = 'info' | 'ok' | 'error';

/** The terminals of this computer or of one machine. */
export interface TermGroup {
  /** Undefined for this computer. */
  machine?: string;
  state: LinkState;
  /** Why the machine could not be reached. */
  error?: string;
  terminals: Term[];
}

export type AttachResult =
  | { state: 'running'; info: Term }
  | { state: 'ended'; info: Term; exitCode: number | null }
  /** It came back after a restart and runs nothing until it is resumed: there is no screen to show. */
  | { state: 'waiting'; info: Term };

/** What happens in the terminal on screen. `seq` is the number the window gave when it asked to see it. */
export type TermEvent =
  | { kind: 'data'; seq: number; data: Uint8Array }
  | { kind: 'exit'; seq: number; exitCode: number | null }
  | { kind: 'lost'; seq: number }
  | { kind: 'closed'; seq: number };

export interface DiptychApi {
  platform: string;
  /** Set for automated checks: the terminal is drawn so its text can be read. */
  testing: boolean;
  chat: {
    call<M extends ChatMethod>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']>;
    onEvent(fn: (e: ChatEvent) => void): () => void;
    /** The connection to the service was lost, or is back. */
    onStatus(fn: (status: 'lost' | 'back') => void): () => void;
  };
  terminals: {
    /** Why there are no terminals, when diptych-core is not installed. */
    missing(): Promise<string | null>;
    /** The terminals as known now; changes come through onList. */
    list(): Promise<TermGroup[]>;
    onList(fn: (groups: TermGroup[]) => void): () => void;
    refresh(): void;
    create(machine: string | undefined, cols: number, rows: number): Promise<TermRef>;
    attach(seq: number, ref: TermRef, cols: number, rows: number): Promise<AttachResult>;
    onEvent(fn: (e: TermEvent) => void): () => void;
    /** Key presses and pasted text; `binary` for bytes that are not UTF-8 (some mouse reports). */
    input(data: string, binary?: boolean): void;
    resize(cols: number, rows: number): void;
    detach(): void;
    kill(ref: TermRef): Promise<void>;
    resume(ref: TermRef, shell: boolean): Promise<void>;
    /** A notification about a terminal was clicked: show it. */
    onShow(fn: (ref: TermRef) => void): () => void;
  };
  onNotice(fn: (notice: { text: string; tone: Tone }) => void): () => void;
  /** Opens a web link in the browser. */
  openLink(url: string): void;
  copy(text: string): void;
}
