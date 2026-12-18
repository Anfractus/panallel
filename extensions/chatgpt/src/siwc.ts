/**
 * Sign in with ChatGPT: the flow for open-source, locally running apps.
 * Docs: developers.openai.com/siwc/token-sharing-open-source
 *
 * Flow: OAuth (PKCE) in the browser → callback on 127.0.0.1 → exchange the code
 * for tokens → verify the ID token against OpenAI's JWKS → if the
 * chatgpt.tokens.use.direct scope was granted, the ChatGPT plan can be used here.
 */
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ExtensionError } from '@diptych/extension';

const APP_DISPLAY_NAME = 'Diptych';

/** A ChatGPT sign-in, as kept with Diptych. */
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

const AUTH_BASE = process.env.DIPTYCH_OPENAI_AUTH_BASE ?? 'https://auth.openai.com';
export const OPENAI_RESOURCE = 'https://api.openai.com/v1';
const AUTHORIZE_URL = `${AUTH_BASE}/api/accounts/authorize`;
const TOKEN_URL = `${AUTH_BASE}/api/accounts/oauth/token`;
const DISCOVERY_URL = `${AUTH_BASE}/.well-known/openid-configuration`;
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const CALLBACK_PATH = '/auth/callback';
const PREFERRED_PORT = 1455;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const REFRESH_TERMINAL = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

interface Discovery {
  issuer: string;
  jwks_uri: string;
  revocation_endpoint?: string;
}

let discoveryCache: Discovery | undefined;
async function discovery(): Promise<Discovery> {
  if (discoveryCache) return discoveryCache;
  const res = await fetch(DISCOVERY_URL);
  if (!res.ok) throw new ExtensionError(`Could not load the OpenAI sign-in configuration (HTTP ${res.status}).`);
  discoveryCache = (await res.json()) as Discovery;
  return discoveryCache;
}

const b64url = (buf: Buffer) => buf.toString('base64url');

function pkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

async function postForm(url: string, body: Record<string, string>) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(body).toString(),
  });
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { detail: text };
  }
  return { ok: res.ok, status: res.status, json };
}

function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

const DONE_HTML = (ok: boolean, msg: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${APP_DISPLAY_NAME}</title>
<body style="font-family:system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h2>${ok ? '✓ Signed in' : '✗ Sign-in failed'}</h2><p>${msg}</p></div></body></html>`;

async function validateIdToken(idToken: string, clientId: string, nonce: string) {
  const d = await discovery();
  const jwks = createRemoteJWKSet(new URL(d.jwks_uri));
  const { payload } = await jwtVerify(idToken, jwks, { issuer: d.issuer, audience: clientId });
  if (payload.nonce !== nonce) throw new ExtensionError('Identity could not be verified (nonce mismatch).');
  if (!payload.sub) throw new ExtensionError('Identity could not be verified (missing sub).');
  return { sub: String(payload.sub), email: typeof payload.email === 'string' ? payload.email : undefined };
}

export interface LoginOptions {
  hostId: string;
  /** The saved account record, if any (for signing in again). */
  existing?: ChatGptRecord;
  /** Called with the sign-in URL, so the user can open it by hand if the browser doesn't open. */
  onUrl?: (url: string) => void;
  openBrowser?: (url: string) => Promise<unknown>;
  signal?: AbortSignal;
}

export async function login(opts: LoginOptions): Promise<ChatGptRecord> {
  const reauth = Boolean(opts.existing?.client_id);
  const { verifier, challenge } = pkce();
  const state = b64url(randomBytes(16));
  const nonce = b64url(randomBytes(16));

  let settle!: { resolve: (v: { code: string; clientId?: string; scope?: string }) => void; reject: (e: Error) => void };
  const callback = new Promise<{ code: string; clientId?: string; scope?: string }>((resolve, reject) => {
    settle = { resolve, reject };
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end();
      return;
    }
    const q = url.searchParams;
    // Check state first: don't accept responses meant for another tab.
    if (q.get('state') !== state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(DONE_HTML(false, 'Invalid request (state).'));
      settle.reject(new ExtensionError('The sign-in response could not be verified (state mismatch).'));
      return;
    }
    const err = q.get('error');
    if (err) {
      const msg = err === 'access_denied' ? 'Permission was not granted.' : `Error: ${err}`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(DONE_HTML(false, msg));
      settle.reject(new ExtensionError(err === 'access_denied' ? 'Permission was not granted during ChatGPT sign-in.' : `ChatGPT sign-in failed: ${err}`, err));
      return;
    }
    const code = q.get('code');
    if (!code) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(DONE_HTML(false, 'No code was received.'));
      settle.reject(new ExtensionError('ChatGPT sign-in returned no code.'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(DONE_HTML(true, 'You can go back to your terminal.'));
    settle.resolve({ code, clientId: q.get('client_id') ?? undefined, scope: q.get('scope') ?? undefined });
  });

  let port: number;
  try {
    port = await listen(server, PREFERRED_PORT);
  } catch {
    port = await listen(server, 0); // if 1455 is taken, use any free port
  }
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;

  const params = new URLSearchParams({
    client_id: reauth ? opts.existing!.client_id : 'dynamic_agent_client',
    ext_agent_host_id: opts.hostId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPES,
    resource: OPENAI_RESOURCE,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  if (!reauth) params.set('agent_name_hint', APP_DISPLAY_NAME);
  if (reauth && opts.existing?.id_token) params.set('id_token_hint', opts.existing.id_token);
  if (reauth && opts.existing?.email) params.set('login_hint', opts.existing.email);
  const authUrl = `${AUTHORIZE_URL}?${params.toString()}`;

  const timer = setTimeout(() => settle.reject(new ExtensionError('ChatGPT sign-in timed out (5 min).')), LOGIN_TIMEOUT_MS);
  const onAbort = () => settle.reject(new ExtensionError('ChatGPT sign-in was cancelled.'));
  opts.signal?.addEventListener('abort', onAbort);

  try {
    // The listener is ready; now open the browser.
    opts.onUrl?.(authUrl);
    if (opts.openBrowser) opts.openBrowser(authUrl).catch(() => undefined);

    const cb = await callback;
    let clientId: string;
    if (reauth) {
      if (cb.clientId && cb.clientId !== opts.existing!.client_id) {
        throw new ExtensionError('Sign-in returned a different app registration; rejected for safety.');
      }
      clientId = opts.existing!.client_id;
    } else {
      if (!cb.clientId) throw new ExtensionError('OpenAI did not return an app id (client_id).');
      clientId = cb.clientId;
    }

    const tok = await postForm(TOKEN_URL, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code: cb.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: OPENAI_RESOURCE,
    });
    if (!tok.ok) {
      const code = tok.json.error ?? tok.json.detail;
      throw new ExtensionError(
        code === 'invalid_grant' ? 'The sign-in code is invalid or expired. Please try again.' : `Could not get a token: ${code ?? `HTTP ${tok.status}`}`,
        code,
      );
    }
    const t = tok.json;
    if (!t.id_token || !t.access_token) throw new ExtensionError('OpenAI returned incomplete tokens.');
    const identity = await validateIdToken(t.id_token, clientId, nonce);
    if (reauth && opts.existing?.sub && opts.existing.sub !== identity.sub) {
      throw new ExtensionError('You signed in with a different ChatGPT account. Sign out first with /logout chatgpt.');
    }
    const scopes = String(t.scope ?? cb.scope ?? '').split(/\s+/).filter(Boolean);
    const now = Date.now();
    return {
      client_id: clientId,
      ext_agent_host_id: opts.hostId,
      id_token: t.id_token,
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      expires_in: t.expires_in,
      expires_at: t.expires_in ? now + Number(t.expires_in) * 1000 : undefined,
      scopes,
      saved_at: new Date(now).toISOString(),
      sub: identity.sub,
      email: identity.email,
      planUsage: scopes.includes(PLAN_SCOPE),
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
    server.close();
  }
}

let refreshing: Promise<ChatGptRecord> | undefined;

/** Refreshes the access token when it is about to expire. Only one refresh runs at a time. */
export async function ensureFresh(rec: ChatGptRecord, save: (r: ChatGptRecord) => void): Promise<ChatGptRecord> {
  if (!rec.access_token) throw new ExtensionError('No ChatGPT session. Sign in with /login chatgpt.', 'not_signed_in');
  if (!rec.expires_at || rec.expires_at - 60_000 > Date.now()) return rec;
  if (!rec.refresh_token) throw new ExtensionError('Your ChatGPT session expired. Sign in again with /login chatgpt.', 'expired');
  if (!refreshing) {
    refreshing = (async () => {
      const r = await postForm(TOKEN_URL, {
        grant_type: 'refresh_token',
        client_id: rec.client_id,
        refresh_token: rec.refresh_token!,
        resource: OPENAI_RESOURCE,
      });
      if (!r.ok) {
        const code = r.json.error ?? r.json.detail;
        if (REFRESH_TERMINAL.has(code)) {
          // Clear the unusable tokens; keep client_id and id_token for signing in again.
          const cleared: ChatGptRecord = { ...rec, access_token: undefined, refresh_token: undefined, expires_at: undefined };
          save(cleared);
          throw new ExtensionError('Your ChatGPT session ended. Sign in again with /login chatgpt.', code);
        }
        throw new ExtensionError(`Could not refresh your ChatGPT session: ${code ?? `HTTP ${r.status}`}`, code);
      }
      const t = r.json;
      const now = Date.now();
      // Access token, expiry, scopes and the rotated refresh token always change together.
      const next: ChatGptRecord = {
        ...rec,
        access_token: t.access_token,
        refresh_token: t.refresh_token ?? rec.refresh_token,
        expires_in: t.expires_in,
        expires_at: t.expires_in ? now + Number(t.expires_in) * 1000 : undefined,
        scopes: t.scope ? String(t.scope).split(/\s+/) : rec.scopes,
        saved_at: new Date(now).toISOString(),
      };
      next.planUsage = (next.scopes ?? []).includes(PLAN_SCOPE);
      save(next);
      return next;
    })().finally(() => {
      refreshing = undefined;
    });
  }
  return refreshing;
}

/** Revokes the refresh token. Local tokens are cleared even if revocation isn't confirmed. */
export async function logout(rec: ChatGptRecord): Promise<{ revoked: boolean }> {
  if (!rec.refresh_token) return { revoked: true };
  try {
    const d = await discovery();
    if (!d.revocation_endpoint) return { revoked: false };
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await postForm(d.revocation_endpoint, { token: rec.refresh_token, token_type_hint: 'refresh_token', client_id: rec.client_id });
      if (r.ok) return { revoked: true };
      if (r.status < 500) return { revoked: false };
      await new Promise((res) => setTimeout(res, 500 * 2 ** attempt));
    }
  } catch {
    // network error
  }
  return { revoked: false };
}
