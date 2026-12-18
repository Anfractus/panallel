// The desktop app's main process, without Electron: what the window may ask
// for, and the terminals and files it shows (against the mock diptych-core).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoreChannel } from '../packages/client/dist/terminal/core.js';
import { coreAsset, installCommand, installedCore } from '../packages/client/dist/terminal/install.js';
import { Accounts } from '../apps/desktop/dist/main/accounts.js';
import { ChatBridge } from '../apps/desktop/dist/main/chat.js';
import * as check from '../apps/desktop/dist/main/checks.js';
import { FilesHub, folderLabel, folderPath } from '../apps/desktop/dist/main/files.js';
import { TerminalHub } from '../apps/desktop/dist/main/terminals.js';
import { FILES_ACTIONS, HISTORY_LINES } from '../apps/desktop/dist/shared/api.js';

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

// Git here reads none of this computer's settings, so the tests see the same git everywhere.
const gitHome = tempDir('diptych-git-home-');
fs.writeFileSync(path.join(gitHome, 'config'), '[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tautocrlf = false\n');
process.env.GIT_CONFIG_GLOBAL = path.join(gitHome, 'config');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = fs.realpathSync(os.tmpdir());
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const samePath = (a, b) => (process.platform === 'win32' ? a?.toLowerCase() === b?.toLowerCase() : a === b);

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

test('Files sent from the window are held to their number and size', () => {
  assert.equal(check.chatMethod('chat.attachment'), 'chat.attachment');
  const file = { name: 'a.png', type: 'image/png', data: 'iVBORw0KGgo=' };
  const send = (attachments) => check.chatParams('chat.send', { chatId: 'c', text: 'x', attachments });
  assert.deepEqual(send([file]).attachments, [file]);
  assert.deepEqual(check.chatParams('chat.send', { chatId: 'c', text: 'x' }), { chatId: 'c', text: 'x' });
  for (const bad of [
    'not a list',
    Array.from({ length: 9 }, () => file),
    [{ ...file, data: 3 }],
    [{ ...file, name: 'n'.repeat(1001) }],
    [{ name: 'a.txt', type: 'text/plain' }],
    [null],
    // More than ten megabytes, in base64.
    [{ ...file, data: 'A'.repeat(7_000_000) }, { ...file, data: 'A'.repeat(7_000_000) }],
  ]) {
    assert.throws(() => send(bad), check.BadRequest);
  }
  // Other requests are only checked to be plain objects here; the service checks the rest.
  assert.throws(() => check.chatParams('chat.get', []), check.BadRequest);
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

test('The window may ask only for the light or the dark window buttons', () => {
  assert.equal(check.windowTheme('light'), 'light');
  assert.equal(check.windowTheme('dark'), 'dark');
  for (const t of ['#ff0000', 'Dark', '', null, undefined, {}, ['dark']]) assert.throws(() => check.windowTheme(t), check.BadRequest, String(t));
});

test('The chat bridge refuses other requests before reaching the service', async () => {
  const bridge = new ChatBridge({ client: 'desktop-test', version: '0' }, { event() {}, status() {} });
  await assert.rejects(bridge.call('keys.set', { provider: 'deepseek', apiKey: 'x' }), /may not ask/);
  await assert.rejects(bridge.call('service.stop', {}), /may not ask/);
  await assert.rejects(bridge.call('state.get', ['x']), /Bad request/);
  bridge.dispose();
});

test('Keys and preferences from the settings window are checked', () => {
  for (const id of ['anfractus.deepseek', 'someone.thing-2']) assert.equal(check.extensionId(id), id);
  for (const id of ['deepseek', '', null, 1, '__proto__', '../x.y', 'a.b.c', 'A.b', 'a.b ']) assert.throws(() => check.extensionId(id), check.BadRequest, String(id));
  assert.equal(check.apiKey('  sk-abc123  '), 'sk-abc123');
  const secret = 'sk-very-secret-value';
  // A pasted key often ends with a new line.
  assert.equal(check.apiKey(`${secret}\r\n`), secret);
  for (const bad of ['', '   ', `${secret} more`, `${secret}\nmore`, `sk\u0000x`, 'k'.repeat(1001), 5, null]) {
    assert.throws(
      () => check.apiKey(bad),
      (err) => err instanceof check.BadRequest && !err.message.includes(secret),
    );
  }
  assert.deepEqual(check.preferencesPatch({ systemPrompt: 'Be brief.', effort: 'max' }), { systemPrompt: 'Be brief.', effort: 'max' });
  assert.deepEqual(check.preferencesPatch({ currency: { code: ' eur', rate: 0.92 } }), { currency: { code: 'EUR', rate: 0.92 } });
  assert.deepEqual(check.preferencesPatch({ currency: null }), { currency: null });
  assert.deepEqual(check.preferencesPatch({ budget: 40 }), { budget: 40 });
  assert.deepEqual(check.preferencesPatch({ budget: null }), { budget: null });
  for (const budget of [0, -1, '40', NaN, 2e9]) assert.throws(() => check.preferencesPatch({ budget }), check.BadRequest, String(budget));
  for (const p of ['overview', 'accounts', 'costs', 'chats', 'appearance']) assert.equal(check.settingsPage(p), p);
  for (const p of ['', 'Overview', 'keys', '#accounts', null, 1]) assert.throws(() => check.settingsPage(p), check.BadRequest, String(p));
  // Only these: the model and provider are chosen in the main window.
  for (const bad of [{ provider: 'chatgpt' }, { effort: 'huge' }, { currency: { code: 'EURO', rate: 1 } }, { currency: { code: 'EUR', rate: -1 } }, { systemPrompt: 3 }, []]) {
    assert.throws(() => check.preferencesPatch(bad), check.BadRequest);
  }
});

const DEEPSEEK = 'anfractus.deepseek';
const CHATGPT = 'anfractus.chatgpt';
const OPENAI = 'anfractus.openai';
const CLAUDE = 'anfractus.claude';

/** A service that answers what the accounts ask, with extensions whose status the test sets. */
function fakeAccountsService(settings, extensions) {
  const state = { settings, extensions, warnings: [] };
  const set = (id, status) => (state.extensions = state.extensions.map((e) => (e.id === id ? { ...e, status } : e)));
  const answers = {
    'state.get': () => ({ ...state, chats: [], streaming: [], warnings: state.warnings.splice(0) }),
    'keys.set': (p) => (set(p.extension, { configured: true }), state.extensions),
    'settings.set': (p) => Object.assign(state.settings, p.patch),
    'login.start': () => ({ url: 'https://auth.example.com/authorize?x=1' }),
    'login.cancel': () => ({}),
    'models.list': (p) => [{ id: `${p.extension}-first` }, { id: `${p.extension}-second` }],
    logout: (p) => (set(p.extension, { configured: false }), { revoked: false }),
  };
  return { state, set, answers };
}
const ext = (id, name, auth) => ({ id, name, auth, status: { configured: false } });

test('Keys and sign-in pick the model to use, as the terminal app does', async () => {
  const calls = [];
  const svc = fakeAccountsService({ provider: CHATGPT, model: 'gpt-x', thinking: true, effort: 'high', systemPrompt: '' }, [
    ext(DEEPSEEK, 'DeepSeek', { type: 'apiKey' }),
    ext(CHATGPT, 'ChatGPT', { type: 'signin', label: 'Sign in with ChatGPT' }),
    ext(OPENAI, 'OpenAI', { type: 'apiKey' }),
  ]);
  const { state } = svc;
  state.warnings.push('Your settings file was damaged.');
  const opened = [];
  const warnings = [];
  let changes = 0;
  const accounts = new Accounts(
    async (method, params) => {
      calls.push(method);
      return svc.answers[method](params);
    },
    '1.2.3',
    { openUrl: (u) => opened.push(u), changed: () => changes++, warnings: (w) => warnings.push(...w) },
  );

  // Warnings go to the main window, once.
  const first = await accounts.state();
  assert.equal(first.signingIn, null);
  assert.equal(first.version, '1.2.3');
  assert.deepEqual(warnings, ['Your settings file was damaged.']);
  await accounts.state();
  assert.equal(warnings.length, 1);

  // A first key is used right away when the extension chats use is not set up.
  assert.equal(await accounts.setKey(DEEPSEEK, 'sk-1'), 'DeepSeek key saved. You can start chatting right away.');
  assert.deepEqual([state.settings.provider, state.settings.model], [DEEPSEEK, `${DEEPSEEK}-first`]);
  // DeepSeek is set up now: an OpenAI key changes nothing else.
  assert.equal(await accounts.setKey(OPENAI, 'sk-2'), "OpenAI key saved. Pick one of its models in a chat's model menu.");
  assert.equal(state.settings.provider, DEEPSEEK);

  // Signing in opens the page and waits for the service; only its own sign-in's end counts.
  const signing = accounts.signIn(CHATGPT);
  await until(() => opened.length === 1, 'the sign-in page');
  assert.equal(opened[0], 'https://auth.example.com/authorize?x=1');
  assert.equal((await accounts.state()).signingIn, CHATGPT);
  await assert.rejects(accounts.signIn(CHATGPT), /already waiting/);
  accounts.loginFinished({ extension: 'someone.else', ok: false, message: 'Not this one.' });
  svc.set(CHATGPT, { configured: true, account: 'me@example.com', detail: 'Plan usage is on.' });
  accounts.loginFinished({ extension: CHATGPT, ok: true, account: 'me@example.com' });
  assert.deepEqual(await signing, { ok: true, message: "Connected to ChatGPT as me@example.com. Plan usage is on. Pick one of its models in a chat's model menu." });
  assert.equal(state.settings.provider, DEEPSEEK);
  assert.equal((await accounts.state()).signingIn, null);
  assert.ok(changes >= 2);

  // A sign-in that leaves the extension not ready, one the service lost, and one cancelled.
  const noPlan = accounts.signIn(CHATGPT);
  await until(() => opened.length === 2, 'the second sign-in page');
  svc.set(CHATGPT, { configured: false, account: 'me@example.com', detail: 'Plan usage was not allowed. Sign in again and allow it.' });
  accounts.loginFinished({ extension: CHATGPT, ok: true, account: 'me@example.com' });
  assert.deepEqual(await noPlan, { ok: false, message: 'Plan usage was not allowed. Sign in again and allow it.' });
  const lost = accounts.signIn(CHATGPT);
  await until(() => opened.length === 3, 'the third sign-in page');
  accounts.lost();
  assert.match((await lost).message, /Lost the connection/);
  const cancelled = accounts.signIn(CHATGPT);
  await until(() => opened.length === 4, 'the fourth sign-in page');
  await accounts.cancelSignIn();
  assert.ok(calls.includes('login.cancel'));
  accounts.loginFinished({ extension: CHATGPT, ok: false, message: 'Sign-in was cancelled.' });
  assert.deepEqual(await cancelled, { ok: false, message: 'Sign-in was cancelled.' });

  // Signing out moves chats to an extension that is ready, and says when it was not confirmed.
  svc.set(CHATGPT, { configured: true, account: 'me@example.com' });
  state.settings.provider = CHATGPT;
  assert.match(await accounts.signOut(CHATGPT), /ChatGPT did not confirm it/);
  assert.deepEqual([state.settings.provider, state.settings.model], [DEEPSEEK, `${DEEPSEEK}-first`]);
});

test('A first key starts chats on its first model when none is chosen; later keys change nothing else', async () => {
  const svc = fakeAccountsService({ provider: '', model: '' }, [ext(CLAUDE, 'Claude', { type: 'apiKey' })]);
  const accounts = new Accounts(async (method, params) => svc.answers[method](params), '1', { openUrl() {}, changed() {}, warnings() {} });
  assert.equal(await accounts.setKey(CLAUDE, 'sk-ant-1'), 'Claude key saved. You can start chatting right away.');
  assert.deepEqual([svc.state.settings.provider, svc.state.settings.model], [CLAUDE, `${CLAUDE}-first`]);
  // Claude is in use now: a new key changes nothing else.
  svc.state.settings.model = 'claude-haiku-5-5';
  assert.equal(await accounts.setKey(CLAUDE, 'sk-ant-2'), 'Claude key saved.');
  assert.equal(svc.state.settings.model, 'claude-haiku-5-5');
});

test('Without diptych-core, the hub says how to get it', async () => {
  const r = recorder();
  const hub = new TerminalHub(r.handlers, { core: null, env: { PATH: '' } });
  const absent = hub.missing();
  assert.match(absent.message, /diptych-core/);
  assert.equal(absent.canInstall, false, 'a hub given no diptych-core does not install one');
  assert.equal(absent.command, installCommand());
  assert.match(absent.guide, /^https:\/\/github\.com\/Anfractus\/diptych-core#install$/);
  assert.deepEqual(hub.groups(), []);
  await assert.rejects(hub.create(undefined, { cols: 80, rows: 24 }), /diptych-core/);
  await assert.rejects(hub.attach(1, { id: '1' }, { cols: 80, rows: 24 }), /diptych-core/);
  await assert.rejects(hub.install(), /diptych-core/);
  hub.close();

  // DIPTYCH_CORE names a program that is not there: that is not second-guessed.
  const named = new TerminalHub(recorder().handlers, { env: { PATH: '', DIPTYCH_CORE: path.join(tempDir('diptych-none-'), 'diptych-core') } });
  assert.equal(named.missing().canInstall, false);
  assert.match(named.missing().message, /set by DIPTYCH_CORE/);
  named.close();
});

test('The hub installs diptych-core once, and shows its terminals', { skip: !coreAsset() && 'no ready-made diptych-core for this system' }, async () => {
  const program = crypto.randomBytes(2000);
  const files = {
    [coreAsset()]: program,
    SHA256SUMS: Buffer.from(`${crypto.createHash('sha256').update(program).digest('hex')}  ${coreAsset()}\n`),
  };
  let downloads = 0;
  const server = http.createServer((req, res) => {
    const body = files[req.url.slice(1)];
    if (req.url.slice(1) === coreAsset()) downloads++;
    if (!body) res.writeHead(404).end();
    else res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const from = `http://127.0.0.1:${server.address().port}`;
  try {
    const env = { PATH: '', DIPTYCH_CORE_INSTALL_DIR: tempDir('diptych-desktop-install-') };
    const r = recorder();
    const hub = new TerminalHub(r.handlers, { env });
    const absent = hub.missing();
    assert.equal(absent.canInstall, true);
    assert.equal(absent.folder, env.DIPTYCH_CORE_INSTALL_DIR);

    // A program that does not start is said so, and nothing is used.
    await assert.rejects(hub.install({ from, version: () => Promise.reject(new Error('blocked')), addToPath: async () => true }), process.platform === 'win32' ? /Windows did not let it start\. If Smart App Control is on/ : /did not start on this computer/);
    assert.equal(hub.core, undefined);
    fs.rmSync(installedCore(env));

    const progress = [];
    const added = [];
    const how = {
      from,
      onProgress: (p) => progress.push(p),
      version: async () => 'diptych-core 9.9.9',
      addToPath: async (dir) => (added.push(dir), true),
    };
    const [one, two] = await Promise.all([hub.install(how), hub.install(how)]);
    assert.equal(one, 'diptych-core 9.9.9 is installed.');
    assert.equal(two, one);
    assert.equal(downloads, 2, 'one download for the failed try, one for both of these');
    assert.ok(fs.readFileSync(installedCore(env)).equals(program));
    assert.deepEqual(progress.at(-1), { received: program.length, total: program.length });
    assert.deepEqual(added, [env.DIPTYCH_CORE_INSTALL_DIR]);
    assert.deepEqual(hub.core, { file: installedCore(env) });
    assert.equal(env.PATH.split(path.delimiter)[0], env.DIPTYCH_CORE_INSTALL_DIR, 'terminals started from now on find it');
    assert.equal(hub.missing(), null);
    assert.deepEqual(r.lists.at(-1).map((g) => g.machine), [undefined], 'this computer is listed');
    assert.equal(await hub.install(how), 'diptych-core is already installed.');
    assert.equal(downloads, 2);
    hub.close();

    // Left alone, the PATH stays as it is.
    const quiet = { PATH: '', DIPTYCH_CORE_INSTALL_DIR: tempDir('diptych-desktop-install-'), DIPTYCH_CORE_NO_PATH: '1' };
    const hub2 = new TerminalHub(recorder().handlers, { env: quiet });
    let asked = false;
    await hub2.install({ from, version: async () => 'diptych-core 9.9.9', addToPath: async () => (asked = true) });
    assert.equal(asked, false);
    hub2.close();

    // One installed elsewhere is found when the window looks again.
    const later = { PATH: '', DIPTYCH_CORE_INSTALL_DIR: tempDir('diptych-desktop-install-') };
    const hub3 = new TerminalHub(recorder().handlers, { env: later });
    assert.notEqual(hub3.missing(), null);
    fs.writeFileSync(installedCore(later), program, { mode: 0o755 });
    assert.equal(hub3.missing(), null);
    assert.deepEqual(hub3.core, { file: installedCore(later) });
    hub3.close();
  } finally {
    server.close();
  }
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
  // The window keeps what the program wrote before it was shown.
  assert.ok(r.text(1).includes(`earlier output (history ${HISTORY_LINES})`));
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

test('File views open where asked, and from the home folder when not', () => {
  const home = path.join(os.tmpdir(), 'someone');
  assert.equal(folderPath(undefined, undefined, home), home);
  assert.equal(folderPath(undefined, '~', home), home);
  assert.equal(folderPath(undefined, '~/src', home), path.join(home, 'src'));
  assert.equal(folderPath(undefined, 'src', home), path.join(home, 'src'));
  // A machine's diptych-core takes paths from its own home folder.
  assert.equal(folderPath('vps', undefined, home), '.');
  assert.equal(folderPath('vps', '~', home), '.');
  assert.equal(folderPath('vps', '~/app', home), 'app');
  assert.equal(folderPath('vps', '/srv/app', home), '/srv/app');
  assert.equal(folderLabel(home, undefined, home), '~');
  assert.equal(folderLabel(path.join(home, 'src'), undefined, home), `~${path.sep}src`);
  assert.equal(folderLabel(home + '-else', undefined, home), home + '-else');
  assert.equal(folderLabel('/home/someone', 'vps', home), '/home/someone');
});

test('What the window asks of the file view is checked', () => {
  for (const k of ['tree', 'changes']) assert.equal(check.filesKind(k), k);
  for (const k of ['files', '', 1, undefined, null, '__proto__']) assert.throws(() => check.filesKind(k), check.BadRequest);
  for (const a of FILES_ACTIONS) assert.equal(check.filesAction(a), a);
  for (const a of ['close', 'write', 'toString', '__proto__', '', 2, null]) assert.throws(() => check.filesAction(a), check.BadRequest);
  assert.equal(check.filePath('C:\\Users\\someone'), 'C:\\Users\\someone');
  assert.equal(check.filePath('/srv/app'), '/srv/app');
  for (const p of ['', 'a\0b', 'x'.repeat(4097), 3, {}, ['/srv']]) assert.throws(() => check.filePath(p), check.BadRequest);
  for (const p of [undefined, null, '']) assert.equal(check.optionalPath(p), undefined);
  assert.throws(() => check.optionalPath('a\0'), check.BadRequest);
});

test('The file view shows a folder, a file and what changed, and stops when closed', async () => {
  process.env.MOCK_CORE_STATE = tempDir('diptych-desktop-core-');
  const dir = fs.realpathSync(tempDir('diptych-desktop-repo-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'main.rs'), 'fn main() {\n    println!("one");\n}\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Hello\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(dir, 'src', 'main.rs'), 'fn main() {\n    println!("two");\n}\n');
  fs.writeFileSync(path.join(dir, 'notes.md'), 'new\n');

  const r = recorder();
  const terms = new TerminalHub(r.handlers, { core: MOCK });
  const sent = [];
  // The repository stands in for the home folder.
  const files = new FilesHub((m) => terms.link(m), (s) => sent.push(s), dir);
  const last = () => sent.at(-1);
  // A long preview or diff is sent once, when it changes; the window keeps it.
  const kept = (kind, field) => {
    for (let i = sent.length - 1; i >= 0; i--) {
      const s = sent[i];
      if (s?.kind !== kind || s.id !== last()?.id) return null;
      if (s[field + 'Changed']) return s[field];
    }
    return null;
  };
  try {
    const tree = await files.open('tree', undefined, undefined);
    assert.equal(tree, last());
    assert.equal(tree.kind, 'tree');
    assert.ok(samePath(tree.root, dir));
    assert.equal(tree.label, '~');
    assert.equal(tree.parent, true);
    const names = tree.rows.filter((x) => x.kind === 'entry').map((x) => x.name);
    for (const n of ['.git', 'src', 'README.md', 'notes.md']) assert.ok(names.includes(n), n);
    // Folders come first.
    assert.ok(names.indexOf('src') < names.indexOf('README.md'));

    const readme = tree.rows.find((x) => x.name === 'README.md');
    files.select(readme.path);
    await until(() => kept('tree', 'preview')?.path === readme.path && kept('tree', 'preview').lines, 'the preview');
    assert.equal(kept('tree', 'preview').lines[0], '# Hello');
    assert.equal(last().selected, readme.path);

    const src = tree.rows.find((x) => x.name === 'src');
    await files.toggle(src.path);
    await until(() => last().rows?.some((x) => x.name === 'main.rs' && x.depth === 1), 'the open folder');
    await files.toggle(src.path);
    await until(() => !last().rows.some((x) => x.name === 'main.rs'), 'the closed folder');
    await files.act('first');
    await until(() => last().selected === tree.rows.find((x) => x.kind === 'entry').path, 'the first entry');

    // The changes in the repository of the selected file.
    files.select(readme.path);
    await files.act('switch');
    assert.equal(last().kind, 'changes');
    assert.equal(last().id, tree.id + 1);
    await until(() => last().loaded, 'the changes');
    assert.equal(last().branch, 'main');
    assert.deepEqual(
      last().changes.map((c) => [c.kind, c.path]),
      [
        ['untracked', 'notes.md'],
        ['modified', 'src/main.rs'],
      ],
    );
    files.select('src/main.rs');
    await until(() => kept('changes', 'diff')?.path === 'src/main.rs' && !kept('changes', 'diff').loading, 'the diff');
    const lines = kept('changes', 'diff').diff.hunks.flatMap((h) => h.lines.filter((l) => l.kind !== 'context').map((l) => `${l.kind} ${l.text}`));
    assert.deepEqual(lines, ['del     println!("one");', 'add     println!("two");']);
    // A change made meanwhile shows up by itself.
    fs.writeFileSync(path.join(dir, 'later.txt'), 'later\n');
    await until(() => last().changes.some((c) => c.path === 'later.txt'), 'a change made meanwhile');

    // Back to the tree, on the same file.
    await files.act('switch');
    assert.equal(last().kind, 'tree');
    assert.ok(samePath(last().selected, path.join(dir, 'src', 'main.rs')));
    assert.ok(last().rows.some((x) => x.name === 'main.rs'));

    // Up a folder, with the one it came from selected.
    await files.act('parent');
    assert.ok(samePath(last().root, path.dirname(dir)));
    assert.ok(samePath(last().selected, dir));

    // A folder outside any repository says so.
    const plain = fs.realpathSync(tempDir('diptych-desktop-plain-'));
    const before = last().id;
    await assert.rejects(files.open('changes', undefined, plain), /is not in a git repository/);
    // The view that was open stays open.
    assert.equal(last().kind, 'tree');
    assert.equal(last().id, before);

    files.close();
    assert.equal(last(), null);
    const count = sent.length;
    fs.writeFileSync(path.join(dir, 'after.txt'), 'after\n');
    await new Promise((res) => setTimeout(res, 600));
    assert.equal(sent.length, count);
  } finally {
    files.close();
    terms.close();
  }
});
