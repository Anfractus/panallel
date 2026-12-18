import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfo, StreamEvent, StreamRequest } from '../core/types.js';
import { ProviderError } from '../core/types.js';
import { claudeCost, type ClaudeTokens } from '../core/pricing.js';
import { hasBody, imagesOf, textWithFiles } from './parts.js';

const BASE_URL = process.env.DIPTYCH_CLAUDE_BASE_URL ?? 'https://api.anthropic.com';

/** Room for a long answer after thinking; every model listed writes at least this much. */
const MAX_TOKENS = 64000;

/**
 * How a model's thinking is turned off: with `thinking: disabled`, with
 * `between_tools` (no tools here, so no thinking), or not at all.
 */
type ThinkingOff = 'disabled' | 'between_tools' | 'never';

interface Known {
  id: string;
  label: string;
  note: string;
  off: ThinkingOff;
  /** Can the API answer with another model when this one declines? */
  fallback: boolean;
}

/** The current models, in the order they are offered. */
const KNOWN: Known[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'newest · capable at hard, long work', off: 'never', fallback: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'fast · balanced', off: 'between_tools', fallback: true },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'fastest · lowest cost', off: 'disabled', fallback: false },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', note: 'most capable · highest cost', off: 'never', fallback: true },
];

/**
 * Earlier models, still served but left out to keep the list short, and the models
 * only verified organizations may use. A model this does not name is new and is listed.
 */
const LEFT_OUT = /^claude-(?:(?:opus|sonnet|haiku)-4|opus-5$|sonnet-5$|fable-5(?:-1)?$|mythos|[0-3]|instant)|-\d{8}$/;

/** A dated id (claude-haiku-4-5-20251001) is the same model as its alias. */
const sameModel = (a: string, b: string) => a.replace(/-\d{8}$/, '') === b.replace(/-\d{8}$/, '');

function client(apiKey: string) {
  // Only the key given here: no key, token or address from the environment, no logging, no tracing.
  return new Anthropic({ apiKey, baseURL: BASE_URL, logLevel: 'off', openTelemetry: false });
}

/** Every Claude model reads pictures. Its name is for messages about it. */
export function claudeImages(model: string): { images: boolean; label: string } {
  return { images: true, label: KNOWN.find((k) => k.id === model)?.label ?? model };
}

/** The models this key can use: the current ones first, then any newer ones. */
export async function listClaudeModels(apiKey?: string): Promise<ModelInfo[]> {
  if (!apiKey) return [];
  const listed: Anthropic.ModelInfo[] = [];
  try {
    for await (const m of client(apiKey).models.list({ limit: 100 })) listed.push(m);
  } catch (err) {
    throw claudeError(err);
  }
  const known: ModelInfo[] = [];
  const newer: ModelInfo[] = [];
  for (const k of KNOWN) {
    const m = listed.find((x) => x.id === k.id);
    if (m) known.push({ id: k.id, label: m.display_name || k.label, provider: 'claude', thinking: true, images: true, note: k.note });
  }
  for (const m of listed) {
    if (!m.id.startsWith('claude-') || LEFT_OUT.test(m.id) || KNOWN.some((k) => k.id === m.id)) continue;
    const caps = (m as { capabilities?: any }).capabilities;
    newer.push({
      id: m.id,
      label: m.display_name || m.id,
      provider: 'claude',
      thinking: caps?.thinking?.types?.adaptive?.supported !== false,
      images: caps?.image_input?.supported !== false,
      note: 'new',
    });
  }
  return [...known, ...newer];
}

/** The conversation as Claude takes it: pictures as image blocks ahead of the words. */
function claudeMessages(req: StreamRequest): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  for (const m of req.messages) {
    if (m.error || !hasBody(m)) continue;
    const text = textWithFiles(m);
    const images = m.role === 'user' ? imagesOf(m) : [];
    // Claude refuses text that is only spaces.
    if (!images.length) {
      if (text.trim()) out.push({ role: m.role, content: text });
      continue;
    }
    out.push({
      role: 'user',
      content: [
        ...images.map((f) => ({
          type: 'image' as const,
          source: { type: 'base64' as const, media_type: f.type as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp', data: f.data.toString('base64') },
        })),
        ...(text.trim() ? [{ type: 'text' as const, text }] : []),
      ],
    });
  }
  return out;
}

const tokensOf = (u: { input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; output_tokens?: number | null }): ClaudeTokens => ({
  input: u.input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
  cacheRead: u.cache_read_input_tokens ?? 0,
  output: u.output_tokens ?? 0,
});

/**
 * Tokens and cost over every model that worked on the reply. When a model declines
 * and another one answers, each attempt is billed at its own model's prices.
 */
function spent(message: Anthropic.Beta.BetaMessage): Extract<StreamEvent, { type: 'usage' }> {
  const runs = (message.usage.iterations ?? [])
    .filter((i) => i.type === 'message' || i.type === 'fallback_message')
    .map((i) => ({ model: (i as { model?: string | null }).model || message.model, t: tokensOf(i) }));
  if (!runs.length) runs.push({ model: message.model, t: tokensOf(message.usage) });
  let cost: number | undefined = 0;
  const sum: ClaudeTokens = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (const r of runs) {
    const c = claudeCost(r.model, r.t);
    cost = c === undefined || cost === undefined ? undefined : cost + c;
    sum.input += r.t.input;
    sum.cacheWrite += r.t.cacheWrite;
    sum.cacheRead += r.t.cacheRead;
    sum.output += r.t.output;
  }
  return {
    type: 'usage',
    usage: { inputTokens: sum.input + sum.cacheWrite + sum.cacheRead, outputTokens: sum.output, cachedInputTokens: sum.cacheRead },
    costUsd: cost,
  };
}

export async function* streamClaude(apiKey: string | undefined, req: StreamRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  if (!apiKey) throw new ProviderError('No Claude API key. Add one with /key claude.', 'no_key');

  const known = KNOWN.find((k) => k.id === req.model);
  const body: Anthropic.Beta.Messages.MessageCreateParamsStreaming = {
    stream: true,
    model: req.model,
    max_tokens: MAX_TOKENS,
    messages: claudeMessages(req),
    // The whole chat is sent again with each message: the part sent before is read from the cache.
    cache_control: { type: 'ephemeral' },
  };
  if (req.system) body.system = req.system;

  let fallback = Boolean(known?.fallback);
  if (req.thinking) {
    body.thinking = { type: 'adaptive', display: 'summarized' };
    body.output_config = { effort: req.effort };
  } else if (known?.off === 'disabled') {
    body.thinking = { type: 'disabled' };
  } else if (known?.off === 'between_tools') {
    body.thinking = { type: 'between_tools' };
    // Only this model takes between_tools; another model could not run the same request.
    fallback = false;
  } else {
    // Thinking cannot be turned off here (or the model is new): it thinks as little as it can, out of sight.
    body.output_config = { effort: 'low' };
  }
  // When a model's safeguards decline, the API runs the request on another model that can answer.
  if (fallback) {
    body.betas = ['server-side-fallback-2026-07-01'];
    body.fallbacks = 'default';
  }

  let message: Anthropic.Beta.BetaMessage;
  try {
    const stream = client(apiKey).beta.messages.stream(body, { signal });
    for await (const ev of stream) {
      if (ev.type !== 'content_block_delta') continue;
      if (ev.delta.type === 'text_delta' && ev.delta.text) yield { type: 'text', text: ev.delta.text };
      else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) yield { type: 'reasoning', text: ev.delta.thinking };
    }
    message = await stream.finalMessage();
  } catch (err) {
    throw claudeError(err);
  }

  const usage = spent(message);
  // Another model answered when this one declined: the reply says which.
  if (!sameModel(message.model, req.model)) usage.model = message.model;
  yield usage;

  if (message.stop_reason === 'refusal') {
    throw new ProviderError('Claude declined to answer this. Rephrase it, or choose another model.', 'refusal');
  }
  if (message.stop_reason === 'max_tokens') {
    throw new ProviderError('Claude: the answer reached its length limit and was cut short.', 'max_tokens');
  }
  yield { type: 'done' };
}

/** A message for the person. It never holds the key: the API's own messages do not repeat it. */
function claudeError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.APIUserAbortError || (err as Error)?.name === 'AbortError') return new ProviderError('Stopped.', 'aborted');
  if (err instanceof Anthropic.APIConnectionError) return new ProviderError('Claude: could not reach the server. Check your internet connection.', 'network');
  if (err instanceof Anthropic.APIError) {
    const body = (err.error as { error?: { type?: string; message?: string } } | undefined)?.error;
    const detail = body?.message;
    const code = body?.type;
    switch (err.status) {
      case 401:
        return new ProviderError('Claude: the API key is invalid or not authorized (401).', code, 401);
      case 403:
        return new ProviderError(`Claude: this key may not do that (403)${detail ? `: ${detail}` : '.'}`, code, 403);
      case 404:
        return new ProviderError(`Claude: ${detail ?? 'not found'} (404).`, code, 404);
      case 413:
        return new ProviderError('Claude: the message and its files are too large for one request (413).', code, 413);
      case 429:
        return new ProviderError('Claude: rate limit reached (429). Wait a moment and try again.', code, 429);
      case 529:
        return new ProviderError('Claude is overloaded right now (529). Try again in a moment.', code, 529);
    }
    return new ProviderError(`Claude error${err.status ? ` (${err.status})` : ''}: ${detail ?? err.message}`, code, err.status);
  }
  return new ProviderError(`Claude: ${(err as Error)?.message ?? String(err)}`);
}
