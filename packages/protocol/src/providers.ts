import type { ProviderId } from './types.js';

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  /** The provider's name alone, where the label would be too long. */
  name: string;
  /** "api" = pay as you go (cost is shown), "plan" = billed to a subscription. */
  billing: 'api' | 'plan';
  supportsThinking: boolean;
  /** Setup command, e.g. "/key deepseek". */
  setupCmd: string;
  /** Where to get the key or what the sign-in needs. */
  setupWhere: string;
  /** The page where keys are made, for providers set up with one. */
  keyUrl?: string;
}

export const PROVIDERS: Record<ProviderId, ProviderMeta> = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    name: 'DeepSeek',
    billing: 'api',
    supportsThinking: true,
    setupCmd: '/key deepseek',
    setupWhere: 'key: platform.deepseek.com/api_keys',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT (subscription)',
    name: 'ChatGPT',
    billing: 'plan',
    supportsThinking: false,
    setupCmd: '/login chatgpt',
    setupWhere: 'needs a Plus or Pro plan',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (API key)',
    name: 'OpenAI',
    billing: 'api',
    supportsThinking: false,
    setupCmd: '/key openai',
    setupWhere: 'key: platform.openai.com/api-keys',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
};

export const PROVIDER_ORDER: ProviderId[] = ['deepseek', 'chatgpt', 'openai'];
