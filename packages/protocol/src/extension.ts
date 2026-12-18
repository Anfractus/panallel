/**
 * Extensions bring the models Diptych chats with. Each one is a folder with an
 * `extension.json` manifest and one JavaScript file, run by the chat service in
 * a process of its own that may read nothing but its own folder.
 *
 * The service and an extension talk over the extension's stdin and stdout:
 * JSON-RPC 2.0, one message per line. Keys and tokens stay with the service,
 * which hands an extension its own with each request; an extension keeps nothing.
 *
 * This file imports nothing, so extensions can use it as it is.
 */
import type { AccountStatus, Billing, Effort, ExtensionAuth, ExtensionInfo, Role, Usage } from './types.js';

/** Bumped when a change would break extensions written for an older service. */
export const EXTENSION_PROTOCOL = 1;

/** `publisher.name`, such as "anfractus.claude": lower-case letters, digits and dashes. */
export const EXTENSION_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export interface ExtensionManifest {
  id: string;
  name: string;
  /** major.minor.patch */
  version: string;
  publisher: string;
  description: string;
  /** An SPDX license id, such as "Apache-2.0". */
  license: string;
  /** The JavaScript file to run, beside the manifest. */
  main: string;
  /** The EXTENSION_PROTOCOL it was written for. */
  protocol: number;
  provider: {
    mark: string;
    billing: Billing;
    auth: ExtensionAuth;
    thinking: boolean;
    downloads?: boolean;
  };
  /** Settings from the environment it may read; each name starts with DIPTYCH_. */
  env?: string[];
}

const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const MAIN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\.(?:mjs|js|cjs)$/;
const ENV_NAME = /^DIPTYCH_[A-Z0-9_]{1,60}$/;
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

function text(v: unknown, name: string, max: number, min = 1): string {
  if (typeof v !== 'string' || v.trim().length < min || v.length > max || HIDDEN.test(v)) {
    throw new Error(`${name} must be text of ${min ? `1 to ${max}` : `at most ${max}`} characters.`);
  }
  return v.trim();
}

function httpsUrl(v: unknown, name: string): string {
  const s = text(v, name, 300);
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error(`${name} must be an https address.`);
  }
  if (url.protocol !== 'https:') throw new Error(`${name} must be an https address.`);
  return url.href;
}

function record(v: unknown, name: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${name} must be an object.`);
  return v as Record<string, unknown>;
}

/** Reads a manifest; the message says what is wrong with one that cannot be used. */
export function checkManifest(v: unknown): ExtensionManifest {
  const m = record(v, 'The manifest');
  if (typeof m.id !== 'string' || !EXTENSION_ID.test(m.id)) throw new Error('id must look like publisher.name, in lower-case letters, digits and dashes.');
  if (typeof m.version !== 'string' || !VERSION.test(m.version)) throw new Error('version must look like 1.2.3.');
  if (typeof m.main !== 'string' || !MAIN.test(m.main)) throw new Error('main must name a .mjs, .js or .cjs file beside the manifest.');
  if (m.protocol !== EXTENSION_PROTOCOL) throw new Error(`protocol must be ${EXTENSION_PROTOCOL}.`);
  const p = record(m.provider, 'provider');
  if (typeof p.mark !== 'string' || !/^[A-Z0-9]$/.test(p.mark)) throw new Error('provider.mark must be one capital letter or digit.');
  if (p.billing !== 'api' && p.billing !== 'plan' && p.billing !== 'local') throw new Error('provider.billing must be api, plan or local.');
  const a = record(p.auth, 'provider.auth');
  let auth: ExtensionAuth;
  if (a.type === 'apiKey') auth = a.keyUrl === undefined ? { type: 'apiKey' } : { type: 'apiKey', keyUrl: httpsUrl(a.keyUrl, 'provider.auth.keyUrl') };
  else if (a.type === 'signin') auth = { type: 'signin', label: text(a.label, 'provider.auth.label', 40) };
  else if (a.type === 'none') auth = { type: 'none' };
  else throw new Error('provider.auth.type must be apiKey, signin or none.');
  if (typeof p.thinking !== 'boolean') throw new Error('provider.thinking must be true or false.');
  if (p.downloads !== undefined && typeof p.downloads !== 'boolean') throw new Error('provider.downloads must be true or false.');
  if (m.env !== undefined && (!Array.isArray(m.env) || m.env.length > 10 || !m.env.every((e) => typeof e === 'string' && ENV_NAME.test(e)))) {
    throw new Error('env must list up to 10 names that start with DIPTYCH_.');
  }
  return {
    id: m.id,
    name: text(m.name, 'name', 40),
    version: m.version,
    publisher: text(m.publisher, 'publisher', 60),
    description: text(m.description, 'description', 300, 0),
    license: text(m.license, 'license', 60),
    main: m.main,
    protocol: EXTENSION_PROTOCOL,
    provider: { mark: p.mark, billing: p.billing, auth, thinking: p.thinking, downloads: p.downloads === true },
    env: m.env as string[] | undefined,
  };
}

/** What an extension keeps with the service: its key or sign-in, as it chooses. */
export type Secrets = Record<string, unknown>;

/** A file of a message: text files and pictures, in base64. */
export interface WireFile {
  name: string;
  type: string;
  kind: 'image' | 'text';
  data: string;
}

/** A message of the chat so far. Replies that failed are left out. */
export interface WireMessage {
  role: Role;
  content: string;
  files?: WireFile[];
}

/** A model an extension offers. */
export interface ExtensionModel {
  id: string;
  label: string;
  /** Can it think before it answers? */
  thinking?: boolean;
  /** Can it read pictures? Unknown when not set. */
  images?: boolean;
  /** A few words about it, such as "fastest". */
  note?: string;
}

export interface StreamParams {
  /** Names this reply in the notices about it. */
  id: string;
  secrets: Secrets;
  model: string;
  messages: WireMessage[];
  system?: string;
  thinking: boolean;
  effort: Effort;
}

/** Requests from the service to an extension. */
export interface ExtensionMethods {
  initialize: { params: { protocol: number; host: { name: string; version: string } }; result: { protocol: number } };
  /** Whether the extension can chat right now, for those with nothing to set up. */
  'account.status': { params: { secrets: Secrets }; result: AccountStatus };
  'models.list': { params: { secrets: Secrets }; result: { models: ExtensionModel[] } };
  /** Writes a reply with `chat.*` notices; answers once it is done. */
  'chat.stream': { params: StreamParams; result: Record<string, never> };
  /** Starts signing in. The service opens the address in the browser; `signin.finished` follows. */
  'signin.start': { params: { secrets: Secrets }; result: { url: string } };
  'signin.cancel': { params: Record<string, never>; result: Record<string, never> };
  signout: { params: { secrets: Secrets }; result: { secrets: Secrets; status: AccountStatus; revoked: boolean } };
}

/** Notices from the service to an extension. */
export interface ServiceNotices {
  /** Stop writing this reply. */
  'chat.cancel': { id: string };
}

/** Notices from an extension to the service. */
export interface ExtensionNotices {
  'chat.text': { id: string; text: string };
  'chat.reasoning': { id: string; text: string };
  /** `model` names the model that wrote the reply, when another one took over. */
  'chat.usage': { id: string; usage: Usage; costUsd?: number; model?: string };
  /** Keep these instead of the secrets kept so far, such as a refreshed sign-in. */
  'secrets.update': { secrets: Secrets; status: AccountStatus };
  'signin.finished': { ok: boolean; message?: string };
}

/** The error code of a failure the person can read as it is. */
export const EXTENSION_FAILED = -32002;

/** The providers built into Diptych before extensions, and the extensions that took their place. */
export const LEGACY_PROVIDERS: Record<string, { id: string; name: string }> = {
  deepseek: { id: 'anfractus.deepseek', name: 'DeepSeek' },
  chatgpt: { id: 'anfractus.chatgpt', name: 'ChatGPT' },
  openai: { id: 'anfractus.openai', name: 'OpenAI' },
  claude: { id: 'anfractus.claude', name: 'Claude' },
};

/** The extension id for a provider saved before extensions; other ids stay as they are. */
export const currentProvider = (id: string): string => (Object.hasOwn(LEGACY_PROVIDERS, id) ? LEGACY_PROVIDERS[id].id : id);

/** The name an extension goes by in commands: the part after the dot. */
export const shortName = (id: string): string => id.slice(id.indexOf('.') + 1);

/** A provider's name and letter, also for one that is no longer installed. */
export function providerLook(id: string, extensions: readonly ExtensionInfo[]): { name: string; mark: string } {
  const ext = extensions.find((e) => e.id === id);
  if (ext) return { name: ext.name, mark: ext.mark };
  const legacy = Object.values(LEGACY_PROVIDERS).find((p) => p.id === id);
  const name = legacy?.name ?? (shortName(id) || id);
  return { name, mark: (name[0] ?? '?').toUpperCase() };
}

/** The extension an app's command means: its full id, the name after the dot, or the name it shows. */
export function findExtension(extensions: readonly ExtensionInfo[], name: string): ExtensionInfo | undefined {
  const n = name.trim().toLowerCase();
  return extensions.find((e) => e.id === n) ?? extensions.find((e) => shortName(e.id) === n) ?? extensions.find((e) => e.name.toLowerCase() === n);
}
