import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startMock } from './mock-server.mjs';

let mock, prov, siwc, pricing, commands, store;

before(async () => {
  mock = await startMock({ delayMs: 1 });
  process.env.PANALLEL_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'panallel-test-'));
  process.env.PANALLEL_DEEPSEEK_BASE_URL = `${mock.base}/deepseek`;
  process.env.PANALLEL_OPENAI_BASE_URL = `${mock.base}/v1`;
  process.env.PANALLEL_OPENAI_AUTH_BASE = `${mock.base}/auth`;
  prov = await import('../dist/providers/index.js');
  siwc = await import('../dist/auth/siwc.js');
  pricing = await import('../dist/core/pricing.js');
  commands = await import('../dist/core/commands.js');
  store = await import('../dist/core/store.js');
});
after(() => mock.close());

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
  assert.equal(q.get('agent_name_hint'), 'Panallel');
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

test('Commands are parsed', () => {
  assert.deepEqual(commands.parseCommand('/think off'), { kind: 'thinking', value: false });
  assert.deepEqual(commands.parseCommand('/Login ChatGPT'), { kind: 'login' });
  assert.deepEqual(commands.parseCommand('/effort high'), { kind: 'effort', value: 'high' });
  assert.deepEqual(commands.parseCommand('/key openai'), { kind: 'key', provider: 'openai' });
  assert.deepEqual(commands.parseCommand('/system Be brief.  Use lists.'), { kind: 'system', text: 'Be brief.  Use lists.' });
  assert.deepEqual(commands.parseCommand('/currency eur 0,92'), { kind: 'currency', value: { code: 'EUR', rate: 0.92 } });
  assert.deepEqual(commands.parseCommand('/currency off'), { kind: 'currency', value: null });
  assert.equal(commands.parseCommand('/currency XYZ1 2').kind, 'error');
  assert.equal(commands.parseCommand('/effort extreme').kind, 'error');
  assert.equal(commands.parseCommand('hello'), undefined);
  assert.equal(commands.parseCommand('/unknown').kind, 'error');
});

test('Costs can also be shown in a local currency', () => {
  assert.equal(pricing.formatCost(0.5), '$0.500');
  assert.equal(pricing.formatCost(0.5, { code: 'EUR', rate: 0.9 }), '$0.500 (€0.45)');
  assert.equal(pricing.formatCost(0.0002, { code: 'EUR', rate: 0.92 }), '$0.0002 (€0.0002)');
});

// ---------- Data files ----------

const home = () => process.env.PANALLEL_HOME;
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
