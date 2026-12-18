import OpenAI from 'openai';
import { ExtensionError } from '@diptych/extension';

/** Friendly messages for error codes returned when using a ChatGPT plan. */
const PLAN_ERRORS: Record<string, string> = {
  subscription_sharing_user_not_eligible:
    'Your ChatGPT plan cannot be used here (only Plus and Pro plans are supported). You can use an API key instead with /key openai.',
  subscription_sharing_usage_limit_exceeded:
    'You reached your ChatGPT usage limit. See what is left at https://chatgpt.com/settings/usage',
  subscription_sharing_usage_unavailable: 'Your ChatGPT plan is unavailable right now. Try again in a moment.',
  subscription_sharing_user_unavailable: 'Your ChatGPT plan is unavailable right now. Try again in a moment.',
  subscription_sharing_unsupported_capability: 'This request is not supported on a ChatGPT plan.',
  subscription_sharing_route_not_supported: 'This endpoint is not supported on a ChatGPT plan (app bug).',
  subscription_sharing_invalid_user: 'Your ChatGPT session could not be verified. If this keeps happening, sign in again with /login chatgpt.',
  chatpass_v2_scope_not_authorized: 'The required permission was not granted. Sign in again with /login chatgpt and allow plan usage.',
  chatpass_v2_invalid_authorization_context: 'The ChatGPT sign-in configuration is invalid (app bug).',
};

export function planErrorMessage(code?: string, param?: string): string | undefined {
  if (!code) return undefined;
  const base = PLAN_ERRORS[code];
  if (!base) return undefined;
  return param && code === 'subscription_sharing_unsupported_capability' ? `${base} (${param})` : base;
}

/** A message for the person, from what the OpenAI library threw. It never holds the key. */
export function toExtensionError(err: unknown, label: string): ExtensionError {
  if (err instanceof ExtensionError) return err;
  if (err instanceof OpenAI.APIUserAbortError || (err as any)?.name === 'AbortError') {
    return new ExtensionError('Stopped.', 'aborted');
  }
  if (err instanceof OpenAI.APIError) {
    const e: any = err;
    const code: string | undefined = e.code ?? e.error?.code ?? e.error?.error?.code;
    const plan = planErrorMessage(code, e.param ?? e.error?.param);
    if (plan) return new ExtensionError(plan, code);
    if (err.status === 401) return new ExtensionError(`${label}: the API key is invalid or not authorized (401).`, code);
    if (err.status === 402) return new ExtensionError(`${label}: insufficient balance (402). Add credit in your dashboard.`, code);
    if (err.status === 429) return new ExtensionError(`${label}: rate limit reached (429). Wait a moment and try again.`, code);
    const detail = e.error?.message ?? e.message ?? 'unknown error';
    return new ExtensionError(`${label} error${err.status ? ` (${err.status})` : ''}: ${detail}`, code);
  }
  if ((err as any)?.cause?.code === 'ENOTFOUND' || (err as any)?.code === 'ECONNREFUSED') {
    return new ExtensionError(`${label}: could not reach the server. Check your internet connection.`, 'network');
  }
  return new ExtensionError(`${label}: ${(err as Error)?.message ?? String(err)}`);
}
