import type { Effort, Settings, Usage, ChatMessage } from '@diptych/protocol';

export type {
  Chat,
  ChatMessage,
  Effort,
  LocalCurrency,
  ModelInfo,
  ProviderId,
  Role,
  Settings,
  Usage,
} from '@diptych/protocol';

/** Settings as stored on disk. Also holds this machine's id for Sign in with ChatGPT. */
export interface StoredSettings extends Settings {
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
  claude?: { apiKey: string };
  chatgpt?: ChatGptRecord;
}

export type StreamEvent =
  | { type: 'reasoning'; text: string }
  | { type: 'text'; text: string }
  /** `model` names the model that wrote the reply, when another one took over. */
  | { type: 'usage'; usage: Usage; costUsd?: number; model?: string }
  | { type: 'done' };

/** A file of a message, read from disk for a request. */
export interface RequestFile {
  name: string;
  type: string;
  kind: 'image' | 'text';
  data: Buffer;
}

/** A message as sent to a model, with its files. */
export interface RequestMessage extends ChatMessage {
  files?: RequestFile[];
}

export interface StreamRequest {
  model: string;
  messages: RequestMessage[];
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
