import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-server.mjs';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const built = (name) => path.join(repo, 'extensions', name, 'dist');

let mock, siwc, deepseekPricing, claudePricing, store, protocol, Extensions;
/** The registry the provider tests chat through, with what it keeps and tells. */
let reg;
let creds = {};
const signIns = [];

before(async () => {
  mock = await startMock({ delayMs: 1 });
  process.env.DIPTYCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'diptych-test-'));
  process.env.DIPTYCH_DEEPSEEK_BASE_URL = `${mock.base}/deepseek`;
  process.env.DIPTYCH_OPENAI_BASE_URL = `${mock.base}/v1`;
  process.env.DIPTYCH_OPENAI_AUTH_BASE = `${mock.base}/auth`;
  process.env.DIPTYCH_CLAUDE_BASE_URL = `${mock.base}/claude`;
  // A key in the person's own environment: no extension may see it.
  process.env.ANTHROPIC_API_KEY = 'sk-ant-from-the-environment';
  siwc = await import('../extensions/chatgpt/lib/siwc.js');
  deepseekPricing = await import('../extensions/deepseek/lib/pricing.js');
  claudePricing = await import('../extensions/claude/lib/pricing.js');
  store = await import('../packages/host/dist/core/store.js');
  protocol = await import('../packages/protocol/dist/index.js');
  ({ Extensions } = await import('../packages/host/dist/extensions/registry.js'));
  reg = newRegistry();
  for (const name of ['deepseek', 'chatgpt', 'openai', 'claude', 'example']) await reg.addLocal(built(name));
});
after(async () => {
  await reg?.stopAll();
  await mock.close();
  delete process.env.ANTHROPIC_API_KEY;
  fs.rmSync(process.env.DIPTYCH_HOME, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

function newRegistry() {
  return new Extensions({
    version: '0.0.0-test',
    creds: () => creds,
    saveCreds: (c) => (creds = c),
    changed: () => undefined,
    signinFinished: (...args) => signIns.push(args),
  });
}

const DEEPSEEK = 'anfractus.deepseek';
const CHATGPT = 'anfractus.chatgpt';
const OPENAI = 'anfractus.openai';
const CLAUDE = 'anfractus.claude';
const ECHO = 'anfractus.example';

/** Sets an extension's secrets as the service keeps them. */
function secrets(id, value, status) {
  creds = { ...creds, extensions: { ...creds.extensions, [id]: { secrets: value, ...(status ? { status } : {}) } } };
}

const req = (over = {}) => ({
  model: 'deepseek-flash',
  messages: [{ role: 'user', content: 'Hello, how are you?', createdAt: '' }],
  system: 'Keep it short.',
  thinking: true,
  effort: 'high',
  ...over,
});

const chat = (id, r, signal = new AbortController().signal, images = true) => reg.stream(id, r, images, signal);

async function collect(gen) {
  const out = { text: '', reasoning: '', usage: undefined, cost: undefined, model: undefined };
  for await (const ev of gen) {
    if (ev.type === 'text') out.text += ev.text;
    if (ev.type === 'reasoning') out.reasoning += ev.text;
    if (ev.type === 'usage') {
      out.usage = ev.usage;
      out.cost = ev.costUsd;
      out.model = ev.model;
    }
  }
  return out;
}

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

// ---------- Extensions: manifests, the registry, the sandbox ----------

const manifest = (over = {}) => ({
  id: 'someone.thing',
  name: 'Thing',
  version: '1.0.0',
  publisher: 'Someone',
  description: 'A thing.',
  license: 'MIT',
  main: 'main.mjs',
  protocol: 1,
  provider: { mark: 'T', billing: 'api', auth: { type: 'apiKey', keyUrl: 'https://example.com/keys' }, thinking: false },
  ...over,
});

test('Extensions: manifests are checked before anything runs', () => {
  const { checkManifest } = protocol;
  assert.doesNotThrow(() => checkManifest(manifest()));
  const bad = [
    [{ id: 'nodot' }, /id/],
    [{ id: 'Upper.case' }, /id/],
    [{ id: '-a.b' }, /id/],
    [{ version: '1.0' }, /version/],
    [{ main: '../main.mjs' }, /main/],
    [{ main: 'sub/main.mjs' }, /main/],
    [{ main: 'main.sh' }, /main/],
    [{ protocol: 2 }, /protocol/],
    [{ name: 'Thing\u202e' }, /name/],
    [{ description: 'line\u001b[31m' }, /description/],
    [{ env: ['ANTHROPIC_API_KEY'] }, /env/],
    [{ env: ['DIPTYCH_x'] }, /env/],
    [{ provider: { mark: 'tt', billing: 'api', auth: { type: 'none' }, thinking: false } }, /mark/],
    [{ provider: { mark: 'T', billing: 'free', auth: { type: 'none' }, thinking: false } }, /billing/],
    [{ provider: { mark: 'T', billing: 'api', auth: { type: 'apiKey', keyUrl: 'http://example.com' } , thinking: false } }, /keyUrl/],
    [{ provider: { mark: 'T', billing: 'api', auth: { type: 'password' }, thinking: false } }, /auth/],
  ];
  for (const [over, why] of bad) assert.throws(() => checkManifest(manifest(over)), why, JSON.stringify(over));
});

test('Extensions: added from folders, listed without secrets, and removed', async () => {
  const infos = reg.infos();
  assert.deepEqual(infos.map((e) => e.id).sort(), [CHATGPT, CLAUDE, DEEPSEEK, ECHO, OPENAI].sort());
  const claude = infos.find((e) => e.id === CLAUDE);
  assert.equal(claude.mark, 'C');
  assert.equal(claude.local, true);
  assert.deepEqual(claude.auth, { type: 'apiKey', keyUrl: 'https://platform.claude.com/keys/api-keys' });
  assert.deepEqual(claude.status, { configured: false, link: 'https://platform.claude.com/keys/api-keys' });
  assert.equal(infos.find((e) => e.id === ECHO).status.configured, true);
  // The list is kept, and a new registry reads it back.
  const listed = JSON.parse(fs.readFileSync(path.join(process.env.DIPTYCH_HOME, 'extensions', 'installed.json'), 'utf8'));
  assert.equal(listed.length, 5);
  const again = newRegistry();
  assert.equal(again.infos().length, 5);
  assert.deepEqual(again.problems, []);
  await again.stopAll();
  // A folder whose manifest is wrong is refused, and nothing is copied.
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'diptych-bad-ext-'));
  fs.writeFileSync(path.join(bad, 'extension.json'), JSON.stringify(manifest({ id: 'bad' })));
  await assert.rejects(reg.addLocal(bad), /id/);
  await assert.rejects(reg.addLocal('relative/folder'), /full path/);
  fs.rmSync(bad, { recursive: true, force: true });
  assert.equal(reg.infos().length, 5);
});

test('Extensions: the example answers, thinks, stops, and its words come clean', async () => {
  const models = await reg.listModels(ECHO);
  assert.deepEqual(models, [{ id: 'echo', label: 'Echo', provider: ECHO, note: 'says back what you write' }]);
  const r = await collect(chat(ECHO, req({ model: 'echo', messages: [{ role: 'user', content: 'red \u001b[31mtext\u0007 here', createdAt: '' }] })));
  assert.equal(r.text, 'red [31mtext here');
  assert.match(r.reasoning, /Nothing to think about/);
  assert.ok(r.usage.inputTokens > 0);
  // Stopped after the first word: the rest never comes.
  const ctrl = new AbortController();
  let seen = '';
  const stopped = await events(
    (async function* () {
      for await (const ev of chat(ECHO, req({ model: 'echo', thinking: false, messages: [{ role: 'user', content: 'one two three four five six seven eight', createdAt: '' }] }), ctrl.signal)) {
        if (ev.type === 'text') seen += ev.text;
        if (seen.includes('one')) ctrl.abort();
        yield ev;
      }
    })(),
  );
  assert.equal(stopped.err?.code, 'aborted');
  assert.ok(!seen.includes('eight'), seen);
});

/** Writes an extension to a new folder; `code` is its main.mjs, speaking JSON-RPC by hand. */
function handMade(id, code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diptych-ext-'));
  fs.writeFileSync(path.join(dir, 'extension.json'), JSON.stringify(manifest({ id, name: id, provider: { mark: 'X', billing: 'local', auth: { type: 'none' }, thinking: false } })));
  fs.writeFileSync(
    path.join(dir, 'main.mjs'),
    `import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const handlers = {};
${code}
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return send({ id: msg.id, result: { protocol: 1 } });
  const h = handlers[msg.method];
  if (!h) return msg.id !== undefined && send({ id: msg.id, error: { code: -32601, message: 'no' } });
  try { send({ id: msg.id, result: await h(msg.params) }); } catch (e) { send({ id: msg.id, error: { code: -32002, message: String(e.message) } }); }
});
`,
  );
  return dir;
}

test('Extensions: the sandbox keeps an extension to its own folder, without keys or programs', async () => {
  const credentialsFile = path.join(process.env.DIPTYCH_HOME, 'credentials.json');
  fs.writeFileSync(credentialsFile, '{"secret": true}');
  const dir = handMade(
    'tests.sandbox',
    `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const attempt = (f) => { try { f(); return 'allowed'; } catch (e) { return e.code ?? e.message; } };
handlers['models.list'] = async () => {
  const here = new URL('.', import.meta.url);
  const report = {
    readCredentials: attempt(() => fs.readFileSync(${JSON.stringify(credentialsFile)}, 'utf8')),
    readOwn: attempt(() => fs.readFileSync(new URL('extension.json', here), 'utf8')),
    writeOwn: attempt(() => fs.writeFileSync(new URL('note.txt', here), 'x')),
    spawn: attempt(() => execFileSync(process.execPath, ['--version'])),
    env: Object.keys(process.env).sort().join(','),
  };
  return { models: [], report };
};`,
  );
  const local = newRegistry();
  try {
    await local.addLocal(dir);
    // The whole report, past what a model's label may hold.
    const raw = await local['proc'](local.find('tests.sandbox')).request('models.list', { secrets: {} });
    assert.equal(raw.report.readCredentials, 'ERR_ACCESS_DENIED');
    assert.equal(raw.report.readOwn, 'allowed');
    assert.equal(raw.report.writeOwn, 'ERR_ACCESS_DENIED');
    assert.equal(raw.report.spawn, 'ERR_ACCESS_DENIED');
    // Only names programs need; on Windows the system adds a few (PATH, TEMP, USERPROFILE…).
    assert.ok(!/ANTHROPIC|OPENAI|DIPTYCH/i.test(raw.report.env), raw.report.env);
  } finally {
    await local.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Extensions: one that crashes or writes nonsense fails its request and starts again next time', async () => {
  const dir = handMade(
    'tests.crash',
    `let calls = 0;
handlers['models.list'] = async () => ({ models: [{ id: 'm' + (++calls), label: 'M' }] });
handlers['chat.stream'] = async (p) => {
  const last = p.messages.at(-1).content;
  if (last === 'crash') process.exit(3);
  if (last === 'nonsense') process.stdout.write('this is not json\\n');
  if (last === 'hidden') send({ method: 'chat.text', params: { id: p.id, text: 'a\\u001b]0;title\\u0007b' } });
  if (last === 'other') send({ method: 'chat.text', params: { id: 'not-this-reply', text: 'stray' } });
  return {};
};`,
  );
  const local = newRegistry();
  try {
    await local.addLocal(dir);
    const ask = (content) => collect(local.stream('tests.crash', req({ model: 'm1', messages: [{ role: 'user', content, createdAt: '' }] }), true, new AbortController().signal));
    assert.deepEqual((await local.listModels('tests.crash')).map((m) => m.id), ['m1']);
    await assert.rejects(ask('crash'), /tests\.crash stopped unexpectedly/);
    // Started again: its count starts over.
    assert.deepEqual((await local.listModels('tests.crash')).map((m) => m.id), ['m1']);
    await assert.rejects(ask('nonsense'), /stopped unexpectedly/);
    assert.equal((await ask('hidden')).text, 'a]0;titleb');
    assert.equal((await ask('other')).text, '');
  } finally {
    await local.stopAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- DeepSeek ----------

test('DeepSeek: streaming, usage and cost with thinking on', async () => {
  reg.setKey(DEEPSEEK, 'sk-test-deepseek');
  assert.equal(reg.infos().find((e) => e.id === DEEPSEEK).status.configured, true);
  const r = await collect(chat(DEEPSEEK, req()));
  assert.match(r.reasoning, /said hello/);
  assert.match(r.text, /deepseek-flash/);
  assert.equal(r.usage.inputTokens, 1200);
  assert.equal(r.usage.cachedInputTokens, 1000);
  assert.ok(r.cost > 0 && r.cost < 0.01, `cost: ${r.cost}`);
  const b = mock.state.lastDeepSeekBody;
  assert.deepEqual(b.thinking, { type: 'enabled' });
  assert.equal(b.reasoning_effort, 'high');
  assert.deepEqual(b.stream_options, { include_usage: true });
  assert.equal(b.messages[0].role, 'system');
});

test('DeepSeek: effort is not sent with thinking off', async () => {
  const r = await collect(chat(DEEPSEEK, req({ thinking: false, model: 'deepseek-v4-pro' })));
  assert.equal(r.reasoning, '');
  assert.deepEqual(mock.state.lastDeepSeekBody.thinking, { type: 'disabled' });
  assert.equal(mock.state.lastDeepSeekBody.reasoning_effort, undefined);
});

test('DeepSeek: a wrong key gives a clear error', async () => {
  secrets(DEEPSEEK, { apiKey: 'wrong' });
  await assert.rejects(collect(chat(DEEPSEEK, req())), /API key is invalid/);
  reg.setKey(DEEPSEEK, 'sk-test-deepseek');
});

test('DeepSeek: the model list hides retired names and says which models read pictures', async () => {
  const models = await reg.listModels(DEEPSEEK);
  const ids = models.map((m) => m.id);
  assert.ok(ids.includes('deepseek-flash') && ids.includes('deepseek-v4-pro'));
  assert.ok(!ids.includes('deepseek-chat'));
  assert.equal((await reg.modelInfo(DEEPSEEK, 'deepseek-v4-pro')).images, false);
  assert.equal((await reg.modelInfo(DEEPSEEK, 'deepseek-flash')).images, true);
});

test('DeepSeek pricing: full price at peak hours, half price otherwise', () => {
  const u = { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 0 };
  const peak = deepseekPricing.deepseekCost('deepseek-flash', u, new Date('2026-12-14T07:00:00Z')); // Monday 07:00 UTC
  const off = deepseekPricing.deepseekCost('deepseek-flash', u, new Date('2026-12-13T07:00:00Z')); // Sunday
  assert.equal(Number(peak.toFixed(4)), 1.5);
  assert.equal(Number(off.toFixed(4)), 0.75);
  assert.equal(deepseekPricing.deepseekCost('unknown-model', u), undefined);
});

// ---------- ChatGPT ----------

const browser = async (u) => {
  const r = await fetch(u, { redirect: 'manual' });
  await fetch(r.headers.get('location'));
};

let record;
test('Sign in with ChatGPT: registration, PKCE, ID token verification', async () => {
  let authUrl;
  record = await siwc.login({ hostId: 'urn:uuid:test-host', onUrl: (u) => (authUrl = u), openBrowser: browser });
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
  const again = await siwc.login({ hostId: 'urn:uuid:test-host', existing: record, onUrl: (u) => (authUrl = u), openBrowser: browser });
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

test('ChatGPT through its extension: signing in from the sandbox keeps the tokens with the service', async () => {
  const { url } = await reg.signIn(CHATGPT);
  assert.equal(reg.signingIn, CHATGPT);
  assert.match(url, /\/auth\/api\/accounts\/authorize\?/);
  await browser(url);
  for (let i = 0; i < 100 && !signIns.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(signIns.at(-1), [CHATGPT, true, undefined, 'user@example.com']);
  assert.equal(reg.signingIn, undefined);
  const kept = creds.extensions[CHATGPT];
  assert.match(kept.secrets.access_token, /^at_/);
  assert.match(kept.secrets.refresh_token, /^rt_/);
  assert.match(kept.secrets.ext_agent_host_id, /^urn:uuid:/);
  assert.deepEqual(kept.status, { configured: true, account: 'user@example.com', detail: 'Plan usage is on.' });
  assert.deepEqual(reg.infos().find((e) => e.id === CHATGPT).status, kept.status);
});

test('ChatGPT plan streaming: store=false, stream=true, instructions', async () => {
  const r = await collect(chat(CHATGPT, req({ model: 'gpt-6.2-sol' })));
  assert.match(r.text, /Answering with your ChatGPT plan/);
  assert.equal(r.usage.inputTokens, 40);
  assert.equal(r.cost, undefined);
  const b = mock.state.lastResponsesBody;
  assert.equal(b.store, false);
  assert.equal(b.stream, true);
  assert.equal(b.instructions, 'Keep it short.');
  assert.ok(b.input.every((m) => m.role !== 'system'));
});

test('ChatGPT: an expired token is refreshed in the extension and the new tokens come back together', async () => {
  const before = creds.extensions[CHATGPT].secrets;
  secrets(CHATGPT, { ...before, expires_at: Date.now() - 1000 }, creds.extensions[CHATGPT].status);
  await collect(chat(CHATGPT, req({ model: 'gpt-6.2-sol' })));
  const after = creds.extensions[CHATGPT].secrets;
  assert.notEqual(after.access_token, before.access_token);
  assert.notEqual(after.refresh_token, before.refresh_token);
  assert.ok(after.expires_at > Date.now());
});

test('ChatGPT: the usage limit error links to the usage page', async () => {
  const r = req({ model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'limit test', createdAt: '' }] });
  await assert.rejects(collect(chat(CHATGPT, r)), /chatgpt\.com\/settings\/usage/);
});

test('ChatGPT: a stream that drops before completion is an error', async () => {
  const r = req({ model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'please disconnect', createdAt: '' }] });
  await assert.rejects(collect(chat(CHATGPT, r)), /before the response completed/);
});

test('ChatGPT: the model list hides hidden models', async () => {
  const models = await reg.listModels(CHATGPT);
  assert.deepEqual(models.map((m) => m.id), ['gpt-6.2-sol', 'gpt-6.1-sol']);
});

test('ChatGPT sign-out: the refresh token is revoked and the tokens are gone', async () => {
  const clientId = creds.extensions[CHATGPT].secrets.client_id;
  const r = await reg.signOut(CHATGPT);
  assert.equal(r.revoked, true);
  const rv = mock.state.revoked.at(-1);
  assert.equal(rv.token_type_hint, 'refresh_token');
  assert.equal(rv.client_id, clientId);
  const kept = creds.extensions[CHATGPT];
  assert.equal(kept.secrets.access_token, undefined);
  assert.equal(kept.secrets.refresh_token, undefined);
  assert.equal(kept.status.configured, false);
});

test('ChatGPT sign-out without the extension: the refresh token is revoked', async () => {
  const r = await siwc.logout(record);
  assert.equal(r.revoked, true);
});

// ---------- OpenAI ----------

test('OpenAI API key: only chat models are listed', async () => {
  assert.deepEqual(await reg.listModels(OPENAI), []);
  reg.setKey(OPENAI, 'sk-openai');
  const models = await reg.listModels(OPENAI);
  assert.deepEqual(models.map((m) => m.id), ['gpt-6.2-sol']);
});

// ---------- Claude ----------

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/3GZ3KQAAAABJRU5ErkJggg==', 'base64');
const ask = (content, files) => ({ role: 'user', content, createdAt: '', ...(files ? { files } : {}) });
const close = (a, b) => Math.abs(a - b) < 1e-9;

test('Claude: the model list has the current models first, then newer ones, and leaves the rest out', async () => {
  assert.deepEqual(await reg.listModels(CLAUDE), []);
  secrets(CLAUDE, { apiKey: 'sk-ant-wrong' });
  await assert.rejects(reg.listModels(CLAUDE), /Claude: the API key is invalid or not authorized \(401\)\./);
  reg.setKey(CLAUDE, 'sk-ant-test');
  const list = await reg.listModels(CLAUDE);
  assert.deepEqual(list.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-6']);
  assert.ok(list.every((m) => m.provider === CLAUDE && m.images === true && m.thinking === true));
  assert.equal(list.at(-1).note, 'new');
  assert.equal(list[0].label, 'Claude Opus 5.5');
  assert.equal((await reg.modelInfo(CLAUDE, 'claude-haiku-5-5')).images, true);
});

test('Claude: thinking, effort, the cache, pictures and text files go in the request; the cost counts cache writes and reads', async () => {
  const files = [
    { name: 'dot.png', type: 'image/png', kind: 'image', data: PNG },
    { name: 'notes.md', type: 'text/markdown', kind: 'text', data: Buffer.from('# Notes\nline one') },
  ];
  const r = await collect(chat(CLAUDE, req({ model: 'claude-opus-5-5', effort: 'max', messages: [ask('What is in these?', files)] })));
  assert.match(r.reasoning, /wants a short answer/);
  assert.match(r.text, /claude-opus-5-5/);
  assert.match(r.text, /You sent 1 picture\./);
  assert.deepEqual(r.usage, { inputTokens: 3500, outputTokens: 300, cachedInputTokens: 2000 });
  // 500 input, 1000 cache writes, 2000 cache reads and 300 output tokens at Opus 5.5's prices.
  assert.ok(close(r.cost, (500 * 4 + 1000 * 5 + 2000 * 0.2 + 300 * 20) / 1e6), `cost: ${r.cost}`);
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

test('Claude: a model that cannot read pictures gets their names instead', async () => {
  await collect(chat(CLAUDE, req({ model: 'claude-haiku-5-5', messages: [ask('Look', [{ name: 'dot.png', type: 'image/png', kind: 'image', data: PNG }])] }), undefined, false));
  const sent = mock.state.lastClaudeBody.messages[0].content;
  assert.equal(typeof sent === 'string' ? sent : sent.map((p) => p.text).join(''), '(A picture was attached here: dot.png)\n\nLook');
});

test('Claude: thinking is turned off the way each model allows', async () => {
  const off = async (model) => {
    await collect(chat(CLAUDE, req({ model, thinking: false })));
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
  await collect(chat(CLAUDE, req({ model: 'claude-opus-6', effort: 'low' })));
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
  await collect(chat(CLAUDE, req({ model: 'claude-sonnet-5-5', messages })));
  const sent = mock.state.lastClaudeBody.messages;
  assert.deepEqual(sent.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(sent[0].content[0].type, 'image');
  assert.equal(sent[0].content[1].text, 'Look');
  assert.equal(sent[1].content, 'A dot.');
});

test('Claude: a declined answer, another model taking over, and errors', async () => {
  const declined = await events(chat(CLAUDE, req({ model: 'claude-opus-5-5', messages: [ask('please decline this')] })));
  assert.equal(declined.err?.code, 'refusal');
  assert.match(declined.err.message, /^Claude declined to answer this\./);
  assert.ok(declined.out.some((e) => e.type === 'usage'), 'a declined answer still counts its tokens');

  // Opus 5.5 declines and Opus 4.8 answers: each attempt at its own model's prices.
  const r = await events(chat(CLAUDE, req({ model: 'claude-opus-5-5', messages: [ask('fallback please')] })));
  assert.equal(r.err, undefined);
  const usage = r.out.find((e) => e.type === 'usage');
  assert.equal(usage.model, 'claude-opus-4-8');
  assert.deepEqual(usage.usage, { inputTokens: 5000, outputTokens: 300, cachedInputTokens: 2000 });
  const expected = (500 * 4 + 1000 * 5) / 1e6 + (500 * 5 + 1000 * 6.25 + 2000 * 0.5 + 300 * 25) / 1e6;
  assert.ok(close(usage.costUsd, expected), `cost: ${usage.costUsd}`);
  // No one took over: the reply does not name another model.
  const plain = await events(chat(CLAUDE, req({ model: 'claude-haiku-5-5' })));
  assert.equal(plain.out.find((e) => e.type === 'usage').model, undefined);

  await assert.rejects(collect(chat(CLAUDE, req({ model: 'claude-opus-5-5', messages: [ask('overloaded?')] }))), /Claude is overloaded right now \(529\)/);
  secrets(CLAUDE, { apiKey: 'sk-ant-wrong' });
  await assert.rejects(collect(chat(CLAUDE, req({ model: 'claude-opus-5-5' }))), (e) => /\(401\)/.test(e.message) && !e.message.includes('sk-ant'));
  secrets(CLAUDE, {});
  // The key in the environment is not used.
  await assert.rejects(collect(chat(CLAUDE, req({ model: 'claude-opus-5-5' }))), /No Claude API key\. Add one with \/key claude\./);
  reg.setKey(CLAUDE, 'sk-ant-test');

  // Stopping mid-answer.
  const ctrl = new AbortController();
  const stopped = await events(
    (async function* () {
      for await (const ev of chat(CLAUDE, req({ model: 'claude-haiku-5-5', thinking: false }), ctrl.signal)) {
        yield ev;
        if (ev.type === 'text') ctrl.abort();
      }
    })(),
  );
  assert.equal(stopped.err?.code, 'aborted');
});

test('Claude pricing: dated ids, the long-prompt rate of Haiku 5.5, unknown models', () => {
  const t = { input: 1_000_000, cacheWrite: 0, cacheRead: 0, output: 1_000_000 };
  assert.ok(close(claudePricing.claudeCost('claude-opus-5-5', t), 24));
  assert.ok(close(claudePricing.claudeCost('claude-haiku-4-5-20251001', t), 6));
  assert.ok(close(claudePricing.claudeCost('claude-haiku-5-5', { input: 60_000, cacheWrite: 20_000, cacheRead: 20_000, output: 1000 }), (60_000 * 0.1 + 20_000 * 0.125 + 20_000 * 0.01 + 1000 * 0.5) / 1e6));
  // Over 100K prompt tokens, counting cache writes and reads, every rate goes up.
  assert.ok(close(claudePricing.claudeCost('claude-haiku-5-5', { input: 60_000, cacheWrite: 20_000, cacheRead: 20_001, output: 1000 }), (60_000 * 0.5 + 20_000 * 0.625 + 20_001 * 0.05 + 1000 * 2.5) / 1e6));
  assert.equal(claudePricing.claudeCost('claude-unknown', t), undefined);
});

test('Extensions: removing one stops it and forgets its models', async () => {
  await reg.listModels(OPENAI);
  await reg.remove(OPENAI);
  assert.ok(!reg.infos().some((e) => e.id === OPENAI));
  assert.ok(!fs.existsSync(path.join(process.env.DIPTYCH_HOME, 'extensions', OPENAI)));
  await assert.rejects(reg.listModels(OPENAI), /not installed/);
});

// ---------- Data files ----------

const home = () => process.env.DIPTYCH_HOME;
const backups = (name) => fs.readdirSync(home()).filter((f) => f.startsWith(`${name}.corrupt-`));
function resetHome() {
  for (const f of fs.readdirSync(home())) if (f !== 'extensions') fs.rmSync(path.join(home(), f), { recursive: true, force: true });
  store.takeStoreWarnings();
}

test('Store: a missing file starts fresh, with no model, without a warning', () => {
  resetHome();
  const s = store.loadSettings();
  assert.equal(s.provider, '');
  assert.equal(s.model, '');
  assert.deepEqual(store.loadCredentials(), {});
  assert.deepEqual(store.takeStoreWarnings(), []);
});

test('Store: a damaged settings file is set aside, not overwritten', () => {
  resetHome();
  const damaged = '{"provider": "chatgpt", "model":';
  fs.writeFileSync(path.join(home(), 'settings.json'), damaged);
  const s = store.loadSettings();
  assert.equal(s.provider, '');
  const [backup] = backups('settings.json');
  assert.ok(backup, 'backup file exists');
  assert.equal(fs.readFileSync(path.join(home(), backup), 'utf8'), damaged);
  assert.ok(!fs.existsSync(path.join(home(), 'settings.json')) || !fs.readFileSync(path.join(home(), 'settings.json'), 'utf8').includes('"model":'), 'the damaged file is not left in place');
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
  store.saveCredentials({ extensions: { [OPENAI]: { secrets: { apiKey: 'sk-new' } } } });
  const [backup] = backups('credentials.json');
  assert.equal(fs.readFileSync(path.join(home(), backup), 'utf8'), damaged);
  assert.equal(store.loadCredentials().extensions[OPENAI].secrets.apiKey, 'sk-new');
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
  const c = store.newChat();
  c.title = 'Kept';
  c.messages.push({ role: 'user', content: 'hi', createdAt: c.createdAt });
  store.saveChat(c);
  fs.writeFileSync(path.join(home(), 'chats', 'broken.json'), '{"id": "broken", "messa');
  const chats = store.listChats();
  assert.deepEqual(chats.map((x) => x.title), ['Kept']);
  assert.equal(fs.readdirSync(path.join(home(), 'chats')).filter((f) => f.startsWith('broken.json.corrupt-')).length, 1);
  assert.match(store.takeStoreWarnings().join(' '), /broken\.json was damaged/);
});

test('Store: settings, keys, a ChatGPT sign-in and chats saved before extensions move over to them', () => {
  resetHome();
  fs.writeFileSync(path.join(home(), 'settings.json'), JSON.stringify({ provider: 'chatgpt', model: 'gpt-6.2-sol', hostId: 'urn:uuid:old' }));
  const signIn = { access_token: 'at_old', refresh_token: 'rt_old', expires_at: 1, client_id: 'oaiapp_x', email: 'user@example.com', planUsage: true };
  fs.writeFileSync(path.join(home(), 'credentials.json'), JSON.stringify({ deepseek: { apiKey: 'sk-ds' }, claude: { apiKey: 'sk-ant' }, chatgpt: signIn }));
  fs.mkdirSync(path.join(home(), 'chats'));
  fs.writeFileSync(
    path.join(home(), 'chats', 'old.json'),
    JSON.stringify({ id: 'old', title: 'Old', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', messages: [{ role: 'assistant', content: 'hi', provider: 'deepseek', model: 'deepseek-flash', createdAt: '' }] }),
  );
  assert.equal(store.loadSettings().provider, CHATGPT);
  const c = store.loadCredentials();
  assert.deepEqual(c.extensions[DEEPSEEK], { secrets: { apiKey: 'sk-ds' } });
  assert.deepEqual(c.extensions[CLAUDE], { secrets: { apiKey: 'sk-ant' } });
  assert.equal(c.extensions[CHATGPT].secrets.refresh_token, 'rt_old');
  assert.deepEqual(c.extensions[CHATGPT].status, { configured: true, account: 'user@example.com', detail: 'Plan usage is on.' });
  // Moved once: the file no longer has the old entries.
  const onDisk = JSON.parse(fs.readFileSync(path.join(home(), 'credentials.json'), 'utf8'));
  assert.deepEqual(Object.keys(onDisk), ['extensions']);
  assert.equal(store.listChats()[0].messages[0].provider, DEEPSEEK);
});
