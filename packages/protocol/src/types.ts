export type ProviderId = 'deepseek' | 'chatgpt' | 'openai';

export type Role = 'user' | 'assistant';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from the provider's cache (where supported). */
  cachedInputTokens?: number;
  reasoningTokens?: number;
}

export interface ChatMessage {
  role: Role;
  content: string;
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
}

/** A change to the settings. `currency: null` turns the local currency off. */
export type SettingsPatch = Partial<Omit<Settings, 'currency'>> & { currency?: LocalCurrency | null };

/** Whether a provider is ready to use. Never contains keys or tokens. */
export interface ProviderStatus {
  id: ProviderId;
  configured: boolean;
  /** The signed-in account, for providers you sign in to. */
  email?: string;
  /** For ChatGPT: whether the plan may be used here. */
  planUsage?: boolean;
}
