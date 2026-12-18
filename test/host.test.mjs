import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startMock } from './mock-server.mjs';

let mock, prov, siwc, pricing, store;

before(async () => {
  mock = await startMock({ delayMs: 1 });
  process.env.DIPTYCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'diptych-test-'));
  process.env.DIPTYCH_DEEPSEEK_BASE_URL = `${mock.base}/deepseek`;
  process.env.DIPTYCH_OPENAI_BASE_URL = `${mock.base}/v1`;
  process.env.DIPTYCH_OPENAI_AUTH_BASE = `${mock.base}/auth`;
  process.env.DIPTYCH_CLAUDE_BASE_URL = `${mock.base}/claude`;
  prov = await import('../packages/host/dist/providers/index.js');
  siwc = await import('../packages/host/dist/auth/siwc.js');
  pricing = await import('../packages/host/dist/core/pricing.js');
  store = await import('../packages/host/dist/core/store.js');
});
after(async () => {
  await mock.close();
  fs.rmSync(process.env.DIPTYCH_HOME, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

const req = (over = {}) => ({
  model: 'deepseek-flash',
  messages: [{ role: 'user', content: 'Hello, how are you?', createdAt: '' }],
  system: 'Keep it short.',
  thinking: true,
  effort: 'high',
  ...over,
});

async function collect(gen) {
  const out = { text: '', reasoning: '', usage: undefined, cost: undefined, done: false };
  for await (const ev of gen) {
    if (ev.type === 'text') out.text += ev.text;
    if (ev.type === 'reasoning') out.reasoning += ev.text;
    if (ev.type === 'usage') {
      out.usage = ev.usage;
      out.cost = ev.costUsd;
    }
    if (ev.type === 'done') out.done = true;
  }
  return out;
}

const save = () => {};

test('DeepSeek: streaming, usage and cost with thinking on', async () => {
  const creds = { deepseek: { apiKey: 'sk-test-deepseek' } };
  const r = await collect(prov.streamChat('deepseek', creds, save, req(), new AbortController().signal));
  assert.match(r.reasoning, /said hello/);
  assert.match(r.text, /deepseek-flash/);
  assert.equal(r.usage.inputTokens, 1200);
  assert.equal(r.usage.cachedInputTokens, 1000);
  assert.ok(r.cost > 0 && r.cost < 0.01, `cost: ${r.cost}`);
  assert.ok(r.done);
  const b = mock.state.lastDeepSeekBody;
  assert.deepEqual(b.thinking, { type: 'enabled' });
  assert.equal(b.reasoning_effort, 'high');
  assert.deepEqual(b.stream_options, { include_usage: true });
  assert.equal(b.messages[0].role, 'system');
});

test('DeepSeek: effort is not sent with thinking off', async () => {
  const creds = { deepseek: { apiKey: 'sk-test-deepseek' } };
  const r = await collect(prov.streamChat('deepseek', creds, save, req({ thinking: false, model: 'deepseek-v4-pro' }), new AbortController().signal));
  assert.equal(r.reasoning, '');
  assert.deepEqual(mock.state.lastDeepSeekBody.thinking, { type: 'disabled' });
  assert.equal(mock.state.lastDeepSeekBody.reasoning_effort, undefined);
});

test('DeepSeek: a wrong key gives a clear error', async () => {
  const creds = { deepseek: { apiKey: 'wrong' } };
  await assert.rejects(collect(prov.streamChat('deepseek', creds, save, req(), new AbortController().signal)), /API key is invalid/);
});

test('DeepSeek: the model list hides retired names', async () => {
  const models = await prov.listModels('deepseek', { deepseek: { apiKey: 'sk-test-deepseek' } }, save);
  const ids = models.map((m) => m.id);
  assert.ok(ids.includes('deepseek-flash') && ids.includes('deepseek-v4-pro'));
  assert.ok(!ids.includes('deepseek-chat'));
});

let record;
test('Sign in with ChatGPT: registration, PKCE, ID token verification', async () => {
  let authUrl;
  record = await siwc.login({
    hostId: 'urn:uuid:test-host',
    onUrl: (u) => (authUrl = u),
    // Instead of a browser: open the authorize URL and follow the redirect to the callback.
    openBrowser: async (u) => {
      const r = await fetch(u, { redirect: 'manual' });
      await fetch(r.headers.get('location'));
    },
  });
  const q = new URL(authUrl).searchParams;
  assert.equal(q.get('client_id'), 'dynamic_agent_client');
  assert.equal(q.get('agent_name_hint'), 'Diptych');
  assert.equal(q.get('ext_agent_host_id'), 'urn:uuid:test-host');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.match(q.get('scope'), /chatgpt\.tokens\.use\.direct/);
  assert.match(record.client_id, /^oaiapp_/);
  assert.equal(record.planUsage, true);
  assert.equal(record.email, 'user@example.com');
  assert.equal(record.sub, 'user-123');
  const tr = mock.state.tokenRequests.at(-1);
  assert.equal(tr.grant_type, 'authorization_code');
  assert.equal(tr.client_id, record.client_id);
});

test('ChatGPT: signing in again reuses client_id and sends id_token_hint', async () => {
  let authUrl;
  const again = await siwc.login({
    hostId: 'urn:uuid:test-host',
    existing: record,
    onUrl: (u) => (authUrl = u),
    openBrowser: async (u) => {
      const r = await fetch(u, { redirect: 'manual' });
      await fetch(r.headers.get('location'));
    },
  });
  const q = new URL(authUrl).searchParams;
  assert.equal(q.get('client_id'), record.client_id);
  assert.equal(q.get('agent_name_hint'), null);
  assert.ok(q.get('id_token_hint'));
  assert.equal(again.client_id, record.client_id);
  record = again;
});

test('ChatGPT: an expired token is refreshed and the refresh token rotates', async () => {
  let saved;
  const expired = { ...record, expires_at: Date.now() - 1000 };
  const fresh = await siwc.ensureFresh(expired, (r) => (saved = r));
  assert.notEqual(fresh.access_token, record.access_token);
  assert.notEqual(fresh.refresh_token, record.refresh_token);
  assert.equal(saved.refresh_token, fresh.refresh_token);
  const tr = mock.state.tokenRequests.at(-1);
  assert.equal(tr.grant_type, 'refresh_token');
  assert.equal(tr.client_id, record.client_id);
  record = fresh;
});

test('ChatGPT plan streaming: store=false, stream=true, instructions', async () => {
  const creds = { chatgpt: record };
  const r = await collect(prov.streamChat('chatgpt', creds, save, req({ model: 'gpt-6.2-sol' }), new AbortController().signal));
  assert.match(r.text, /Answering with your ChatGPT plan/);
  assert.equal(r.usage.inputTokens, 40);
  assert.equal(r.cost, undefined);
  const b = mock.state.lastResponsesBody;
  assert.equal(b.store, false);
  assert.equal(b.stream, true);
  assert.equal(b.instructions, 'Keep it short.');
  assert.ok(b.input.every((m) => m.role !== 'system'));
});

test('ChatGPT: the usage limit error links to the usage page', async () => {
  const creds = { chatgpt: record };
  const r = req({ model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'limit test', createdAt: '' }] });
  await assert.rejects(collect(prov.streamChat('chatgpt', creds, save, r, new AbortController().signal)), /chatgpt\.com\/settings\/usage/);
});

test('ChatGPT: a stream that drops before completion is an error', async () => {
  const creds = { chatgpt: record };
  const r = req({ model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'please disconnect', createdAt: '' }] });
  await assert.rejects(collect(prov.streamChat('chatgpt', creds, save, r, new AbortController().signal)), /before the response completed/);
});

test('ChatGPT: the model list hides hidden models', async () => {
  const models = await prov.listModels('chatgpt', { chatgpt: record }, save);
  assert.deepEqual(models.map((m) => m.id), ['gpt-6.2-sol', 'gpt-6.1-sol']);
});

test('OpenAI API key: only chat models are listed', async () => {
  const models = await prov.listModels('openai', { openai: { apiKey: 'sk-openai' } }, save);
  assert.deepEqual(models.map((m) => m.id), ['gpt-6.2-sol']);
});

test('ChatGPT sign-out: the refresh token is revoked', async () => {
  const r = await siwc.logout(record);
  assert.equal(r.revoked, true);
  const rv = mock.state.revoked.at(-1);
  assert.equal(rv.token_type_hint, 'refresh_token');
  assert.equal(rv.client_id, record.client_id);
});

test('DeepSeek pricing: full price at peak hours, half price otherwise', () => {
  const u = { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 0 };
  const peak = pricing.deepseekCost('deepseek-flash', u, new Date('2026-12-14T07:00:00Z')); // Monday 07:00 UTC
  const off = pricing.deepseekCost('deepseek-flash', u, new Date('2026-12-13T07:00:00Z')); // Sunday
  assert.equal(Number(peak.toFixed(4)), 1.5);
  assert.equal(Number(off.toFixed(4)), 0.75);
  assert.equal(pricing.deepseekCost('unknown-model', u), undefined);
});

// ---------- Claude ----------

const claude = { claude: { apiKey: 'sk-ant-test' } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/3GZ3KQAAAABJRU5ErkJggg==', 'base64');
const ask = (content, files) => ({ role: 'user', content, createdAt: '', ...(files ? { files } : {}) });
const close = (a, b) => Math.abs(a - b) < 1e-9;

/** Every event up to the end or the error, and the error. */
async function events(gen) {
  const out = [];
  try {
    for await (const ev of gen) out.push(ev);
  } catch (err) {
    return { out, err };
  }
  return { out };
}

test('Claude: the model list has the current models first, then newer ones, and leaves the rest out', async () => {
  const list = await prov.listModels('claude', claude, save);
  assert.deepEqual(list.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-6']);
  assert.ok(list.every((m) => m.provider === 'claude' && m.images === true && m.thinking === true));
  assert.equal(list.at(-1).note, 'new');
  assert.equal(list[0].label, 'Claude Opus 5.5');
  assert.deepEqual(await prov.listModels('claude', {}, save), []);
  await assert.rejects(prov.listModels('claude', { claude: { apiKey: 'sk-ant-wrong' } }, save), /Claude: the API key is invalid or not authorized \(401\)\./);
  assert.equal(prov.imageSupport('claude', 'claude-haiku-5-5').images, true);
});

test('Claude: thinking, effort, the cache, pictures and text files go in the request; the cost counts cache writes and reads', async () => {
  const files = [
    { name: 'dot.png', type: 'image/png', kind: 'image', data: PNG },
    { name: 'notes.md', type: 'text/markdown', kind: 'text', data: Buffer.from('# Notes\nline one') },
  ];
  const r = await collect(prov.streamChat('claude', claude, save, req({ model: 'claude-opus-5-5', effort: 'max', messages: [ask('What is in these?', files)] }), new AbortController().signal));
  assert.match(r.reasoning, /wants a short answer/);
  assert.match(r.text, /claude-opus-5-5/);
  assert.match(r.text, /You sent 1 picture\./);
  assert.deepEqual(r.usage, { inputTokens: 3500, outputTokens: 300, cachedInputTokens: 2000 });
  // 500 input, 1000 cache writes, 2000 cache reads and 300 output tokens at Opus 5.5's prices.
  assert.ok(close(r.cost, (500 * 4 + 1000 * 5 + 2000 * 0.2 + 300 * 20) / 1e6), `cost: ${r.cost}`);
  assert.ok(r.done);
  const b = mock.state.lastClaudeBody;
  assert.equal(b.stream, true);
  assert.equal(b.max_tokens, 64000);
  assert.equal(b.system, 'Keep it short.');
  assert.deepEqual(b.cache_control, { type: 'ephemeral' });
  assert.deepEqual(b.thinking, { type: 'adaptive', display: 'summarized' });
  assert.deepEqual(b.output_config, { effort: 'max' });
  assert.equal(b.fallbacks, 'default');
  assert.match(mock.state.lastClaudeBeta, /server-side-fallback-2026-07-01/);
  const [picture, words] = b.messages[0].content;
  assert.deepEqual(picture, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } });
  assert.equal(words.type, 'text');
  assert.match(words.text, /^<file name="notes.md">\n# Notes\nline one\n<\/file>\n\nWhat is in these\?$/);
});

test('Claude: thinking is turned off the way each model allows', async () => {
  const off = async (model) => {
    await collect(prov.streamChat('claude', claude, save, req({ model, thinking: false }), new AbortController().signal));
    const b = mock.state.lastClaudeBody;
    return { thinking: b.thinking, output_config: b.output_config, fallbacks: b.fallbacks, beta: mock.state.lastClaudeBeta };
  };
  assert.deepEqual(await off('claude-haiku-5-5'), { thinking: { type: 'disabled' }, output_config: undefined, fallbacks: undefined, beta: null });
  // Only Sonnet 5.5 takes between_tools, so no other model may take over.
  assert.deepEqual(await off('claude-sonnet-5-5'), { thinking: { type: 'between_tools' }, output_config: undefined, fallbacks: undefined, beta: null });
  // Opus 5.5 always thinks: as little as it can, out of sight.
  const opus = await off('claude-opus-5-5');
  assert.deepEqual([opus.thinking, opus.output_config, opus.fallbacks], [undefined, { effort: 'low' }, 'default']);
  // A model this app does not know yet gets the request every current model takes.
  await collect(prov.streamChat('claude', claude, save, req({ model: 'claude-opus-6', effort: 'low' }), new AbortController().signal));
  assert.deepEqual([mock.state.lastClaudeBody.thinking, mock.state.lastClaudeBody.output_config, mock.state.lastClaudeBody.fallbacks], [{ type: 'adaptive', display: 'summarized' }, { effort: 'low' }, undefined]);
});

test('Claude: errored replies and empty words are left out of the history; earlier pictures stay', async () => {
  const messages = [
    ask('Look', [{ name: 'dot.png', type: 'image/png', kind: 'image', data: PNG }]),
    { role: 'assistant', content: 'Half an answer', error: 'Stopped.', createdAt: '' },
    ask('   '),
    { role: 'assistant', content: 'A dot.', createdAt: '' },
    ask('And now?'),
  ];
  await collect(prov.streamChat('claude', claude, save, req({ model: 'claude-sonnet-5-5', messages }), new AbortController().signal));
  const sent = mock.state.lastClaudeBody.messages;
  assert.deepEqual(sent.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(sent[0].content[0].type, 'image');
  assert.equal(sent[0].content[1].text, 'Look');
  assert.equal(sent[1].content, 'A dot.');
});

test('Claude: a declined answer, another model taking over, and errors', async () => {
  const signal = () => new AbortController().signal;
  const declined = await events(prov.streamChat('claude', claude, save, req({ model: 'claude-opus-5-5', messages: [ask('please decline this')] }), signal()));
  assert.equal(declined.err?.code, 'refusal');
  assert.match(declined.err.message, /^Claude declined to answer this\./);
  assert.ok(declined.out.some((e) => e.type === 'usage'), 'a declined answer still counts its tokens');

  // Opus 5.5 declines and Opus 4.8 answers: each attempt at its own model's prices.
  const r = await events(prov.streamChat('claude', claude, save, req({ model: 'claude-opus-5-5', messages: [ask('fallback please')] }), signal()));
  assert.equal(r.err, undefined);
  const usage = r.out.find((e) => e.type === 'usage');
  assert.equal(usage.model, 'claude-opus-4-8');
  assert.deepEqual(usage.usage, { inputTokens: 5000, outputTokens: 300, cachedInputTokens: 2000 });
  const expected = (500 * 4 + 1000 * 5) / 1e6 + (500 * 5 + 1000 * 6.25 + 2000 * 0.5 + 300 * 25) / 1e6;
  assert.ok(close(usage.costUsd, expected), `cost: ${usage.costUsd}`);
  // No one took over: the reply does not name another model.
  const plain = await events(prov.streamChat('claude', claude, save, req({ model: 'claude-haiku-5-5' }), signal()));
  assert.equal(plain.out.find((e) => e.type === 'usage').model, undefined);

  await assert.rejects(collect(prov.streamChat('claude', claude, save, req({ model: 'claude-opus-5-5', messages: [ask('overloaded?')] }), signal())), /Claude is overloaded right now \(529\)/);
  await assert.rejects(collect(prov.streamChat('claude', { claude: { apiKey: 'sk-ant-wrong' } }, save, req({ model: 'claude-opus-5-5' }), signal())), (e) => e.status === 401 && !e.message.includes('sk-ant'));
  await assert.rejects(collect(prov.streamChat('claude', {}, save, req({ model: 'claude-opus-5-5' }), signal())), /No Claude API key\. Add one with \/key claude\./);

  // Stopping mid-answer.
  const ctrl = new AbortController();
  const stopped = await events(
    (async function* () {
      for await (const ev of prov.streamChat('claude', claude, save, req({ model: 'claude-haiku-5-5', thinking: false }), ctrl.signal)) {
        yield ev;
        if (ev.type === 'text') ctrl.abort();
      }
    })(),
  );
  assert.equal(stopped.err?.code, 'aborted');
});

test('Claude pricing: dated ids, the long-prompt rate of Haiku 5.5, unknown models', () => {
  const t = { input: 1_000_000, cacheWrite: 0, cacheRead: 0, output: 1_000_000 };
  assert.ok(close(pricing.claudeCost('claude-opus-5-5', t), 24));
  assert.ok(close(pricing.claudeCost('claude-haiku-4-5-20251001', t), 6));
  assert.ok(close(pricing.claudeCost('claude-haiku-5-5', { input: 60_000, cacheWrite: 20_000, cacheRead: 20_000, output: 1000 }), (60_000 * 0.1 + 20_000 * 0.125 + 20_000 * 0.01 + 1000 * 0.5) / 1e6));
  // Over 100K prompt tokens, counting cache writes and reads, every rate goes up.
  assert.ok(close(pricing.claudeCost('claude-haiku-5-5', { input: 60_000, cacheWrite: 20_000, cacheRead: 20_001, output: 1000 }), (60_000 * 0.5 + 20_000 * 0.625 + 20_001 * 0.05 + 1000 * 2.5) / 1e6));
  assert.equal(pricing.claudeCost('claude-unknown', t), undefined);
});

// ---------- Data files ----------

const home = () => process.env.DIPTYCH_HOME;
const backups = (name) => fs.readdirSync(home()).filter((f) => f.startsWith(`${name}.corrupt-`));
function resetHome() {
  for (const f of fs.readdirSync(home())) fs.rmSync(path.join(home(), f), { recursive: true, force: true });
  store.takeStoreWarnings();
}

test('Store: a missing file starts fresh without a warning', () => {
  resetHome();
  const s = store.loadSettings();
  assert.equal(s.provider, 'deepseek');
  assert.match(s.hostId, /^urn:uuid:/);
  assert.deepEqual(store.loadCredentials(), {});
  assert.deepEqual(store.takeStoreWarnings(), []);
});

test('Store: a damaged settings file is set aside, not overwritten', () => {
  resetHome();
  const damaged = '{"provider": "chatgpt", "model":';
  fs.writeFileSync(path.join(home(), 'settings.json'), damaged);
  const s = store.loadSettings();
  assert.equal(s.provider, 'deepseek');
  const [backup] = backups('settings.json');
  assert.ok(backup, 'backup file exists');
  assert.equal(fs.readFileSync(path.join(home(), backup), 'utf8'), damaged);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(home(), 'settings.json'), 'utf8')));
  const w = store.takeStoreWarnings();
  assert.equal(w.length, 1);
  assert.match(w[0], /settings\.json was damaged/);
  assert.ok(w[0].includes(backup));
});

test('Store: damaged credentials survive saving new keys, and the warning shows no secrets', () => {
  resetHome();
  const damaged = '{"deepseek": {"apiKey": "sk-real-secret';
  fs.writeFileSync(path.join(home(), 'credentials.json'), damaged);
  assert.deepEqual(store.loadCredentials(), {});
  store.saveCredentials({ openai: { apiKey: 'sk-new' } });
  const [backup] = backups('credentials.json');
  assert.equal(fs.readFileSync(path.join(home(), backup), 'utf8'), damaged);
  assert.equal(store.loadCredentials().openai.apiKey, 'sk-new');
  const w = store.takeStoreWarnings().join(' ');
  assert.match(w, /credentials\.json was damaged/);
  assert.ok(!w.includes('sk-real'));
});

test('Store: JSON that is not an object counts as damaged', () => {
  resetHome();
  fs.writeFileSync(path.join(home(), 'credentials.json'), 'null');
  assert.deepEqual(store.loadCredentials(), {});
  assert.equal(backups('credentials.json').length, 1);
});

test('Store: a damaged chat is set aside and the other chats still load', () => {
  resetHome();
  const chat = store.newChat();
  chat.title = 'Kept';
  chat.messages.push({ role: 'user', content: 'hi', createdAt: chat.createdAt });
  store.saveChat(chat);
  fs.writeFileSync(path.join(home(), 'chats', 'broken.json'), '{"id": "broken", "messa');
  const chats = store.listChats();
  assert.deepEqual(chats.map((c) => c.title), ['Kept']);
  assert.equal(fs.readdirSync(path.join(home(), 'chats')).filter((f) => f.startsWith('broken.json.corrupt-')).length, 1);
  assert.match(store.takeStoreWarnings().join(' '), /broken\.json was damaged/);
});
