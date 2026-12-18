// The ChatGPT extension: chat on the ChatGPT plan you already pay for, signed in
// with Sign in with ChatGPT. Requests go from this computer straight to OpenAI.
import { randomUUID } from 'node:crypto';
import { ExtensionError, pipe, serve, type AccountStatus, type Secrets } from '@diptych/extension';
import { listPlanModels, streamResponses } from '@diptych/openai-common/responses.js';
import { ensureFresh, login, logout, type ChatGptRecord } from './siwc.js';

const record = (s: Secrets): ChatGptRecord | undefined => (typeof s.client_id === 'string' ? (s as unknown as ChatGptRecord) : undefined);

/** What the sign-in means for chatting: only a plan that may be used here is ready. */
export function statusOf(r: ChatGptRecord | undefined): AccountStatus {
  if (!r?.access_token) return { configured: false };
  return {
    configured: Boolean(r.planUsage),
    account: r.email,
    detail: r.planUsage ? 'Plan usage is on.' : 'Plan usage was not allowed. Sign in again and allow it.',
  };
}

const asSecrets = (r: ChatGptRecord) => r as unknown as Secrets;

serve({
  async models({ secrets, save }) {
    const rec = record(secrets);
    if (!rec?.access_token) return [];
    const fresh = await ensureFresh(rec, (r) => save(asSecrets(r), statusOf(r)));
    return listPlanModels(fresh.access_token!);
  },
  async chat(c) {
    const rec = record(c.secrets);
    if (!rec) throw new ExtensionError('You are not connected to ChatGPT. Sign in with /login chatgpt.', 'not_signed_in');
    const fresh = await ensureFresh(rec, (r) => c.save(asSecrets(r), statusOf(r)));
    if (!fresh.planUsage) {
      throw new ExtensionError('You are signed in, but plan usage was not allowed. Sign in again with /login chatgpt and approve it.', 'no_plan_scope');
    }
    await pipe(streamResponses(fresh.access_token!, c, c.signal, 'ChatGPT'), c);
  },
  async signIn({ secrets, signal, open }) {
    const prev = record(secrets);
    // A stable id for this computer, made once and kept with the sign-in.
    const hostId = prev?.ext_agent_host_id ?? `urn:uuid:${randomUUID()}`;
    const rec = await login({ hostId, existing: prev?.client_id ? prev : undefined, onUrl: open, signal });
    return { secrets: asSecrets(rec), status: statusOf(rec) };
  },
  async signOut({ secrets }) {
    const rec = record(secrets);
    if (!rec?.access_token) throw new ExtensionError('You are not connected to ChatGPT.', 'not_signed_in');
    const { revoked } = await logout(rec);
    const next: ChatGptRecord = { ...rec, access_token: undefined, refresh_token: undefined, expires_at: undefined };
    return { secrets: asSecrets(next), status: statusOf(next), revoked };
  },
});
