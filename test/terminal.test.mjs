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
  EventStream,
  encodeFrame,
  findCore,
  parseFrames,
  resizePayload,
} from '../packages/tui/dist/terminal/core.js';
import { TermScreen, translateInput } from '../packages/tui/dist/terminal/screen.js';
import { MOUSE_OFF, encodeMouse, isMouseInput, mouseOn, splitMouse } from '../packages/tui/dist/terminal/mouse.js';
import { activityOf, cleanText, describeActivity, needsAttention } from '../packages/tui/dist/terminal/activity.js';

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

test('Mouse reports are read apart from key presses', () => {
  const { keys, events } = splitMouse('a\x1b[<0;10;5M\x1b[<0;10;5mb\x1b[<65;3;4M\x1b[<36;12;6M\x1b[A');
  assert.equal(keys, 'ab\x1b[A');
  assert.equal(events.length, 4);
  assert.deepEqual(
    events.map((e) => [e.button, e.wheel, e.release, e.motion, e.shift, e.x, e.y]),
    [
      [0, null, false, false, false, 9, 4],
      [0, null, true, false, false, 9, 4],
      [3, 'down', false, false, false, 2, 3],
      [0, null, false, true, true, 11, 5],
    ],
  );
  assert.ok(isMouseInput('[<0;10;5M'));
  assert.ok(!isMouseInput('[A'));
});

test('The app turns mouse reports on and off in its own terminal', async () => {
  const outer = new TermScreen(20, 3);
  const write = (s) => new Promise((r) => outer.write(s, r));
  await write(mouseOn(false));
  assert.equal(outer.mouseMode, 'drag');
  assert.equal(outer.mouseEncoding, 'sgr');
  await write(mouseOn(true));
  assert.equal(outer.mouseMode, 'any');
  await write(mouseOn(false));
  assert.equal(outer.mouseMode, 'drag');
  await write(MOUSE_OFF);
  assert.equal(outer.mouseMode, 'none');
  outer.dispose();
});

test('Mouse reports reach a program only in the form it asked for', () => {
  const [press, release, wheel, drag] = splitMouse('\x1b[<0;10;5M\x1b[<0;10;5m\x1b[<64;3;4M\x1b[<32;12;6M').events;
  const [move] = splitMouse('\x1b[<35;12;6M').events;
  const show = (b) => (b ? b.toString('latin1') : null);
  assert.equal(show(encodeMouse(press, 2, 3, 'none', 'sgr')), null);
  assert.equal(show(encodeMouse(press, 2, 3, 'vt200', 'sgr')), '\x1b[<0;2;3M');
  assert.equal(show(encodeMouse(release, 2, 3, 'vt200', 'sgr')), '\x1b[<0;2;3m');
  assert.equal(show(encodeMouse(wheel, 2, 3, 'vt200', 'sgr')), '\x1b[<64;2;3M');
  // Moves: only with a button held in drag mode, and all of them in any mode.
  assert.equal(show(encodeMouse(drag, 2, 3, 'vt200', 'sgr')), null);
  assert.equal(show(encodeMouse(drag, 2, 3, 'drag', 'sgr')), '\x1b[<32;2;3M');
  assert.equal(show(encodeMouse(move, 2, 3, 'drag', 'sgr')), null);
  assert.equal(show(encodeMouse(move, 2, 3, 'any', 'sgr')), '\x1b[<35;2;3M');
  // X10: presses only. The original form: one byte each, release as button 3.
  assert.equal(show(encodeMouse(release, 2, 3, 'x10', 'default')), null);
  assert.deepEqual([...encodeMouse(press, 2, 3, 'vt200', 'default')], [0x1b, 0x5b, 0x4d, 32, 34, 35]);
  assert.deepEqual([...encodeMouse(release, 200, 3, 'vt200', 'default')], [0x1b, 0x5b, 0x4d, 35, 232, 35]);
  assert.equal(encodeMouse(press, 300, 3, 'vt200', 'default'), null);
  assert.equal(show(encodeMouse(press, 2, 3, 'vt200', 'urxvt')), '\x1b[32;2;3M');
});

test('The screen knows what the program asked for, and scrolls through history', async () => {
  const screen = new TermScreen(20, 3);
  const write = (s) => new Promise((r) => screen.write(s, r));
  assert.equal(screen.mouseMode, 'none');
  await write('\x1b[?1002h\x1b[?1006h');
  assert.equal(screen.mouseMode, 'drag');
  assert.equal(screen.mouseEncoding, 'sgr');
  await write('\x1b[?1006l\x1b[?1000l');
  assert.equal(screen.mouseEncoding, 'default');
  await write('\x1b[?1049h');
  assert.ok(screen.altScreen);
  await write('\x1b[?1049l');
  assert.ok(!screen.altScreen);

  await write(Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\r\n'));
  assert.deepEqual(screen.history, { lines: 7, up: 0 });
  screen.scroll(-2);
  assert.deepEqual(screen.history, { lines: 7, up: 2 });
  assert.deepEqual(
    screen.render(false).map((l) => strip(l).trim()),
    ['line 6', 'line 7', 'line 8'],
  );
  screen.scrollToTop();
  assert.equal(strip(screen.render(false)[0]).trim(), 'line 1');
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

test('What programs report is summed up for the list and the header', () => {
  const t = (records) => ({ id: '1', argv: [], labels: {}, cols: 80, rows: 24, status: 'running', attached: 0, created_at: 0, program_status: records });
  assert.equal(activityOf(t(undefined)), undefined);
  // The record that needs the user most wins; of equals, the main record.
  const main = { state: 'working', progress: 40, since: 1 };
  const child = { id: 'deploy', state: 'blocked', kind: 'permission', msg: 'Ship it?', since: 2 };
  assert.equal(activityOf(t([main, child])), child);
  assert.equal(activityOf(t([main, { id: 'a', state: 'working', since: 3 }])), main);
  assert.equal(describeActivity(main), 'working 40%');
  assert.equal(describeActivity(child), 'waiting for approval: Ship it?');
  assert.equal(describeActivity(child, false), 'waiting for approval');
  assert.equal(describeActivity({ state: 'error', msg: 'rsync failed', since: 0 }), 'failed: rsync failed');
  assert.equal(describeActivity({ state: 'blocked', since: 0 }), 'waiting for you');
  // Text that hides itself or turns around is shown as it really is.
  assert.equal(cleanText('pay \u202eredro\u202c now\u200b'), 'pay redro now');
  assert.equal(cleanText(' two\n lines '), 'two lines');
  assert.ok(needsAttention('done') && needsAttention('blocked') && needsAttention('error'));
  assert.ok(!needsAttention('working') && !needsAttention('idle'));
});

test('Events about terminals arrive as they happen', async () => {
  process.env.MOCK_CORE_STATE = tempDir('panallel-mock-core-');
  const ch = await CoreChannel.open(MOCK, { start: true });
  const events = [];
  const stream = await EventStream.open(MOCK, (e) => events.push(e));
  const t = await ch.start({ cols: 40, rows: 10 });
  await until(() => events.some((e) => e.event === 'terminal.started' && e.terminal.id === t.id), 'the started event');

  const att = await Attachment.open(MOCK, t.id, { cols: 40, rows: 10 }, { onData() {}, onExit() {} });
  att.write('status done All tests passed\r');
  await until(
    () => events.some((e) => e.event === 'terminal.changed' && e.terminal.program_status?.[0]?.state === 'done'),
    'the status',
  );
  const changed = events.find((e) => e.event === 'terminal.changed' && e.terminal.program_status);
  assert.equal(changed.terminal.program_status[0].msg, 'All tests passed');
  att.close();

  await ch.kill(t.id);
  await until(() => events.some((e) => e.event === 'terminal.removed' && e.id === t.id), 'the removed event');
  stream.close();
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
    // History comes as text with its colors, for scrolling back.
    const read = await ch.request('terminal.read', { id: t.id, format: 'vt', lines: 100 });
    assert.ok(strip(read.text).includes('got:ping'));
    att.detach();
    await ch.kill(t.id);
    screen.dispose();

    // A program reports what it is doing; the app hears it as an event.
    const events = [];
    const stream = await EventStream.open(real, (e) => events.push(e));
    const msg = Buffer.from('Tests passed ✓').toString('base64');
    const report = `process.stdout.write('\\x1b]7501;state=done:app=test:msg=${msg}\\x1b\\\\'); setTimeout(() => {}, 60000)`;
    const s = await ch.start({ argv: [process.execPath, '-e', report], cols: 60, rows: 10, cwd: os.homedir() });
    await until(
      () => events.some((e) => e.event === 'terminal.changed' && e.terminal.id === s.id && e.terminal.program_status?.[0]?.state === 'done'),
      'the status event',
      20000,
    );
    const done = events.find((e) => e.event === 'terminal.changed' && e.terminal.program_status).terminal.program_status[0];
    assert.equal(done.msg, 'Tests passed ✓');
    assert.equal(done.app, 'test');
    await ch.kill(s.id);
    await until(() => events.some((e) => e.event === 'terminal.removed' && e.id === s.id), 'the removed event');
    stream.close();
  } finally {
    await ch.request('server.stop', { all: true }).catch(() => undefined);
    ch.close();
    if (saved === undefined) delete process.env.PANALLEL_CORE_HOME;
    else process.env.PANALLEL_CORE_HOME = saved;
  }
});
