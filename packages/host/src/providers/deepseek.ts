import OpenAI from 'openai';
import type { ModelInfo, StreamEvent, StreamRequest } from '../core/types.js';
import { ProviderError } from '../core/types.js';
import { deepseekCost } from '../core/pricing.js';
import { toProviderError } from './errors.js';
import { dataUrl, hasBody, imagesOf, textWithFiles } from './parts.js';

const BASE_URL = process.env.DIPTYCH_DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com';

/** Known models. New models returned by the API are added to the list automatically. */
const KNOWN: ModelInfo[] = [
  { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', provider: 'deepseek', thinking: true, images: true, note: 'newest · low cost · understands images' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', provider: 'deepseek', thinking: true, images: false, note: 'most capable' },
];
const RETIRED = new Set(['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']);

/** Can the model read pictures? Unknown for models this list does not know. */
export function deepseekImages(model: string): { images?: boolean; label: string } {
  const known = KNOWN.find((k) => k.id === model);
  return { images: known?.images, label: known?.label ?? model };
}

function client(apiKey: string) {
  return new OpenAI({ apiKey, baseURL: BASE_URL });
}

export async function listDeepSeekModels(apiKey?: string): Promise<ModelInfo[]> {
  if (!apiKey) return KNOWN;
  try {
    const page = await client(apiKey).models.list();
    const ids = page.data.map((m) => m.id).filter((id) => !RETIRED.has(id));
    const extra = ids
      .filter((id) => !KNOWN.some((k) => k.id === id))
      .map((id): ModelInfo => ({ id, label: id, provider: 'deepseek', thinking: true, note: 'new' }));
    return [...KNOWN, ...extra];
  } catch {
    return KNOWN;
  }
}

export async function* streamDeepSeek(apiKey: string | undefined, req: StreamRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  if (!apiKey) throw new ProviderError('No DeepSeek API key. Add one with /key deepseek.', 'no_key');

  type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
  const messages: { role: 'system' | 'user' | 'assistant'; content: string | Part[] }[] = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  for (const m of req.messages) {
    if (m.error || !hasBody(m)) continue;
    // Thinking text is not sent back; without tool calls the API doesn't need it.
    const text = textWithFiles(m);
    const images = imagesOf(m);
    if (m.role === 'user' && images.length) {
      messages.push({ role: 'user', content: [...(text ? [{ type: 'text' as const, text }] : []), ...images.map((f) => ({ type: 'image_url' as const, image_url: { url: dataUrl(f) } }))] });
    } else messages.push({ role: m.role, content: text });
  }

  const body: Record<string, unknown> = {
    model: req.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    thinking: { type: req.thinking ? 'enabled' : 'disabled' },
  };
  if (req.thinking) body.reasoning_effort = req.effort;

  let stream: AsyncIterable<any>;
  try {
    stream = (await client(apiKey).chat.completions.create(body as any, { signal })) as unknown as AsyncIterable<any>;
  } catch (err) {
    throw toProviderError(err, 'DeepSeek');
  }

  try {
    for await (const chunk of stream) {
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.reasoning_content) yield { type: 'reasoning', text: delta.reasoning_content };
      if (delta?.content) yield { type: 'text', text: delta.content };
      if (chunk.usage) {
        const u = chunk.usage;
        const usage = {
          inputTokens: u.prompt_tokens ?? 0,
          outputTokens: u.completion_tokens ?? 0,
          cachedInputTokens: u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0,
          reasoningTokens: u.completion_tokens_details?.reasoning_tokens,
        };
        yield { type: 'usage', usage, costUsd: deepseekCost(req.model, usage) };
      }
    }
  } catch (err) {
    throw toProviderError(err, 'DeepSeek');
  }
  yield { type: 'done' };
}
