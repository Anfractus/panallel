import OpenAI from 'openai';
import type { ModelInfo, StreamEvent, StreamRequest } from '../core/types.js';
import { ProviderError } from '../core/types.js';
import { planErrorMessage, toProviderError } from './errors.js';
import { dataUrl, hasBody, imagesOf, textWithFiles } from './parts.js';

export const OPENAI_BASE_URL = process.env.DIPTYCH_OPENAI_BASE_URL ?? 'https://api.openai.com/v1';

function client(token: string) {
  return new OpenAI({ apiKey: token, baseURL: OPENAI_BASE_URL });
}

/**
 * Streams a reply through the OpenAI Responses API.
 * With a ChatGPT plan, store:false and stream:true are required. The system prompt goes
 * in "instructions", and the whole history is sent again in "input" on every request.
 */
export async function* streamResponses(token: string, req: StreamRequest, signal: AbortSignal, label: string): AsyncGenerator<StreamEvent> {
  const input = req.messages
    .filter((m) => !m.error && hasBody(m))
    .map((m) => {
      const text = textWithFiles(m);
      const images = imagesOf(m);
      if (m.role !== 'user' || !images.length) return { role: m.role, content: text };
      // Pictures go as input_image parts, beside the words.
      return {
        role: m.role,
        content: [...(text ? [{ type: 'input_text', text }] : []), ...images.map((f) => ({ type: 'input_image', image_url: dataUrl(f) }))],
      };
    });

  const body: Record<string, unknown> = { model: req.model, input, store: false, stream: true };
  if (req.system) body.instructions = req.system;

  let stream: AsyncIterable<any>;
  try {
    stream = (await client(token).responses.create(body as any, { signal })) as unknown as AsyncIterable<any>;
  } catch (err) {
    throw toProviderError(err, label);
  }

  let completed = false;
  try {
    for await (const ev of stream) {
      switch (ev.type) {
        case 'response.output_text.delta':
          if (ev.delta) yield { type: 'text', text: ev.delta };
          break;
        case 'response.reasoning_summary_text.delta':
          if (ev.delta) yield { type: 'reasoning', text: ev.delta };
          break;
        case 'response.completed': {
          completed = true;
          const u = ev.response?.usage;
          if (u) {
            yield {
              type: 'usage',
              usage: {
                inputTokens: u.input_tokens ?? 0,
                outputTokens: u.output_tokens ?? 0,
                cachedInputTokens: u.input_tokens_details?.cached_tokens,
                reasoningTokens: u.output_tokens_details?.reasoning_tokens,
              },
            };
          }
          break;
        }
        case 'response.failed': {
          const e = ev.response?.error ?? {};
          throw new ProviderError(planErrorMessage(e.code, e.param) ?? `${label}: ${e.message ?? e.code ?? 'response failed'}`, e.code);
        }
        case 'response.incomplete': {
          const reason = ev.response?.incomplete_details?.reason;
          throw new ProviderError(`${label}: the response was cut short${reason ? ` (${reason})` : ''}.`, 'incomplete');
        }
        case 'error':
          throw new ProviderError(planErrorMessage(ev.code, ev.param) ?? `${label}: ${ev.message ?? ev.code ?? 'error'}`, ev.code);
      }
    }
  } catch (err) {
    throw toProviderError(err, label);
  }
  // A stream that ends before response.completed counts as a failure.
  if (!completed) throw new ProviderError(`${label}: the connection dropped before the response completed.`, 'stream_ended');
  yield { type: 'done' };
}

/** Models available to an account signed in with a ChatGPT plan. */
export async function listPlanModels(token: string): Promise<ModelInfo[]> {
  const res = await fetch(`${OPENAI_BASE_URL}/models`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new ProviderError(`Could not load ChatGPT models (HTTP ${res.status}).`, undefined, res.status);
  const json: any = await res.json();
  if (Array.isArray(json.models)) {
    return json.models
      .filter((m: any) => m.visibility === 'list' && m.slug)
      .map((m: any): ModelInfo => ({ id: m.slug, label: m.display_name ?? m.slug, provider: 'chatgpt', images: true }));
  }
  if (Array.isArray(json.data)) {
    return json.data.map((m: any): ModelInfo => ({ id: m.id, label: m.id, provider: 'chatgpt', images: true }));
  }
  return [];
}

const NON_CHAT = /(audio|realtime|transcribe|tts|whisper|dall-e|image|embedding|moderation|search|davinci|babbage|instruct)/;

/** Chat models available with an API key. */
export async function listApiModels(apiKey: string): Promise<ModelInfo[]> {
  const page = await client(apiKey).models.list();
  return page.data
    .map((m) => m.id)
    .filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id) && !NON_CHAT.test(id))
    .sort()
    .reverse()
    .map((id): ModelInfo => ({ id, label: id, provider: 'openai', images: true }));
}
