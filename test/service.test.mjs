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

test('Service: keys are stored but never sent back', async () => {
  const client = await connect();
  const events = record(client);
  const before = await client.call('state.get', {});
  assert.equal(before.providers.find((p) => p.id === 'deepseek').configured, false);
  const list = await client.call('keys.set', { provider: 'deepseek', apiKey: '  sk-test-deepseek ' });
  assert.equal(list.find((p) => p.id === 'deepseek').configured, true);
  const creds = JSON.parse(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8'));
  assert.equal(creds.deepseek.apiKey, 'sk-test-deepseek');
  if (unix) assert.equal(fs.statSync(path.join(home, 'credentials.json')).mode & 0o777, 0o600);
  await until(() => events.some((e) => e.method === 'providers.updated'));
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
  assert.match(saved.hostId, /^urn:uuid:/);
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
  const row = usage.rows.find((r) => r.day === usage.today && r.provider === 'deepseek' && r.model === 'deepseek-flash');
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

test('Service: Sign in with ChatGPT runs in the service and keeps the tokens there', async () => {
  const a = await connect();
  const seen = record(a);
  const { url } = await a.call('login.start', { provider: 'chatgpt' });
  assert.match(new URL(url).searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  // Instead of a browser: open the authorize URL and follow the redirect to the callback.
  const r = await fetch(url, { redirect: 'manual' });
  await fetch(r.headers.get('location'));
  const fin = await until(() => seen.find((e) => e.method === 'login.finished'));
  assert.deepEqual(fin.params, { ok: true, email: 'user@example.com', planUsage: true });
  const chatgpt = (await a.call('state.get', {})).providers.find((p) => p.id === 'chatgpt');
  assert.deepEqual(chatgpt, { id: 'chatgpt', configured: true, email: 'user@example.com', planUsage: true });
  const models = await a.call('models.list', { provider: 'chatgpt' });
  assert.deepEqual(models.map((m) => m.id), ['gpt-6.2-sol', 'gpt-6.1-sol']);
  const rec = JSON.parse(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8')).chatgpt;
  const traffic = JSON.stringify(seen);
  for (const secret of [rec.access_token, rec.refresh_token, rec.id_token]) assert.ok(!traffic.includes(secret));
  assert.deepEqual(await a.call('logout', { provider: 'chatgpt' }), { revoked: true });
  const after = (await a.call('state.get', {})).providers.find((p) => p.id === 'chatgpt');
  assert.equal(after.configured, false);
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
