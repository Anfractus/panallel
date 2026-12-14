import { PROVIDER_ORDER, type ProviderStatus } from '@panallel/protocol';
import type { ChatGptRecord, Credentials, ModelInfo, ProviderId, StreamEvent, StreamRequest } from '../core/types.js';
import { ProviderError } from '../core/types.js';
import { ensureFresh } from '../auth/siwc.js';
import { listDeepSeekModels, streamDeepSeek } from './deepseek.js';
import { listApiModels, listPlanModels, streamResponses } from './responses.js';

export function isConfigured(id: ProviderId, c: Credentials): boolean {
  if (id === 'deepseek') return Boolean(c.deepseek?.apiKey);
  if (id === 'openai') return Boolean(c.openai?.apiKey);
  return Boolean(c.chatgpt?.access_token);
}

/** What apps may know about each provider: never keys or tokens. */
export function providerStatus(c: Credentials): ProviderStatus[] {
  return PROVIDER_ORDER.map((id) => {
    const status: ProviderStatus = { id, configured: isConfigured(id, c) };
    if (id === 'chatgpt' && status.configured) {
      status.email = c.chatgpt?.email;
      status.planUsage = Boolean(c.chatgpt?.planUsage);
    }
    return status;
  });
}

type SaveCreds = (c: Credentials) => void;

async function freshChatGpt(creds: Credentials, save: SaveCreds): Promise<ChatGptRecord> {
  const rec = creds.chatgpt;
  if (!rec) throw new ProviderError('You are not connected to ChatGPT. Sign in with /login chatgpt.', 'not_signed_in');
  return ensureFresh(rec, (r) => {
    creds.chatgpt = r;
    save(creds);
  });
}

export async function listModels(id: ProviderId, creds: Credentials, save: SaveCreds): Promise<ModelInfo[]> {
  if (id === 'deepseek') return listDeepSeekModels(creds.deepseek?.apiKey);
  if (id === 'openai') return creds.openai?.apiKey ? listApiModels(creds.openai.apiKey) : [];
  if (!creds.chatgpt?.access_token) return [];
  const rec = await freshChatGpt(creds, save);
  return listPlanModels(rec.access_token!);
}

export async function* streamChat(
  id: ProviderId,
  creds: Credentials,
  save: SaveCreds,
  req: StreamRequest,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent> {
  if (id === 'deepseek') {
    yield* streamDeepSeek(creds.deepseek?.apiKey, req, signal);
    return;
  }
  if (id === 'openai') {
    if (!creds.openai?.apiKey) throw new ProviderError('No OpenAI API key. Add one with /key openai.', 'no_key');
    yield* streamResponses(creds.openai.apiKey, req, signal, 'OpenAI');
    return;
  }
  const rec = await freshChatGpt(creds, save);
  if (!rec.planUsage) {
    throw new ProviderError(
      'You are signed in, but plan usage was not allowed. Sign in again with /login chatgpt and approve it.',
      'no_plan_scope',
    );
  }
  yield* streamResponses(rec.access_token!, req, signal, 'ChatGPT');
}
