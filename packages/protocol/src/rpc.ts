/**
 * The chat service API: JSON-RPC 2.0, one message per line.
 *
 * A connection starts with `hello` and `auth`. Both sides prove that they can read
 * the service token without sending it. Nothing else is answered, and no events
 * are sent, until `auth` succeeds. After that the connection receives every event.
 */
import type {
  AttachmentInput,
  Chat,
  ChatSummary,
  ExtensionInfo,
  ModelInfo,
  Settings,
  SettingsPatch,
  UsageSummary,
} from './types.js';

/** Bumped when a change would break apps built for an older service. */
export const PROTOCOL = 2;

export const RpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  /** The connection has not passed `hello` and `auth`. */
  NotAuthenticated: -32001,
  /** A user-facing failure; the message can be shown as it is. */
  Failed: -32002,
} as const;

/** Where a reply that is still being written stands. */
export interface StreamPos {
  /** Index of the assistant message in `chat.messages`. */
  index: number;
  /** Number of `chat.delta` events sent so far for this reply. */
  seq: number;
}

export interface ChatSnapshot {
  chat: Chat;
  /** Set while a reply is being written. */
  streaming?: StreamPos;
}

export interface ServiceState {
  settings: Settings;
  /** The extensions installed, in the order they were added. */
  extensions: ExtensionInfo[];
  chats: ChatSummary[];
  /** Chats with a reply being written right now. */
  streaming: string[];
  /** Problems found in the data files since the last app asked. */
  warnings: string[];
}

export interface ServiceStatus {
  protocol: number;
  version: string;
  build: string;
  pid: number;
  startedAt: string;
  /** Apps connected right now. */
  clients: number;
  /** Replies being written right now. */
  streaming: number;
  loginActive: boolean;
}

export interface HelloParams {
  protocol: number;
  /** Which app is connecting, e.g. "tui". */
  client: string;
  version: string;
  /** Random hex chosen by the app. */
  nonce: string;
}

export interface HelloResult {
  protocol: number;
  version: string;
  build: string;
  pid: number;
  /** Random hex chosen by the service. */
  nonce: string;
  /** Proves the service can read the token: see `proof()`. */
  proof: string;
}

type Empty = Record<string, never>;

export interface Methods {
  hello: { params: HelloParams; result: HelloResult };
  auth: { params: { proof: string }; result: Empty };
  'state.get': { params: Empty; result: ServiceState };
  'settings.set': { params: { patch: SettingsPatch }; result: Settings };
  /** The key is stored by the service and never sent back. */
  'keys.set': { params: { extension: string; apiKey: string }; result: ExtensionInfo[] };
  'models.list': { params: { extension: string }; result: ModelInfo[] };
  'extensions.list': { params: Empty; result: ExtensionInfo[] };
  /** Adds an extension from a folder on this computer, as it is: nobody has reviewed it. */
  'extensions.addLocal': { params: { path: string }; result: ExtensionInfo[] };
  /** Removes an extension. Its key or sign-in stays saved, for when it is added again. */
  'extensions.remove': { params: { id: string }; result: ExtensionInfo[] };
  'chat.list': { params: Empty; result: ChatSummary[] };
  'chat.get': { params: { id: string }; result: ChatSnapshot };
  /** Adds the message and starts the reply. A new id creates the chat. */
  'chat.send': { params: { chatId: string; text: string; attachments?: AttachmentInput[] }; result: { chatId: string } };
  /** A file sent with a message in the chat, in base64. */
  'chat.attachment': { params: { chatId: string; id: string }; result: { type: string; data: string } };
  'chat.stop': { params: { chatId: string }; result: { stopped: boolean } };
  'chat.delete': { params: { id: string }; result: Empty };
  /** Tokens, replies and costs by day and model, counted from saved chats. Carries no text. */
  'usage.summary': { params: Empty; result: UsageSummary };
  /** Starts signing in with an extension. The app opens the returned address in the browser. */
  'login.start': { params: { extension: string }; result: { url: string } };
  'login.cancel': { params: Empty; result: Empty };
  logout: { params: { extension: string }; result: { revoked: boolean } };
  'service.status': { params: Empty; result: ServiceStatus };
  /** Stops replies in progress (they are saved) and shuts the service down. */
  'service.stop': { params: Empty; result: Empty };
}

export type Method = keyof Methods;

export interface Events {
  /** A chat changed: a message was added, or a reply started or finished. */
  'chat.updated': { chat: Chat; streaming?: StreamPos };
  /** New text for a reply being written. Apply it only if `seq` is one more than the last one seen. */
  'chat.delta': { chatId: string; index: number; seq: number; content?: string; reasoning?: string };
  'chat.deleted': { id: string };
  'settings.updated': { settings: Settings };
  /** An extension was added or removed, or an account changed. */
  'extensions.updated': { extensions: ExtensionInfo[] };
  'login.finished': { extension: string; ok: boolean; message?: string; account?: string };
  warning: { message: string };
}

export type EventName = keyof Events;
