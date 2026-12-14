// Tests for terminals: the panallel-core client (against a stand-in, and against the
// real program when PANALLEL_CORE points to it) and drawing the screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import stringWidth from 'string-width';
import {
  Attachment,
  CoreChannel,
  encodeFrame,
  findCore,
  parseFrames,
  resizePayload,
} from '../packages/tui/dist/terminal/core.js';
import { TermScreen, translateInput } from '../packages/tui/dist/terminal/screen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOCK = { file: process.execPath, args: [path.join(here, 'mock-core.mjs')] };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tempDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));

async function until(check, what, ms = 10000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('panallel-core is found through PANALLEL_CORE or absolute PATH entries only', () => {
  const dir = tempDir('panallel-core-bin-');
  const exe = path.join(dir, process.platform === 'win32' ? 'panallel-core.exe' : 'panallel-core');
  fs.writeFileSync(exe, '');
  fs.chmodSync(exe, 0o755);
  assert.deepEqual(findCore({ PATH: ['relative', dir].join(path.delimiter) }), { file: exe });
  assert.equal(findCore({ PATH: 'relative' }), undefined);
  assert.deepEqual(findCore({ PANALLEL_CORE: exe, PATH: '' }), { file: exe });
  assert.equal(findCore({ PANALLEL_CORE: path.join(dir, 'missing'), PATH: dir }), undefined);
});

test('Frames are read across chunk boundaries', () => {
  const bytes = Buffer.concat([encodeFrame(1, Buffer.from('héllo')), encodeFrame(2, resizePayload(120, 40)), encodeFrame(4)]);
  const first = parseFrames(bytes.subarray(0, 7));
  assert.equal(first.frames.length, 0);
  const all = parseFrames(bytes);
  assert.deepEqual(
    all.frames.map((f) => f.kind),
    [1, 2, 4],
  );
  assert.equal(all.frames[0].payload.toString('utf8'), 'héllo');
  assert.equal(all.frames[1].payload.readUInt16LE(0), 120);
  assert.equal(all.frames[1].payload.readUInt16LE(2), 40);
  assert.equal(all.rest.length, 0);
  assert.throws(() => parseFrames(Buffer.from([1, 0, 0, 0, 0x7f])), /too large/);
});

test('The screen is drawn with styles, wide characters and the cursor', async () => {
  const screen = new TermScreen(20, 4);
  await new Promise((r) => screen.write('\x1b[1;31mRed\x1b[0m 漢字 😀 ok\r\nnext', r));
  const lines = screen.render(true);
  assert.equal(lines.length, 4);
  for (const l of lines) assert.equal(stringWidth(l), 20);
  assert.equal(strip(lines[0]).trimEnd(), 'Red 漢字 😀 ok');
  // One code per sequence: the layout code reads them one by one.
  assert.ok(lines[0].includes('\x1b[1m\x1b[31mRed'));
  assert.ok(!/\x1b\[\d+;\d+m/.test(lines[0].replace(/\x1b\[[34]8;[25];[\d;]+m/g, '')));
  // The cursor sits after "next".
  assert.ok(lines[1].includes('next\x1b[7m '));
  await new Promise((r) => screen.write('\x1b[?25l', r));
  assert.ok(!screen.render(true)[1].includes('\x1b[7m'));
  assert.ok(!screen.render(false).join('').includes('\x1b[7m'));
  screen.resize(10, 2);
  assert.deepEqual(
    screen.render(false).map((l) => stringWidth(l)),
    [10, 10],
  );
  screen.dispose();
});

test('Key presses are passed on the way the program asked for', () => {
  const plain = { appCursorKeys: false, bracketedPaste: false };
  assert.equal(translateInput('\x1b[A\x1b[1;5C', plain), '\x1b[A\x1b[1;5C');
  assert.equal(translateInput('\x1b[A\x1b[D\x1b[H\x1b[1;5C', { appCursorKeys: true, bracketedPaste: false }), '\x1bOA\x1bOD\x1bOH\x1b[1;5C');
  assert.equal(translateInput('\x1b[200~ls\r\x1b[201~', plain), 'ls\r');
  assert.equal(translateInput('\x1b[200~ls\r\x1b[201~', { appCursorKeys: false, bracketedPaste: true }), '\x1b[200~ls\r\x1b[201~');
});

test('Terminals are listed, started, shown, typed into, resized and closed', async () => {
  process.env.MOCK_CORE_STATE = tempDir('panallel-mock-core-');
  await assert.rejects(CoreChannel.open(MOCK, { start: false }), (err) => err.code === 'not-running');

  const ch = await CoreChannel.open(MOCK, { start: true });
  assert.deepEqual(await ch.list(), []);
  const t = await ch.start({ cols: 40, rows: 10, cwd: os.homedir() });
  assert.equal(t.status, 'running');
  assert.deepEqual(
    (await ch.list()).map((x) => x.id),
    [t.id],
  );

  let out = '';
  let exit;
  const att = await Attachment.open(MOCK, t.id, { cols: 40, rows: 10 }, {
    onData: (d) => (out += d.toString('utf8')),
    onExit: (code) => (exit = code),
  });
  assert.equal(att.info.id, t.id);
  await until(() => out.includes('mock$'), 'the prompt');
  att.write('hello\r');
  await until(() => out.includes('you typed: hello'), 'the echo');
  att.resize(50, 12);
  await until(() => out.includes('[size 50x12]'), 'the new size');
  let closed = false;
  att.onClose(() => (closed = true));
  att.write('exit\r');
  await until(() => exit === 0 && closed, 'the end of the program');

  // An ended terminal still shows its last screen, then says it ended.
  let again = '';
  let exitAgain;
  const att2 = await Attachment.open(MOCK, t.id, { cols: 40, rows: 10 }, {
    onData: (d) => (again += d.toString('utf8')),
    onExit: (code) => (exitAgain = code),
  });
  await until(() => exitAgain === 0 && again.includes('bye'), 'the last screen');
  att2.close();

  await ch.kill(t.id);
  assert.deepEqual(await ch.list(), []);
  await assert.rejects(ch.kill(t.id), (err) => err.code === -32001);
  await assert.rejects(Attachment.open(MOCK, t.id, { cols: 40, rows: 10 }, { onData() {}, onExit() {} }), (err) => err.code === -32001);
  ch.close();
});

const real = process.env.PANALLEL_CORE ? findCore() : undefined;
test('The real panallel-core runs a program in a terminal', { skip: real ? false : 'set PANALLEL_CORE to run it' }, async () => {
  const home = tempDir('panallel-core-home-');
  const saved = process.env.PANALLEL_CORE_HOME;
  process.env.PANALLEL_CORE_HOME = home;
  const ch = await CoreChannel.open(real, { start: true });
  try {
    const echo = "process.stdin.on('data', (d) => process.stdout.write('got:' + d.toString().trim() + '\\n'))";
    const t = await ch.start({ argv: [process.execPath, '-e', echo], cols: 60, rows: 10, cwd: os.homedir() });
    const screen = new TermScreen(60, 10);
    const att = await Attachment.open(real, t.id, { cols: 60, rows: 10 }, { onData: (d) => screen.write(d), onExit() {} });
    const text = () => screen.render(false).map(strip).join('\n');
    // Give the program a moment to start listening.
    await new Promise((r) => setTimeout(r, 500));
    att.write('ping\r');
    await until(() => text().includes('got:ping'), 'the echo from the program', 20000);
    att.detach();
    await ch.kill(t.id);
    screen.dispose();
  } finally {
    await ch.request('server.stop', { all: true }).catch(() => undefined);
    ch.close();
    if (saved === undefined) delete process.env.PANALLEL_CORE_HOME;
    else process.env.PANALLEL_CORE_HOME = saved;
  }
});
