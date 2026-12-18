// Fake DeepSeek + OpenAI + OpenAI sign-in + Claude server for tests.
// Exercises streaming, sign-in and error cases without touching the real services.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

/** A message's words, whether its content is text or a list of parts. */
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p.type === 'text' || p.type === 'input_text').map((p) => p.text).join('\n') : '');
/** How many pictures came with a message. */
const picturesOf = (c) => (Array.isArray(c) ? c.filter((p) => p.type === 'image_url' || p.type === 'input_image').length : 0);
const saidPictures = (n) => (n ? `\n\nYou sent ${n} picture${n === 1 ? '' : 's'}.` : '');

export async function startMock({ port = 0, delayMs = 15 } = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  const state = { codes: new Map(), refresh: new Map(), revoked: [], lastDeepSeekBody: null, lastResponsesBody: null, lastClaudeBody: null, lastClaudeBeta: null, tokenRequests: [] };
  let base = '';

  const sse = (res) => res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const readBody = (req) =>
    new Promise((resolve) => {
      let d = '';
      req.on('data', (c) => (d += c));
      req.on('end', () => resolve(d));
    });

  async function issueTokens(clientId, nonce, sub = 'user-123') {
    const idToken = await new SignJWT({ nonce, email: 'user@example.com' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer(`${base}/auth`)
      .setAudience(clientId)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);
    const refresh = `rt_${randomBytes(6).toString('hex')}`;
    state.refresh.set(refresh, clientId);
    return {
      access_token: `at_${randomBytes(6).toString('hex')}`,
      refresh_token: refresh,
      id_token: idToken,
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const p = url.pathname;

    // ---------- OpenAI sign-in ----------
    if (p === '/auth/.well-known/openid-configuration') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ issuer: `${base}/auth`, jwks_uri: `${base}/auth/jwks`, revocation_endpoint: `${base}/auth/revoke` }));
    }
    if (p === '/auth/jwks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ keys: [jwk] }));
    }
    if (p === '/auth/api/accounts/authorize') {
      // Act as if the user approved in the browser: redirect to the callback.
      const q = url.searchParams;
      const required = ['client_id', 'ext_agent_host_id', 'response_type', 'redirect_uri', 'scope', 'resource', 'state', 'nonce', 'code_challenge_method', 'code_challenge'];
      const missing = required.filter((k) => !q.get(k));
      if (missing.length) {
        res.writeHead(400);
        return res.end(`missing ${missing.join(',')}`);
      }
      const code = `code_${randomBytes(4).toString('hex')}`;
      const clientId = q.get('client_id') === 'dynamic_agent_client' ? `oaiapp_${randomBytes(4).toString('hex')}` : q.get('client_id');
      state.codes.set(code, { clientId, challenge: q.get('code_challenge'), redirect: q.get('redirect_uri'), nonce: q.get('nonce'), q: Object.fromEntries(q) });
      const cb = new URL(q.get('redirect_uri'));
      cb.searchParams.set('code', code);
      cb.searchParams.set('state', q.get('state'));
      if (q.get('client_id') === 'dynamic_agent_client') cb.searchParams.set('client_id', clientId);
      cb.searchParams.set('scope', q.get('scope'));
      res.writeHead(302, { Location: cb.toString() });
      return res.end();
    }
    if (p === '/auth/api/accounts/oauth/token' && req.method === 'POST') {
      const body = Object.fromEntries(new URLSearchParams(await readBody(req)));
      state.tokenRequests.push(body);
      res.setHeader('Content-Type', 'application/json');
      if (body.grant_type === 'authorization_code') {
        const c = state.codes.get(body.code);
        const challenge = createHash('sha256').update(body.code_verifier ?? '').digest('base64url');
        if (!c || c.clientId !== body.client_id || c.redirect !== body.redirect_uri || c.challenge !== challenge || body.resource !== 'https://api.openai.com/v1') {
          res.writeHead(400);
          return res.end(JSON.stringify({ error: 'invalid_grant' }));
        }
        state.codes.delete(body.code);
        res.writeHead(200);
        return res.end(JSON.stringify(await issueTokens(c.clientId, c.nonce)));
      }
      if (body.grant_type === 'refresh_token') {
        if (state.refresh.get(body.refresh_token) !== body.client_id) {
          res.writeHead(400);
          return res.end(JSON.stringify({ error: 'refresh_token_invalidated' }));
        }
        state.refresh.delete(body.refresh_token); // rotate the refresh token
        const next = `rt_${randomBytes(6).toString('hex')}`;
        state.refresh.set(next, body.client_id);
        res.writeHead(200);
        return res.end(JSON.stringify({ access_token: `at_${randomBytes(6).toString('hex')}`, refresh_token: next, expires_in: 3600, scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct' }));
      }
      res.writeHead(400);
      return res.end(JSON.stringify({ error: 'unsupported_grant_type' }));
    }
    if (p === '/auth/revoke' && req.method === 'POST') {
      state.revoked.push(Object.fromEntries(new URLSearchParams(await readBody(req))));
      res.writeHead(200);
      return res.end();
    }

    // ---------- DeepSeek ----------
    if (p === '/deepseek/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }, { id: 'deepseek-chat' }] }));
    }
    if (p === '/deepseek/chat/completions' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      state.lastDeepSeekBody = body;
      if (req.headers.authorization !== 'Bearer sk-test-deepseek') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Authentication Fails', type: 'authentication_error' } }));
      }
      sse(res);
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const chunk = (delta, extra = {}) => ({ id: 'x', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: null }], ...extra });
      const last = textOf(body.messages.at(-1)?.content);
      const pictures = picturesOf(body.messages.at(-1)?.content);
      if (body.thinking?.type === 'enabled') {
        for (const part of ['The user ', 'said hello. ', 'I will give ', 'a short, friendly ', 'answer and add ', 'a code example.']) {
          send(chunk({ reasoning_content: part }));
          await wait(delayMs);
        }
      }
      const answer = `Hello! **${body.model}** here.\n\nYou asked: _${last.slice(0, 40)}_${saidPictures(pictures)}\n\n\`\`\`ts\nconst greet = (name: string) => \`Hello, \${name}\`;\nconsole.log(greet('world'));\n\`\`\`\n\n- Point one\n- Point two`;
      // Asked for a formula, the reply has math the way models write it.
      const math = /formula/i.test(last) ? '\n\nA power series:\n\n\\[ \\sum_{n=0}^{+\\infty} a_n x^n \\]\n\nwhere \\(a_n\\) are numbers and $x$ is real; it costs $5 and $10.' : '';
      for (const part of (answer + math).match(/[\s\S]{1,12}/g)) {
        send(chunk({ content: part }));
        await wait(delayMs);
      }
      send({ id: 'x', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [], usage: { prompt_tokens: 1200, completion_tokens: 350, prompt_cache_hit_tokens: 1000, prompt_cache_miss_tokens: 200, completion_tokens_details: { reasoning_tokens: 120 } } });
      res.write('data: [DONE]\n\n');
      return res.end();
    }

    // ---------- OpenAI (ChatGPT plan and API key) ----------
    if (p === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (String(req.headers.authorization).startsWith('Bearer at_')) {
        return res.end(JSON.stringify({ models: [
          { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
          { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1 Sol', visibility: 'list' },
          { slug: 'internal-x', display_name: 'Hidden', visibility: 'hide' },
        ] }));
      }
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-6.2-sol', object: 'model' }, { id: 'gpt-6-realtime', object: 'model' }, { id: 'text-embedding-4', object: 'model' }] }));
    }
    if (p === '/v1/responses' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      state.lastResponsesBody = body;
      if (body.store !== false || body.stream !== true) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 'subscription_sharing_unsupported_capability', message: 'store/stream', param: 'store' } }));
      }
      sse(res);
      const send = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
      const last = textOf(body.input.at(-1)?.content);
      if (last.includes('limit')) {
        send({ type: 'response.failed', response: { id: 'r', status: 'failed', error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } } });
        return res.end();
      }
      if (last.includes('disconnect')) {
        send({ type: 'response.output_text.delta', delta: 'Half ' });
        return res.end(); // drop before response.completed
      }
      send({ type: 'response.created', response: { id: 'r', status: 'in_progress' } });
      for (const part of ['Answering ', 'with your ', 'ChatGPT ', 'plan: ', last.slice(0, 30), saidPictures(picturesOf(body.input.at(-1)?.content))].filter(Boolean)) {
        send({ type: 'response.output_text.delta', delta: part, item_id: 'i', output_index: 0, content_index: 0 });
        await wait(delayMs);
      }
      send({ type: 'response.completed', response: { id: 'r', status: 'completed', usage: { input_tokens: 40, output_tokens: 12, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
      return res.end();
    }

    // ---------- Claude ----------
    if (p.startsWith('/claude/')) {
      const claudeError = (status, type, message) => {
        // The SDK retries some errors; the test needs the first answer.
        res.writeHead(status, { 'Content-Type': 'application/json', 'x-should-retry': 'false' });
        return res.end(JSON.stringify({ type: 'error', error: { type, message } }));
      };
      if (req.headers.authorization !== 'Bearer sk-ant-test') return claudeError(401, 'authentication_error', 'invalid x-api-key');
      if (p === '/claude/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const model = (id, display_name, extra = {}) => ({ type: 'model', id, display_name, created_at: '2026-11-01T00:00:00Z', ...extra });
        const data = [
          model('claude-opus-6', 'Claude Opus 6', { capabilities: { image_input: { supported: true }, thinking: { supported: true, types: { adaptive: { supported: true } } } } }),
          model('claude-fable-5-2', 'Claude Fable 5.2'),
          model('claude-mythos-5-2', 'Claude Mythos 5.2'),
          model('claude-opus-5-5', 'Claude Opus 5.5'),
          model('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
          model('claude-haiku-5-5', 'Claude Haiku 5.5'),
          model('claude-opus-4-8', 'Claude Opus 4.8'),
          model('claude-haiku-4-5-20251001', 'Claude Haiku 4.5'),
        ];
        return res.end(JSON.stringify({ data, has_more: false, first_id: data[0].id, last_id: data.at(-1).id }));
      }
      if (p === '/claude/v1/messages' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        state.lastClaudeBody = body;
        state.lastClaudeBeta = req.headers['anthropic-beta'] ?? null;
        const lastContent = body.messages.at(-1)?.content;
        const last = textOf(lastContent);
        const pictures = Array.isArray(lastContent) ? lastContent.filter((b) => b.type === 'image').length : 0;
        if (last.includes('overloaded')) return claudeError(529, 'overloaded_error', 'Overloaded');
        const fellBack = last.includes('fallback');
        const served = fellBack ? 'claude-opus-4-8' : body.model;
        sse(res);
        const send = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
        const usage0 = { input_tokens: 500, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 1 };
        send({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: served, content: [], stop_reason: null, stop_sequence: null, usage: usage0 } });
        let index = 0;
        if (fellBack) {
          send({ type: 'content_block_start', index, content_block: { type: 'fallback', from: { model: body.model }, to: { model: served } } });
          send({ type: 'content_block_stop', index: index++ });
        }
        if (body.thinking?.type === 'adaptive' && body.thinking.display === 'summarized') {
          send({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
          for (const part of ['The person ', 'wants a short ', 'answer.']) {
            send({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: part } });
            await wait(delayMs);
          }
          send({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
          send({ type: 'content_block_stop', index: index++ });
        }
        const declined = last.includes('decline');
        const answer = declined ? 'I can' : `Hello from **${served}**.\n\nYou asked: _${last.slice(0, 40)}_${saidPictures(pictures)}`;
        send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        for (const part of answer.match(/[\s\S]{1,12}/g)) {
          send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
          await wait(delayMs);
        }
        send({ type: 'content_block_stop', index });
        const usage = { input_tokens: 500, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 300 };
        if (fellBack) {
          // The declined attempt is billed at its own model's prices, the answer at the fallback's.
          usage.iterations = [
            { type: 'message', model: body.model, input_tokens: 500, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0, output_tokens: 0 },
            { type: 'fallback_message', model: served, input_tokens: 500, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 300 },
          ];
        }
        send({ type: 'message_delta', delta: { stop_reason: declined ? 'refusal' : 'end_turn', stop_sequence: null, stop_details: declined ? { type: 'refusal', category: 'cyber', explanation: null } : null }, usage });
        send({ type: 'message_stop' });
        return res.end();
      }
      return claudeError(404, 'not_found_error', `Not found: ${p}`);
    }

    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return { base, state, close: () => new Promise((r) => server.close(r)) };
}

// When run directly, listen as a separate process (for the UI check).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const m = await startMock({ port: Number(process.env.PORT ?? 0), delayMs: Number(process.env.DELAY ?? 40) });
  console.log(m.base);
}
