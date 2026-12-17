// The desktop app's main process, without Electron: what the window may ask
// for, and the terminals it shows (against the mock diptych-core).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoreChannel } from '../packages/client/dist/terminal/core.js';
import { ChatBridge } from '../apps/desktop/dist/main/chat.js';
import * as check from '../apps/desktop/dist/main/checks.js';
import { TerminalHub } from '../apps/desktop/dist/main/terminals.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOCK = { file: process.execPath, args: [path.join(here, 'mock-core.mjs')] };
const made = [];
const tempDir = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  made.push(dir);
  return dir;
};

after(() => {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch {
      // harmless leftover in the temp folder
    }
  }
});

async function until(ok, what, ms = 10000) {
  const start = Date.now();
  while (!ok()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function recorder() {
  const r = { lists: [], term: [], notices: [], activity: [] };
  r.handlers = {
    list: (g) => r.lists.push(g),
    term: (e) => r.term.push(e),
    notice: (text, tone) => r.notices.push({ text, tone }),
    activity: (t, s, shown) => r.activity.push({ t, s, shown }),
  };
  r.text = (seq) =>
    r.term
      .filter((e) => e.kind === 'data' && e.seq === seq)
      .map((e) => Buffer.from(e.data).toString('utf8'))
      .join('');
  return r;
}

test('The window may only ask for what it needs', () => {
  for (const m of ['state.get', 'chat.list', 'chat.get', 'chat.send', 'chat.stop', 'chat.delete', 'settings.set', 'models.list']) assert.equal(check.chatMethod(m), m);
  // Keys, sign-in and stopping the service stay out of the window's reach.
  for (const m of ['keys.set', 'login.start', 'login.cancel', 'logout', 'service.stop', 'service.status', 'hello', 'auth', '__proto__', 'toString', 1, undefined, null]) {
    assert.throws(() => check.chatMethod(m), check.BadRequest, String(m));
  }
  assert.deepEqual(check.plainObject({ id: 'x' }), { id: 'x' });
  for (const v of [null, undefined, [], 'x', 3, Object.create(null), new Date()]) assert.throws(() => check.plainObject(v), check.BadRequest);
});

test('Terminals, machines and sizes from the window are checked', () => {
  assert.equal(check.machine(undefined), undefined);
  assert.equal(check.machine(''), undefined);
  assert.equal(check.machine(null), undefined);
  assert.equal(check.machine('vps'), 'vps');
  assert.equal(check.machine('build-box-2'), 'build-box-2');
  // Nothing that could be read as an option or a path.
  for (const m of ['-x', '--on', '../x', 'VPS', 'a b', 'x'.repeat(33), 5, {}]) assert.throws(() => check.machine(m), check.BadRequest, String(m));

  assert.deepEqual(check.termRef({ id: '12' }), { id: '12' });
  assert.deepEqual(check.termRef({ id: '12', machine: 'vps', extra: 'dropped' }), { machine: 'vps', id: '12' });
  for (const r of [{ id: '../1' }, { id: '' }, { id: 1 }, { id: 'x'.repeat(65) }, { id: '1', machine: '--on' }, null, '1']) {
    assert.throws(() => check.termRef(r), check.BadRequest, JSON.stringify(r));
  }

  assert.deepEqual(check.size(80, 24), { cols: 80, rows: 24 });
  for (const [c, r] of [[0, 24], [80, 0], [80.5, 24], ['80', 24], [1001, 24], [80, 501], [NaN, 24]]) assert.throws(() => check.size(c, r), check.BadRequest);
  assert.equal(check.seq(0), 0);
  for (const s of [-1, 1.5, '1', Number.MAX_SAFE_INTEGER + 2]) assert.throws(() => check.seq(s), check.BadRequest);

  assert.equal(check.text('ls\r'), 'ls\r');
  assert.throws(() => check.text(5), check.BadRequest);
  assert.throws(() => check.text('x'.repeat(check.MAX_INPUT + 1)), check.BadRequest);
});

test('Only web links open in the browser', () => {
  assert.equal(check.webLink('https://example.com/a b'), 'https://example.com/a%20b');
  assert.equal(check.webLink('http://localhost:3000/'), 'http://localhost:3000/');
  for (const u of ['javascript:alert(1)', 'file:///C:/Windows/system32/calc.exe', 'app://diptych/index.html', 'ms-settings:', 'not a link', '', 7, `https://x.com/${'a'.repeat(9000)}`]) {
    assert.equal(check.webLink(u), undefined, String(u).slice(0, 40));
  }
});

test('The chat bridge refuses other requests before reaching the service', async () => {
  const bridge = new ChatBridge({ client: 'desktop-test', version: '0' }, { event() {}, status() {} });
  await assert.rejects(bridge.call('keys.set', { provider: 'deepseek', apiKey: 'x' }), /may not ask/);
  await assert.rejects(bridge.call('service.stop', {}), /may not ask/);
  await assert.rejects(bridge.call('state.get', ['x']), /Bad request/);
  bridge.dispose();
});

test('Without diptych-core, the hub says how to get it', async () => {
  const r = recorder();
  const hub = new TerminalHub(r.handlers, { core: null, env: { PATH: '' } });
  assert.match(hub.missing(), /diptych-core/);
  assert.deepEqual(hub.groups(), []);
  await assert.rejects(hub.create(undefined, { cols: 80, rows: 24 }), /diptych-core/);
  await assert.rejects(hub.attach(1, { id: '1' }, { cols: 80, rows: 24 }), /diptych-core/);
  hub.close();
});

test('The hub starts, shows, types into, resizes and closes terminals', async () => {
  process.env.MOCK_CORE_STATE = tempDir('diptych-desktop-core-');
  const r = recorder();
  const hub = new TerminalHub(r.handlers, { core: MOCK });
  assert.equal(hub.missing(), null);
  hub.refresh();
  // No server yet, and looking does not start one.
  await until(() => r.lists.at(-1)?.[0]?.state === 'stopped', 'the first look');

  const ref = await hub.create(undefined, { cols: 40, rows: 10 });
  assert.deepEqual(Object.keys(ref), ['id']);
  assert.ok(hub.groups()[0].terminals.some((t) => t.id === ref.id));
  assert.equal(hub.groups()[0].terminals.find((t) => t.id === ref.id).cwd, os.homedir());

  const shown = await hub.attach(1, ref, { cols: 40, rows: 10 });
  assert.equal(shown.state, 'running');
  assert.equal(shown.info.id, ref.id);
  await until(() => r.text(1).includes('mock$'), 'the prompt');
  hub.input('hello\r', false);
  await until(() => r.text(1).includes('you typed: hello'), 'the echo');
  hub.resize({ cols: 50, rows: 12 });
  await until(() => r.text(1).includes('[size 50x12]'), 'the new size');

  // Showing it again under a new number: only the new number's output comes.
  const before = r.term.length;
  await hub.attach(2, ref, { cols: 50, rows: 12 });
  await until(() => r.text(2).includes('mock$'), 'the screen again');
  assert.ok(r.term.slice(before).every((e) => e.seq === 2), 'nothing for the old number');

  hub.input('exit\r', false);
  await until(() => r.term.some((e) => e.kind === 'exit' && e.seq === 2 && e.exitCode === 0), 'the end of the program');
  assert.ok(!r.term.some((e) => e.kind === 'lost'), 'an ended program is not a lost connection');

  // An ended terminal still shows its last screen.
  const ended = await hub.attach(3, ref, { cols: 40, rows: 10 });
  assert.equal(ended.state, 'ended');
  assert.equal(ended.exitCode, 0);
  await until(() => r.text(3).includes('bye'), 'the last screen');

  await hub.kill(ref);
  assert.deepEqual(hub.groups()[0].terminals, []);
  assert.ok(r.notices.some((n) => n.text === 'Terminal closed.' && n.tone === 'ok'));
  hub.close();
});

test('A terminal closed elsewhere leaves the screen', async () => {
  process.env.MOCK_CORE_STATE = tempDir('diptych-desktop-core-');
  const r = recorder();
  const hub = new TerminalHub(r.handlers, { core: MOCK });
  const ref = await hub.create(undefined, { cols: 40, rows: 10 });
  await hub.attach(7, ref, { cols: 40, rows: 10 });
  await until(() => r.text(7).includes('mock$'), 'the prompt');

  const ch = await CoreChannel.open(MOCK, { start: false });
  await ch.kill(ref.id);
  ch.close();
  hub.refresh();
  await until(() => r.term.some((e) => e.kind === 'closed' && e.seq === 7), 'the closed event', 20000);
  assert.ok(r.notices.some((n) => n.text === 'The terminal was closed.'));
  hub.close();
});
