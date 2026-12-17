// Tests for terminals: the diptych-core client (against a stand-in, and against the
// real program when DIPTYCH_CORE points to it) and drawing the screen.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import stringWidth from 'string-width';
import {
  Attachment,
  CoreChannel,
  EventStream,
  Mux,
  encodeFrame,
  findCore,
  parseFrames,
  resizePayload,
} from '../packages/client/dist/terminal/core.js';
import { TermScreen, translateInput } from '../packages/tui/dist/terminal/screen.js';
import { MOUSE_OFF, encodeMouse, isMouseInput, mouseOn, splitMouse } from '../packages/tui/dist/terminal/mouse.js';
import { activityOf, cleanText, commandText, describeActivity, needsAttention } from '../packages/client/dist/terminal/activity.js';
import { CoreLink, listMachines, termKey } from '../packages/client/dist/terminal/link.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOCK = { file: process.execPath, args: [path.join(here, 'mock-core.mjs')] };
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const made = [];
const tempDir = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  made.push(dir);
  return dir;
};
// A stopped diptych-core may hold its files for a moment; what cannot go is left behind.
after(() => {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch {
      // harmless leftover in the temp folder
    }
  }
});

async function until(check, what, ms = 10000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('diptych-core is found through DIPTYCH_CORE, absolute PATH entries, then where it is installed', () => {
  const name = process.platform === 'win32' ? 'diptych-core.exe' : 'diptych-core';
  const dir = tempDir('diptych-core-bin-');
  const exe = path.join(dir, name);
  fs.writeFileSync(exe, '');
  fs.chmodSync(exe, 0o755);
  const installDir = tempDir('diptych-core-installed-');
  const none = { DIPTYCH_CORE_INSTALL_DIR: installDir };
  assert.deepEqual(findCore({ ...none, PATH: ['relative', dir].join(path.delimiter) }), { file: exe });
  assert.equal(findCore({ ...none, PATH: 'relative' }), undefined);
  assert.deepEqual(findCore({ ...none, DIPTYCH_CORE: exe, PATH: '' }), { file: exe });
  assert.equal(findCore({ ...none, DIPTYCH_CORE: path.join(dir, 'missing'), PATH: dir }), undefined);
  // Installed, but not on PATH.
  const installed = path.join(installDir, name);
  fs.writeFileSync(installed, '');
  fs.chmodSync(installed, 0o755);
  assert.deepEqual(findCore({ ...none, PATH: 'relative' }), { file: installed });
  assert.deepEqual(findCore({ ...none, PATH: dir }), { file: exe }, 'PATH comes first');
  assert.equal(findCore({ ...none, DIPTYCH_CORE: path.join(dir, 'missing'), PATH: '' }), undefined, 'DIPTYCH_CORE is not second-guessed');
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
  process.env.MOCK_CORE_STATE = tempDir('diptych-mock-core-');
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

test('Commands to run again are shown on one line, as they are', () => {
  assert.equal(commandText(['nvim', '-S', 'C:\\Users\\me\\web session.vim']), 'nvim -S "C:\\Users\\me\\web session.vim"');
  assert.equal(commandText(['echo', '', 'say "hi"']), 'echo "" "say \\"hi\\""');
  // Nothing can hide or turn around part of the command.
  assert.equal(commandText(['rm\u202e', 'a\nb', 'x\u200by']), 'rm "a b" xy');
});

test('Terminals that came back after a restart wait until they are resumed', async () => {
  const dir = tempDir('diptych-mock-core-');
  process.env.MOCK_CORE_STATE = dir;
  const base = { labels: {}, cols: 40, rows: 10, status: 'exited', attached: 0, created_at: 1, waiting: true };
  const asked = { ...base, id: '1', argv: ['editor'], resume: { argv: ['editor', '--restore'], cwd: os.homedir(), reported: true } };
  const plain = { ...base, id: '2', argv: ['server'], resume: { argv: ['server'], reported: false } };
  fs.writeFileSync(path.join(dir, 'terminals.json'), JSON.stringify([asked, plain]));
  const ch = await CoreChannel.open(MOCK, { start: true });
  const events = [];
  const stream = await EventStream.open(MOCK, (e) => events.push(e));
  assert.deepEqual(
    (await ch.list()).map((t) => [t.id, t.waiting]),
    [
      ['1', true],
      ['2', true],
    ],
  );

  const ran = await ch.resume('1', false);
  assert.equal(ran.status, 'running');
  assert.deepEqual(ran.argv, ['editor', '--restore']);
  assert.equal(ran.waiting, undefined);
  await until(() => events.some((e) => e.event === 'terminal.changed' && e.terminal.id === '1' && e.terminal.status === 'running'), 'the change');
  await assert.rejects(ch.resume('1', false), (err) => err.code === -32004);

  const shell = await ch.resume('2', true);
  assert.deepEqual(shell.argv, ['mock-shell']);
  assert.equal(shell.resume, undefined);
  await assert.rejects(ch.resume('9', false), (err) => err.code === -32001);
  stream.close();
  ch.close();
});

test('Events about terminals arrive as they happen', async () => {
  process.env.MOCK_CORE_STATE = tempDir('diptych-mock-core-');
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

test('Machines are listed, and each has its own terminals', async () => {
  const dir = tempDir('diptych-mock-core-');
  process.env.MOCK_CORE_STATE = dir;
  assert.deepEqual(await listMachines(MOCK), []);
  const machines = [
    { name: 'vps', destination: 'me@vps.example' },
    { name: 'down', destination: 'down.example', unreachable: true },
    // A diptych-core from before it could carry several connections at once.
    { name: 'old', destination: 'old.example', noMux: true },
    // Never passed on: it would read as an option.
    { name: '-oProxyCommand=x', destination: 'x' },
  ];
  fs.writeFileSync(path.join(dir, 'machines.json'), JSON.stringify(machines));
  assert.deepEqual(await listMachines(MOCK), ['vps', 'down', 'old']);

  let changes = 0;
  const local = new CoreLink(MOCK, undefined, () => changes++);
  const vps = new CoreLink(MOCK, 'vps', () => changes++);
  const down = new CoreLink(MOCK, 'down', () => changes++);
  const old = new CoreLink(MOCK, 'old', () => changes++);
  try {
    assert.deepEqual(vps.cmd.args.slice(-2), ['--on', 'vps']);
    // A machine's connections share one; this computer's each have their own.
    assert.ok(vps.target() instanceof Mux);
    assert.equal(vps.target(), vps.target());
    assert.equal(local.target(), local.cmd);
    // No server there yet is not an error; a machine that cannot be reached is.
    await assert.rejects(vps.connect(false), (err) => err.code === 'not-running');
    assert.equal(vps.state, 'stopped');
    assert.equal(vps.error, undefined);
    await assert.rejects(down.connect(false), (err) => err.code === 'closed');
    assert.equal(down.state, 'unreachable');
    assert.match(down.error, /Connection timed out/);
    assert.ok(changes >= 2);

    // A terminal started on the machine is listed there only, as the machine's.
    const ch = await vps.connect(true);
    assert.equal(vps.state, 'ready');
    const t = await ch.start({ cols: 40, rows: 10 });
    await vps.readList();
    assert.deepEqual(
      vps.terminals.map((x) => [x.id, x.machine]),
      [[t.id, 'vps']],
    );
    await assert.rejects(local.connect(false), (err) => err.code === 'not-running');
    const lt = await (await local.connect(true)).start({ cols: 40, rows: 10 });
    await local.readList();
    assert.deepEqual(
      local.terminals.map((x) => [x.id, x.machine]),
      [[lt.id, undefined]],
    );
    // The same id on two machines is two terminals.
    assert.equal(lt.id, t.id);
    assert.notEqual(termKey(local.terminals[0]), termKey(vps.terminals[0]));

    // Typing reaches the terminal on the machine.
    let out = '';
    const att = await Attachment.open(vps.target(), t.id, { cols: 40, rows: 10 }, { onData: (d) => (out += d.toString('utf8')), onExit() {} });
    att.write('hi\r');
    await until(() => out.includes('you typed: hi'), 'the echo on the machine');
    att.detach();

    // A terminal started there from elsewhere shows up as it happens.
    // (Its own SSH connection, as another app would have.)
    const other = await CoreChannel.open(vps.cmd, { start: false });
    const t2 = await other.start({ cols: 40, rows: 10 });
    await until(() => vps.terminals.some((x) => x.id === t2.id), 'the event from the machine');
    other.close();
    assert.deepEqual(
      local.terminals.map((x) => x.id),
      [lt.id],
    );

    // An older diptych-core on the machine: one connection each, as before.
    const oc = await old.connect(true);
    await oc.start({ cols: 40, rows: 10 });
    await old.readList();
    assert.equal(old.terminals.length, 1);
    assert.equal(old.target(), old.cmd);
  } finally {
    local.close();
    vps.close();
    down.close();
    old.close();
  }
  await assert.rejects(vps.connect(false), /removed/);
});

test('One process carries many connections', async () => {
  process.env.MOCK_CORE_STATE = tempDir('diptych-mock-core-');
  const mux = new Mux(MOCK);
  try {
    await assert.rejects(CoreChannel.open(mux, { start: false }), (err) => err.code === 'not-running');
    const ch = await CoreChannel.open(mux, { start: true });
    const events = [];
    const stream = await EventStream.open(mux, (e) => events.push(e));
    const t = await ch.start({ cols: 40, rows: 10 });
    await until(() => events.some((e) => e.event === 'terminal.started' && e.terminal.id === t.id), 'the started event');

    let out = '';
    const att = await Attachment.open(mux, t.id, { cols: 40, rows: 10 }, { onData: (d) => (out += d.toString('utf8')), onExit() {} });
    // Longer than one frame.
    const long = 'x'.repeat(70000);
    att.write(long + '\r');
    await until(() => out.includes('you typed: ' + long), 'a long line');

    // Ending one connection leaves the others.
    let detached = false;
    att.onClose(() => (detached = true));
    att.detach();
    await until(() => detached, 'the detach');
    assert.deepEqual(
      (await ch.list()).map((x) => x.id),
      [t.id],
    );

    // Ending the process ends them all.
    let ended = 0;
    ch.onClose(() => ended++);
    stream.onClose(() => ended++);
    mux.close();
    await until(() => ended === 2 && !mux.open, 'every connection to end');
    await assert.rejects(CoreChannel.open(mux, { start: true }), (err) => err.code === 'closed');
  } finally {
    mux.close();
  }
});

const real = process.env.DIPTYCH_CORE ? findCore() : undefined;

/** Ends every terminal of the diptych-core in DIPTYCH_CORE_HOME, and waits until it is gone. */
function stopAll(core) {
  try {
    execFileSync(core.file, ['server', 'stop', '--all'], { stdio: 'ignore', timeout: 30000 });
  } catch {
    // not running
  }
}
test('The real diptych-core runs a program in a terminal', { skip: real ? false : 'set DIPTYCH_CORE to run it' }, async () => {
  const home = tempDir('diptych-core-home-');
  const saved = process.env.DIPTYCH_CORE_HOME;
  process.env.DIPTYCH_CORE_HOME = home;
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
    ch.close();
    stopAll(real);
    if (saved === undefined) delete process.env.DIPTYCH_CORE_HOME;
    else process.env.DIPTYCH_CORE_HOME = saved;
  }
});

test('The real diptych-core carries many connections over one', { skip: real ? false : 'set DIPTYCH_CORE to run it' }, async () => {
  const home = tempDir('diptych-core-home-');
  const saved = process.env.DIPTYCH_CORE_HOME;
  process.env.DIPTYCH_CORE_HOME = home;
  const mux = new Mux(real);
  try {
    await assert.rejects(CoreChannel.open(mux, { start: false }), (err) => err.code === 'not-running');
    const ch = await CoreChannel.open(mux, { start: true });
    const events = [];
    const stream = await EventStream.open(mux, (e) => events.push(e));
    const echo = "process.stdin.on('data', (d) => process.stdout.write('got:' + d.toString().trim() + '\\n'))";
    const t = await ch.start({ argv: [process.execPath, '-e', echo], cols: 60, rows: 10, cwd: os.homedir() });
    await until(() => events.some((e) => e.event === 'terminal.started' && e.terminal.id === t.id), 'the started event', 20000);
    const screen = new TermScreen(60, 10);
    const att = await Attachment.open(mux, t.id, { cols: 60, rows: 10 }, { onData: (d) => screen.write(d), onExit() {} });
    await new Promise((r) => setTimeout(r, 500));
    att.write('ping\r');
    await until(() => screen.render(false).map(strip).join('\n').includes('got:ping'), 'the echo from the program', 20000);
    att.detach();
    screen.dispose();
    await ch.kill(t.id);
    await until(() => events.some((e) => e.event === 'terminal.removed' && e.id === t.id), 'the removed event', 20000);
    let ended = 0;
    ch.onClose(() => ended++);
    stream.onClose(() => ended++);
    mux.close();
    await until(() => ended === 2, 'every connection to end');
  } finally {
    mux.close();
    stopAll(real);
    if (saved === undefined) delete process.env.DIPTYCH_CORE_HOME;
    else process.env.DIPTYCH_CORE_HOME = saved;
  }
});

test('The real diptych-core brings terminals back after a restart', { skip: real ? false : 'set DIPTYCH_CORE to run it' }, async () => {
  const home = tempDir('diptych-core-home-');
  const work = tempDir('diptych-core-work-');
  const saved = { home: process.env.DIPTYCH_CORE_HOME, elevated: process.env.DIPTYCH_CORE_RESUME_ELEVATED };
  process.env.DIPTYCH_CORE_HOME = home;
  // Reports count even when the tests run with administrator rights.
  process.env.DIPTYCH_CORE_RESUME_ELEVATED = '1';
  const keepAlive = 'setTimeout(() => {}, 600000);';
  // A program that asks, with OSC 7577, to be started again as `again.mjs`.
  const again = path.join(work, 'again.mjs');
  fs.writeFileSync(again, `process.stdout.write('again ' + process.argv[2] + '\\n'); ${keepAlive}`);
  const asker = path.join(work, 'asker.mjs');
  fs.writeFileSync(
    asker,
    `import crypto from 'node:crypto';
const b64 = (s) => Buffer.from(s).toString('base64');
const argv = [process.execPath, ${JSON.stringify(again)}, 'asked'].map(b64).join(',');
const body = 'pid=' + process.pid + ':time=' + Math.floor(Date.now() / 1000) + ':argv=' + argv + ':cwd=' + b64(${JSON.stringify(work)});
const mac = crypto.createHash('sha256').update(body + ':' + process.env.OSC7577_TOKEN).digest('hex');
process.stdout.write('\\x1b]7577;' + body + ':mac=' + mac + '\\x1b\\\\');
${keepAlive}`,
  );
  let ch = await CoreChannel.open(real, { start: true });
  try {
    const events = [];
    const stream = await EventStream.open(real, (e) => events.push(e));
    const asking = await ch.start({ argv: [process.execPath, asker], cols: 60, rows: 10, cwd: work, name: 'asking' });
    const plain = await ch.start({ argv: [process.execPath, again, 'plain'], cols: 60, rows: 10, cwd: work });
    await until(() => events.some((e) => e.terminal?.id === asking.id && e.terminal.resume?.reported), 'the request to run again', 20000);
    stream.close();
    // As if the computer restarted: every program ends, the terminals are kept.
    // The command waits until the server and every program are gone.
    ch.close();
    execFileSync(real.file, ['server', 'stop', '--all', '--keep'], { stdio: 'ignore' });

    // Saved terminals start the server even when the app only looks.
    ch = await CoreChannel.open(real, { start: false });
    const list = await ch.list();
    const back = list.find((t) => t.id === asking.id);
    const backPlain = list.find((t) => t.id === plain.id);
    assert.equal(back.waiting, true);
    assert.equal(back.name, 'asking');
    assert.deepEqual(back.resume, { argv: [process.execPath, again, 'asked'], cwd: work, reported: true });
    assert.equal(backPlain.waiting, true);
    assert.equal(backPlain.resume.reported, false);

    const ran = await ch.resume(asking.id, false);
    assert.equal(ran.status, 'running');
    assert.ok(!ran.waiting);
    await assert.rejects(ch.resume(asking.id, false), (err) => err.code === -32004);
    const screen = new TermScreen(60, 10);
    const att = await Attachment.open(real, asking.id, { cols: 60, rows: 10 }, { onData: (d) => screen.write(d), onExit() {} });
    await until(() => screen.render(false).map(strip).join('\n').includes('again asked'), 'the program running again', 20000);
    att.detach();
    screen.dispose();

    const shell = await ch.resume(plain.id, true);
    assert.equal(shell.status, 'running');
    assert.equal(shell.resume, undefined);
  } finally {
    ch.close();
    stopAll(real);
    for (const [key, value] of [['DIPTYCH_CORE_HOME', saved.home], ['DIPTYCH_CORE_RESUME_ELEVATED', saved.elevated]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
