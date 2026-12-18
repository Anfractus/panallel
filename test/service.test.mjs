// The chat service as apps see it: a separate process, reached over its pipe or socket.
// Runs against the mock server; never touches the real APIs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-server.mjs';
import { PROTOCOL, ServiceClient, connectOrStart, isNotRunning, newNonce, serviceEndpoint } from '../packages/protocol/dist/index.js';

const MAIN = fileURLToPath(new URL('../packages/host/dist/main.js', import.meta.url));
const unix = process.platform !== 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let mock, home, env;
const children = [];
const clients = [];

function startServiceProcess(extra = {}) {
  const child = spawn(process.execPath, [MAIN], { env: { ...env, ...extra }, stdio: 'ignore' });
  children.push(child);
  return child;
}

async function connect() {
  const c = await connectOrStart({ client: 'test', version: '0', root: home, start: () => startServiceProcess() });
  clients.push(c);
  return c;
}

function record(client) {
  const events = [];
  client.onEvent((method, params) => events.push({ method, params }));
  return events;
}

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await sleep(15);
  }
}

/** A connection that speaks the wire format by hand. */
async function raw() {
  const socket = await new Promise((resolve, reject) => {
    const s = net.createConnection(serviceEndpoint(home));
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
  const lines = [];
  let buf = '';
  let closed = false;
  socket.on('data', (d) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  socket.on('error', () => undefined);
  socket.on('close', () => (closed = true));
  return { send: (o) => socket.write(`${JSON.stringify(o)}\n`), lines, closed: () => closed, end: () => socket.destroy() };
}

const chatFile = (id) => path.join(home, 'chats', `${id}.json`);
const built = (name) => fileURLToPath(new URL(`../extensions/${name}/dist`, import.meta.url));
const DEEPSEEK = 'anfractus.deepseek';
const CHATGPT = 'anfractus.chatgpt';
const OPENAI = 'anfractus.openai';
const CLAUDE = 'anfractus.claude';
const ECHO = 'anfractus.example';
let n = 0;
const newId = () => `test-${Date.now().toString(36)}-${n++}`;

before(async () => {
  mock = await startMock({ delayMs: 20 });
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'diptych-svc-'));
  env = {
    ...process.env,
    DIPTYCH_HOME: home,
    DIPTYCH_DEEPSEEK_BASE_URL: `${mock.base}/deepseek`,
    DIPTYCH_OPENAI_BASE_URL: `${mock.base}/v1`,
    DIPTYCH_OPENAI_AUTH_BASE: `${mock.base}/auth`,
    DIPTYCH_CLAUDE_BASE_URL: `${mock.base}/claude`,
  };
});

after(async () => {
  for (const c of clients) if (c.isOpen) await c.call('service.stop', {}).catch(() => undefined);
  await sleep(200);
  for (const child of children) if (child.exitCode === null) child.kill();
  await mock.close();
  // The service may still be letting go of its files.
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {
    // harmless leftover in the temp folder
  }
});

test('Service: starts on demand and proves itself with the token', async () => {
  const client = await connect();
  assert.equal(client.info.protocol, PROTOCOL);
  assert.match(fs.readFileSync(path.join(home, 'service-token'), 'utf8'), /^[0-9a-f]{64}$/);
  if (unix) {
    assert.equal(fs.statSync(path.join(home, 'service-token')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  }
  // A second service for the same folder sees the first one and exits.
  const second = startServiceProcess();
  const code = await new Promise((r) => second.once('exit', r));
  assert.equal(code, 0);
  assert.equal((await client.call('service.status', {})).pid, client.info.pid);
});

test('Service: answers nothing before hello and auth, and rejects a wrong proof', async () => {
  const early = await raw();
  early.send({ jsonrpc: '2.0', id: 1, method: 'state.get', params: {} });
  await until(() => early.closed());
  assert.equal(early.lines.length, 1);
  assert.equal(early.lines[0].error.code, -32001);

  const wrong = await raw();
  wrong.send({ jsonrpc: '2.0', id: 1, method: 'hello', params: { protocol: PROTOCOL, client: 'x', version: '0', nonce: newNonce() } });
  await until(() => wrong.lines.length === 1);
  assert.match(wrong.lines[0].result.proof, /^[0-9a-f]{64}$/);
  wrong.send({ jsonrpc: '2.0', id: 2, method: 'auth', params: { proof: '0'.repeat(64) } });
  await until(() => wrong.closed());
  assert.equal(wrong.lines[1].error.code, -32001);
  assert.ok(!wrong.lines.some((l) => l.method), 'no events before auth');
});

test('Service: starts with no AI models; extensions are added from folders and removed', async () => {
  const client = await connect();
  const events = record(client);
  const first = await client.call('state.get', {});
  assert.deepEqual(first.extensions, []);
  assert.deepEqual([first.settings.provider, first.settings.model], ['', '']);
  await assert.rejects(client.call('chat.send', { chatId: newId(), text: 'Hello?' }), /Add an AI model in Extensions to start chatting./);
  for (const name of ['deepseek', 'chatgpt', 'openai', 'claude', 'example']) await client.call('extensions.addLocal', { path: built(name) });
  const list = await client.call('extensions.list', {});
  assert.deepEqual(list.map((e) => e.id).sort(), [CHATGPT, CLAUDE, DEEPSEEK, ECHO, OPENAI].sort());
  await until(() => events.some((e) => e.method === 'extensions.updated' && e.params.extensions.length === 5));
  await assert.rejects(client.call('extensions.addLocal', { path: 'not/absolute' }), /full path/);
  await assert.rejects(client.call('extensions.remove', { id: '../x' }), (e) => e.code === -32602);
  await assert.rejects(client.call('keys.set', { extension: 'deepseek', apiKey: 'x' }), (e) => e.code === -32602);
  // Chats may use only an extension that is there.
  await assert.rejects(client.call('settings.set', { patch: { provider: 'someone.else', model: 'x' } }), (e) => e.code === -32602);

  // The example answers without a key; once removed, its chats say so.
  await client.call('settings.set', { patch: { provider: ECHO, model: 'echo' } });
  const id = newId();
  await client.call('chat.send', { chatId: id, text: 'say this back' });
  const done = await until(() => events.find((e) => e.method === 'chat.updated' && e.params.chat.id === id && !e.params.streaming));
  assert.deepEqual([done.params.chat.messages[1].content, done.params.chat.messages[1].provider], ['say this back', ECHO]);
  assert.equal((await client.call('extensions.remove', { id: ECHO })).length, 4);
  await assert.rejects(client.call('chat.send', { chatId: id, text: 'again' }), /is not installed. Add it in Extensions to keep chatting./);
  await client.call('chat.delete', { id });
  await client.call('extensions.addLocal', { path: built('example') });
});

test('Service: keys are stored but never sent back', async () => {
  const client = await connect();
  const events = record(client);
  const before = await client.call('state.get', {});
  assert.equal(before.extensions.find((e) => e.id === DEEPSEEK).status.configured, false);
  await client.call('settings.set', { patch: { provider: DEEPSEEK, model: 'deepseek-flash' } });
  await assert.rejects(client.call('chat.send', { chatId: newId(), text: 'Hello?' }), /DeepSeek needs your API key. Add it in Settings, or type \/key deepseek./);
  const list = await client.call('keys.set', { extension: DEEPSEEK, apiKey: '  sk-test-deepseek ' });
  assert.equal(list.find((e) => e.id === DEEPSEEK).status.configured, true);
  const creds = JSON.parse(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8'));
  assert.equal(creds.extensions[DEEPSEEK].secrets.apiKey, 'sk-test-deepseek');
  if (unix) assert.equal(fs.statSync(path.join(home, 'credentials.json')).mode & 0o777, 0o600);
  await until(() => events.some((e) => e.method === 'extensions.updated' && e.params.extensions.find((x) => x.id === DEEPSEEK).status.configured));
  const after = await client.call('state.get', {});
  assert.ok(!JSON.stringify([events, list, after]).includes('sk-test'));
});

test('Service: settings are checked, saved and shared with every app', async () => {
  const a = await connect();
  const b = await connect();
  const seen = record(b);
  const s = await a.call('settings.set', { patch: { thinking: false, currency: { code: 'EUR', rate: 0.9 } } });
  assert.equal(s.thinking, false);
  assert.equal(s.hostId, undefined);
  await until(() => seen.some((e) => e.method === 'settings.updated' && e.params.settings.currency?.code === 'EUR'));
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
  assert.equal(saved.thinking, false);
  assert.equal(saved.provider, DEEPSEEK);
  const cleared = await a.call('settings.set', { patch: { thinking: true, currency: null } });
  assert.equal(cleared.currency, undefined);
  assert.equal((await a.call('settings.set', { patch: { budget: 25 } })).budget, 25);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')).budget, 25);
  assert.equal((await a.call('settings.set', { patch: { budget: null } })).budget, undefined);
  for (const budget of [0, -5, '10', 2e9]) await assert.rejects(a.call('settings.set', { patch: { budget } }), (e) => e.code === -32602, String(budget));
  await assert.rejects(a.call('settings.set', { patch: { effort: 'extreme' } }), (e) => e.code === -32602);
  await assert.rejects(a.call('settings.set', { patch: { hostId: 'urn:uuid:other' } }), (e) => e.code === -32602);
  await assert.rejects(a.call('no.such.method', {}), (e) => e.code === -32601);
});

test('Service: a reply streams to every app in order and is saved', async () => {
  const a = await connect();
  const b = await connect();
  const seen = record(b);
  const id = newId();
  assert.deepEqual(await a.call('chat.send', { chatId: id, text: 'Hello there' }), { chatId: id });
  const done = await until(() => seen.find((e) => e.method === 'chat.updated' && e.params.chat.id === id && !e.params.streaming));
  const first = seen.find((e) => e.method === 'chat.updated' && e.params.chat.id === id);
  assert.deepEqual(first.params.streaming, { index: 1, seq: 0 });
  const deltas = seen.filter((e) => e.method === 'chat.delta' && e.params.chatId === id).map((e) => e.params);
  assert.ok(deltas.length > 1);
  deltas.forEach((d, i) => assert.equal(d.seq, i + 1));
  const reply = done.params.chat.messages[1];
  assert.equal(deltas.map((d) => d.content ?? '').join(''), reply.content);
  assert.equal(deltas.map((d) => d.reasoning ?? '').join(''), reply.reasoning);
  assert.match(reply.content, /deepseek-flash/);
  assert.equal(reply.usage.inputTokens, 1200);
  assert.equal(done.params.chat.title, 'Hello there');
  const file = JSON.parse(fs.readFileSync(chatFile(id), 'utf8'));
  assert.equal(file.messages[1].content, reply.content);
  assert.equal((await a.call('chat.list', {}))[0].id, id);

  // Usage is counted from saved replies: numbers only, no text.
  const usage = await a.call('usage.summary', {});
  assert.match(usage.today, /^\d{4}-\d{2}-\d{2}$/);
  const row = usage.rows.find((r) => r.day === usage.today && r.provider === DEEPSEEK && r.model === 'deepseek-flash');
  assert.ok(row && row.replies >= 1 && row.inputTokens >= 1200 && row.outputTokens >= 350 && row.costUsd > 0, JSON.stringify(usage));
  assert.deepEqual(Object.keys(row).sort(), ['costUsd', 'day', 'inputTokens', 'model', 'outputTokens', 'provider', 'replies']);
  assert.ok(!JSON.stringify(usage).includes('Hello there'));
});

test('Service: the reply is finished and saved after the app disconnects', async () => {
  const a = await connect();
  const id = newId();
  await a.call('chat.send', { chatId: id, text: 'Keep going without me' });
  a.close();
  const file = await until(() => {
    try {
      const c = JSON.parse(fs.readFileSync(chatFile(id), 'utf8'));
      return c.messages[1]?.usage ? c : undefined;
    } catch {
      return undefined;
    }
  });
  assert.match(file.messages[1].content, /Keep going without me/);
  assert.equal(file.messages[1].error, undefined);
});

test('Service: a chat opened mid-reply catches up without gaps', async () => {
  const a = await connect();
  const b = await connect();
  const seen = record(b);
  const id = newId();
  await a.call('chat.send', { chatId: id, text: 'Join me halfway' });
  await until(() => seen.some((e) => e.method === 'chat.delta' && e.params.chatId === id && e.params.seq >= 2));
  const snap = await b.call('chat.get', { id });
  assert.ok(snap.streaming && snap.streaming.seq >= 2);
  const at = seen.length;
  const done = await until(() => seen.find((e) => e.method === 'chat.updated' && e.params.chat.id === id && !e.params.streaming));
  const later = seen.slice(at).filter((e) => e.method === 'chat.delta' && e.params.chatId === id && e.params.seq > snap.streaming.seq);
  later.forEach((e, i) => assert.equal(e.params.seq, snap.streaming.seq + i + 1));
  const rebuilt = snap.chat.messages[1].content + later.map((e) => e.params.content ?? '').join('');
  assert.equal(rebuilt, done.params.chat.messages[1].content);
});

test('Service: a reply can be stopped', async () => {
  const a = await connect();
  const seen = record(a);
  const id = newId();
  await a.call('chat.send', { chatId: id, text: 'Stop me' });
  await until(() => seen.some((e) => e.method === 'chat.delta' && e.params.chatId === id));
  assert.deepEqual(await a.call('chat.stop', { chatId: id }), { stopped: true });
  const done = await until(() => seen.find((e) => e.method === 'chat.updated' && e.params.chat.id === id && !e.params.streaming));
  assert.equal(done.params.chat.messages[1].error, 'Stopped.');
  await assert.rejects(a.call('chat.send', { chatId: '../escape', text: 'x' }), (e) => e.code === -32602);
  await assert.rejects(a.call('chat.send', { chatId: newId(), text: '   ' }), (e) => e.code === -32602);
  await a.call('chat.delete', { id });
  assert.ok(!fs.existsSync(chatFile(id)));
});

/** A picture one pixel in size. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('Service: files go with a message, are kept beside the chat and reach the model', async () => {
  const a = await connect();
  const seen = record(a);
  const finished = (id, from = 0) => until(() => seen.slice(from).find((e) => e.method === 'chat.updated' && e.params.chat.id === id && !e.params.streaming));
  await a.call('settings.set', { patch: { provider: DEEPSEEK, model: 'deepseek-flash' } });
  const id = newId();
  const notes = 'line one\nline two';
  await a.call('chat.send', {
    chatId: id,
    text: 'What is in these?',
    attachments: [
      { name: 'C:\\Users\\me\\dot.png', type: 'image/png', data: PNG },
      { name: 'notes.md', type: '', data: Buffer.from(notes).toString('base64') },
    ],
  });
  const done = await finished(id);
  const asked = done.params.chat.messages[0];
  assert.deepEqual(
    asked.attachments.map(({ name, type, size, kind }) => ({ name, type, size, kind })),
    [
      { name: 'dot.png', type: 'image/png', size: Buffer.from(PNG, 'base64').length, kind: 'image' },
      { name: 'notes.md', type: 'text/plain', size: notes.length, kind: 'text' },
    ],
  );
  // Only names and sizes travel with the chat; the bytes stay in its folder.
  assert.ok(!JSON.stringify(seen).includes(PNG));
  assert.ok(!fs.readFileSync(chatFile(id), 'utf8').includes(PNG));
  const folder = path.join(home, 'chats', `${id}.files`);
  assert.equal(fs.readFileSync(path.join(folder, asked.attachments[0].id)).toString('base64'), PNG);
  if (unix) assert.equal(fs.statSync(path.join(folder, asked.attachments[0].id)).mode & 0o777, 0o600);
  assert.deepEqual(await a.call('chat.attachment', { chatId: id, id: asked.attachments[0].id }), { type: 'image/png', data: PNG });
  await assert.rejects(a.call('chat.attachment', { chatId: id, id: '../../credentials' }), (e) => e.code === -32602);
  await assert.rejects(a.call('chat.attachment', { chatId: id, id: '0123456789abcdef' }), /no longer available/);

  // The model gets the picture as a picture and the text file as text, ahead of the words.
  const sent = mock.state.lastDeepSeekBody.messages.at(-1).content;
  assert.ok(Array.isArray(sent));
  assert.deepEqual(sent[0], { type: 'text', text: '<file name="notes.md">\nline one\nline two\n</file>\n\nWhat is in these?' });
  assert.deepEqual(sent[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } });
  assert.match(done.params.chat.messages[1].content, /You sent 1 picture\./);

  // A model that cannot read pictures: refused before anything is added; earlier pictures are named instead.
  await a.call('settings.set', { patch: { model: 'deepseek-v4-pro' } });
  await assert.rejects(a.call('chat.send', { chatId: id, text: 'And this?', attachments: [{ name: 'b.png', type: 'image/png', data: PNG }] }), /cannot read pictures/);
  assert.equal((await a.call('chat.get', { id })).chat.messages.length, 2);
  let from = seen.length;
  await a.call('chat.send', { chatId: id, text: 'Tell me more' });
  await finished(id, from);
  const firstAsked = mock.state.lastDeepSeekBody.messages.find((m) => m.role === 'user');
  assert.equal(typeof firstAsked.content, 'string');
  assert.match(firstAsked.content, /<\/file>\n\n\(A picture was attached here: dot\.png\)\n\nWhat is in these\?$/);
  await a.call('settings.set', { patch: { model: 'deepseek-flash' } });

  // Files alone, without words, make a message too, and name the chat.
  const alone = newId();
  from = seen.length;
  await a.call('chat.send', { chatId: alone, text: '', attachments: [{ name: 'dot.png', type: 'image/png', data: PNG }] });
  const aloneDone = await finished(alone, from);
  assert.equal(aloneDone.params.chat.title, 'dot.png');
  assert.equal(mock.state.lastDeepSeekBody.messages.at(-1).content.length, 1);

  // OpenAI takes pictures as input_image parts.
  await a.call('keys.set', { extension: OPENAI, apiKey: 'sk-test-openai' });
  await a.call('settings.set', { patch: { provider: OPENAI, model: 'gpt-6.2-sol' } });
  const viaOpenAi = newId();
  from = seen.length;
  await a.call('chat.send', { chatId: viaOpenAi, text: 'Look', attachments: [{ name: 'dot.png', type: 'image/png', data: PNG }] });
  await finished(viaOpenAi, from);
  assert.deepEqual(mock.state.lastResponsesBody.input.at(-1), {
    role: 'user',
    content: [
      { type: 'input_text', text: 'Look' },
      { type: 'input_image', image_url: `data:image/png;base64,${PNG}` },
    ],
  });
  await a.call('settings.set', { patch: { provider: DEEPSEEK, model: 'deepseek-flash' } });

  // Files that are not what they say, too many, or too big are refused, and nothing is kept.
  const bad = (attachments, why) => assert.rejects(a.call('chat.send', { chatId: newId(), text: 'x', attachments }), why);
  await bad([{ name: 'fake.png', type: 'image/png', data: Buffer.from('not a picture').toString('base64') }], /not the picture it says it is/);
  await bad([{ name: 'a.bin', type: 'application/octet-stream', data: Buffer.from([0, 1, 2, 255]).toString('base64') }], /not a picture or a text file/);
  await bad([{ name: 'a.svg', type: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') }], /only PNG, JPEG, WebP and GIF/);
  await bad([{ name: 'a.txt', type: 'text/plain', data: 'not base64!' }], /could not be read/);
  await bad([{ name: 'big.txt', type: 'text/plain', data: Buffer.alloc(600 * 1024, 97).toString('base64') }], /larger than 512 KB/);
  await bad(Array.from({ length: 9 }, (_, i) => ({ name: `${i}.txt`, type: 'text/plain', data: 'eA==' })), (e) => e.code === -32602);
  await bad([{ name: 'a.txt', type: 'text/plain' }], (e) => e.code === -32602);

  // Deleting a chat takes its files.
  await a.call('chat.delete', { id });
  await a.call('chat.delete', { id: alone });
  await a.call('chat.delete', { id: viaOpenAi });
  assert.ok(!fs.existsSync(folder));
});

test('Service: a Claude key is kept and never sent back; Claude answers, another model can take over, a declined answer says so', async () => {
  const a = await connect();
  const seen = record(a);
  const list = await a.call('keys.set', { extension: CLAUDE, apiKey: 'sk-ant-test' });
  assert.equal(list.find((e) => e.id === CLAUDE).status.configured, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8')).extensions[CLAUDE].secrets.apiKey, 'sk-ant-test');
  assert.equal((await a.call('models.list', { extension: CLAUDE }))[0].id, 'claude-opus-5-5');
  const before = (await a.call('state.get', {})).settings;
  await a.call('settings.set', { patch: { provider: CLAUDE, model: 'claude-opus-5-5' } });
  const reply = async (text) => {
    const id = newId();
    await a.call('chat.send', { chatId: id, text });
    const done = await until(() => seen.find((e) => e.method === 'chat.updated' && e.params.chat.id === id && !e.params.streaming));
    return done.params.chat.messages[1];
  };
  try {
    const answered = await reply('Hello Claude');
    assert.deepEqual([answered.provider, answered.model, answered.error], [CLAUDE, 'claude-opus-5-5', undefined]);
    assert.match(answered.content, /Hello from \*\*claude-opus-5-5/);
    assert.ok(answered.costUsd > 0 && answered.usage.cachedInputTokens === 2000);
    // Opus 5.5 declines and Opus 4.8 answers: the reply names the model that wrote it.
    const fallback = await reply('fallback please');
    assert.deepEqual([fallback.model, fallback.error], ['claude-opus-4-8', undefined]);
    const declined = await reply('please decline');
    assert.match(declined.error, /^Claude declined to answer this\./);
    assert.ok(declined.usage, 'its tokens are still counted');
  } finally {
    await a.call('settings.set', { patch: { provider: before.provider, model: before.model } });
  }
  assert.ok(!JSON.stringify(seen).includes('sk-ant'));
});

test('Service: Sign in with ChatGPT runs in the service and keeps the tokens there', async () => {
  const a = await connect();
  const seen = record(a);
  const { url } = await a.call('login.start', { extension: CHATGPT });
  assert.match(new URL(url).searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  // Instead of a browser: open the authorize URL and follow the redirect to the callback.
  const r = await fetch(url, { redirect: 'manual' });
  await fetch(r.headers.get('location'));
  const fin = await until(() => seen.find((e) => e.method === 'login.finished'));
  assert.deepEqual(fin.params, { extension: CHATGPT, ok: true, account: 'user@example.com' });
  const chatgpt = (await a.call('state.get', {})).extensions.find((e) => e.id === CHATGPT);
  assert.deepEqual(chatgpt.status, { configured: true, account: 'user@example.com', detail: 'Plan usage is on.' });
  const models = await a.call('models.list', { extension: CHATGPT });
  assert.deepEqual(models.map((m) => m.id), ['gpt-6.2-sol', 'gpt-6.1-sol']);
  const rec = JSON.parse(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8')).extensions[CHATGPT].secrets;
  const traffic = JSON.stringify(seen);
  for (const secret of [rec.access_token, rec.refresh_token, rec.id_token]) assert.ok(!traffic.includes(secret));
  assert.deepEqual(await a.call('logout', { extension: CHATGPT }), { revoked: true });
  const after = (await a.call('state.get', {})).extensions.find((e) => e.id === CHATGPT);
  assert.equal(after.status.configured, false);
});

test('Service: stops when asked, reports damaged files, and exits when idle', async () => {
  const a = await connect();
  await a.call('service.stop', {});
  await a.closed;
  await assert.rejects(ServiceClient.connect({ client: 'test', version: '0', root: home }), (e) => isNotRunning(e));
  fs.writeFileSync(path.join(home, 'chats', 'broken.json'), '{"id": "broken", "messa');
  const child = startServiceProcess({ DIPTYCH_SERVICE_IDLE_MS: '300' });
  const exited = new Promise((r) => child.once('exit', r));
  const b = await connectOrStart({ client: 'test', version: '0', root: home, start: () => undefined });
  const st = await b.call('state.get', {});
  // Chats saved before the restart are still there.
  assert.ok(st.chats.length >= 2);
  assert.match(st.warnings.join(' '), /broken\.json was damaged/);
  b.close();
  assert.equal(await exited, 0);
});
