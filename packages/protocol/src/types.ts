export type ProviderId = 'deepseek' | 'chatgpt' | 'openai' | 'claude';

/** Providers set up with an API key. */
export type KeyProviderId = 'deepseek' | 'openai' | 'claude';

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

/** Whether a provider is ready to use. Never contains keys or tokens. */
export interface ProviderStatus {
  id: ProviderId;
  configured: boolean;
  /** The signed-in account, for providers you sign in to. */
  email?: string;
  /** For ChatGPT: whether the plan may be used here. */
  planUsage?: boolean;
}
