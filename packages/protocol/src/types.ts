/** Names the extension that brings a provider's models, such as "anfractus.claude". */
export type ProviderId = string;

export type Role = 'user' | 'assistant';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from the provider's cache (where supported). */
  cachedInputTokens?: number;
  reasoningTokens?: number;
}

/** A file sent with a message. Its bytes are kept beside the chat, not in it. */
export interface Attachment {
  /** Names the file among the chat's files (ATTACHMENT_ID). */
  id: string;
  /** The file's name, without folders. */
  name: string;
  /** Its media type, such as image/png or text/plain. */
  type: string;
  size: number;
  /** Pictures go to the model as pictures; text files as text. */
  kind: 'image' | 'text';
}

/** A file to send with a message: its name, type and bytes in base64. */
export interface AttachmentInput {
  name: string;
  type: string;
  data: string;
}

export interface ChatMessage {
  role: Role;
  content: string;
  /** Files sent with a user's message. */
  attachments?: Attachment[];
  reasoning?: string;
  provider?: ProviderId;
  model?: string;
  usage?: Usage;
  /** Estimated cost in USD. Empty for requests billed to a subscription. */
  costUsd?: number;
  error?: string;
  createdAt: string;
}

export interface Chat {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

/** What the chat list needs to know about a chat. */
export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  provider: ProviderId;
  /** Does the model support a thinking (reasoning) mode? */
  thinking?: boolean;
  /** Can it read pictures? Unknown when not set. */
  images?: boolean;
  note?: string;
}

export type Effort = 'low' | 'high' | 'max';

/** A second currency to show costs in: 1 USD = `rate` units of `code`. */
export interface LocalCurrency {
  code: string;
  rate: number;
}

export interface Settings {
  /** The extension chats use; empty until one is added. */
  provider: ProviderId;
  model: string;
  thinking: boolean;
  effort: Effort;
  systemPrompt: string;
  /** When set, costs are also shown in this currency. */
  currency?: LocalCurrency;
  /** A monthly spending limit in USD, to see the month's costs against. */
  budget?: number;
}

/** A change to the settings. `null` turns the local currency or the budget off. */
export type SettingsPatch = Partial<Omit<Settings, 'currency' | 'budget'>> & { currency?: LocalCurrency | null; budget?: number | null };

/** Replies on one day with one model: counts and costs, never any text. */
export interface UsageRow {
  /** The day, in the service's time zone: YYYY-MM-DD. */
  day: string;
  provider: ProviderId;
  model: string;
  replies: number;
  inputTokens: number;
  outputTokens: number;
  /** Estimated cost in USD; 0 for replies billed to a subscription. */
  costUsd: number;
}

/** Usage over every saved chat, by day and model. */
export interface UsageSummary {
  /** Today, in the service's time zone: YYYY-MM-DD. */
  today: string;
  rows: UsageRow[];
}

/** How an extension's account is set up. */
export type ExtensionAuth =
  /** With an API key, made at `keyUrl`. */
  | { type: 'apiKey'; keyUrl?: string }
  /** By signing in in the browser. */
  | { type: 'signin'; label: string }
  /** Nothing to set up, as for models on this computer. */
  | { type: 'none' };

/** Whether an extension is ready to chat. Never holds keys or tokens. */
export interface AccountStatus {
  configured: boolean;
  /** The account signed in. */
  account?: string;
  /** One line about the account, such as "Plan usage is on." */
  detail?: string;
  /** A page that helps, such as where keys are made. */
  link?: string;
}

/** How an extension's replies are paid for: per token, by a subscription, or not at all. */
export type Billing = 'api' | 'plan' | 'local';

/** An installed extension, as apps see it. Never holds keys or tokens. */
export interface ExtensionInfo {
  id: string;
  name: string;
  publisher: string;
  version: string;
  description: string;
  license: string;
  /** The letter on its tile in lists and menus. */
  mark: string;
  billing: Billing;
  auth: ExtensionAuth;
  /** Can its models think before they answer? */
  thinking: boolean;
  /** Does it download models to this computer? */
  downloads: boolean;
  /** Added from a folder, not from the catalog: nobody has reviewed it. */
  local: boolean;
  status: AccountStatus;
}
