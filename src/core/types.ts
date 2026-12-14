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
  /** Stable per-machine id used for Sign in with ChatGPT. */
  hostId?: string;
}

export interface ChatGptRecord {
  client_id: string;
  ext_agent_host_id: string;
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
  scopes?: string[];
  saved_at?: string;
  sub?: string;
  email?: string;
  /** True when the chatgpt.tokens.use.direct scope was granted. */
  planUsage?: boolean;
}

export interface Credentials {
  deepseek?: { apiKey: string };
  openai?: { apiKey: string };
  chatgpt?: ChatGptRecord;
}

export type StreamEvent =
  | { type: 'reasoning'; text: string }
  | { type: 'text'; text: string }
  | { type: 'usage'; usage: Usage; costUsd?: number }
  | { type: 'done' };

export interface StreamRequest {
  model: string;
  messages: ChatMessage[];
  system?: string;
  thinking: boolean;
  effort: Effort;
}

export class ProviderError extends Error {
  constructor(message: string, public code?: string, public status?: number) {
    super(message);
    this.name = 'ProviderError';
  }
}
