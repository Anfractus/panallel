// The file view: paths, safe text, and browsing folders through diptych-core
// (the stand-in in mock-core.mjs, and the real one when DIPTYCH_CORE is set).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import stringWidth from 'string-width';
import { CoreChannel, findCore } from '../packages/client/dist/terminal/core.js';
import { buildRows, joinPath, parentPath, relativePath, sepOf, sortEntries } from '../packages/client/dist/files/tree.js';
import { cut, cutStart, formatSize, numberedLines, safeLine } from '../packages/tui/dist/files/text.js';
import { safeText, splitLines } from '../packages/client/dist/files/text.js';
import { FileBrowser, describeError } from '../packages/client/dist/files/browser.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MOCK = { file: process.execPath, args: [path.join(here, 'mock-core.mjs')] };
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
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

async function until(check, what, ms = 10000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A link to one diptych-core, as the app's are: one channel, opened when needed. */
function linkTo(target, machine) {
  let ch = null;
  return {
    machine,
    async connect(start) {
      if (!ch?.open) ch = await CoreChannel.open(target, { start });
      return ch;
    },
    target: () => target,
    close: () => ch?.close(),
  };
}

/** A small project: a folder, a hidden file, text, and bytes that are not text. */
function project() {
  const dir = tempDir('diptych-files-');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'main.rs'), 'fn main() {\n\tprintln!("hi");\n}\n');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Project\n');
  fs.writeFileSync(path.join(dir, '.hidden'), 'secret\n');
  fs.writeFileSync(path.join(dir, 'image.bin'), Buffer.from([0, 159, 146, 150, 255]));
  return dir;
}

test('Paths of any machine are joined, split and sorted', () => {
  assert.equal(sepOf('/home/me'), '/');
  assert.equal(sepOf('C:\\Users\\me'), '\\');
  assert.equal(joinPath('/home/me', 'a', '/'), '/home/me/a');
  assert.equal(joinPath('/', 'etc', '/'), '/etc');
  assert.equal(joinPath('C:\\', 'Users', '\\'), 'C:\\Users');
  assert.equal(parentPath('/home/me', '/'), '/home');
  assert.equal(parentPath('/home', '/'), '/');
  assert.equal(parentPath('/', '/'), undefined);
  assert.equal(parentPath('C:\\Users\\me', '\\'), 'C:\\Users');
  assert.equal(parentPath('C:\\Users', '\\'), 'C:\\');
  assert.equal(parentPath('C:\\', '\\'), undefined);
  assert.equal(parentPath('\\\\server\\share', '\\'), undefined);
  assert.equal(relativePath('/w', '/w/src/a.rs', '/'), 'src/a.rs');
  assert.equal(relativePath('/w', '/w', '/'), '');

  const entries = [
    { name: 'b10.txt', kind: 'file', size: 1 },
    { name: 'B2.txt', kind: 'file', size: 1 },
    { name: 'src', kind: 'folder', size: 0 },
    { name: 'a.txt', kind: 'file', size: 1 },
  ];
  assert.deepEqual(sortEntries(entries).map((e) => e.name), ['src', 'a.txt', 'B2.txt', 'b10.txt']);

  const folders = new Map([
    ['/w', { entries: sortEntries(entries) }],
    ['/w/src', { entries: [] }],
  ]);
  const rows = buildRows('/w', '/', folders, new Set(['/w', '/w/src']));
  assert.deepEqual(
    rows.map((r) => (r.kind === 'entry' ? `${r.depth}:${r.name}${r.expanded ? '/' : ''}` : `${r.depth}:(${r.text})`)),
    ['0:src/', '1:(Empty folder)', '0:a.txt', '0:B2.txt', '0:b10.txt'],
  );
});

test('File names and contents are shown, never obeyed', () => {
  // Escape sequences and other control characters become symbols.
  assert.equal(safeText('a\x1b[31mb\x07'), 'a␛[31mb␇');
  assert.equal(safeText('tab\tnew\nline'), 'tab␉new␊line');
  // Characters that turn text around are shown as such.
  assert.equal(safeText('abc\u202edef'), 'abc\ufffddef');
  // Tabs line up; the rest of a line is cut, and says so.
  assert.equal(safeLine('\tx'), '    x');
  assert.equal(safeLine('ab\tc'), 'ab  c');
  assert.deepEqual(splitLines('\ufeffone\r\ntwo\n'), ['one', 'two']);
  assert.deepEqual(splitLines(''), ['']);
  const lines = numberedLines(['short', 'a much longer line than fits'], 0, 2, 12).map(strip);
  assert.deepEqual(lines, ['1  short', '2  a much l›']);
  for (const l of lines) assert.ok(stringWidth(l) <= 12);
  assert.equal(cut('日本語テキスト', 7), '日本語…');
  assert.equal(cutStart('/home/me/projects/web', 12), '…rojects/web');
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(1536), '1.5 KB');
  assert.equal(formatSize(5 * 1024 * 1024), '5.0 MB');
});

test('Folders are browsed, previewed and kept up to date', async () => {
  process.env.MOCK_CORE_STATE = tempDir('diptych-mock-core-');
  const dir = project();
  const link = linkTo(MOCK);
  let changes = 0;
  const b = await FileBrowser.open(link, dir, () => changes++);
  try {
    const names = () => b.rows().map((r) => (r.kind === 'entry' ? '  '.repeat(r.depth) + r.name : `(${r.text})`));
    assert.equal(b.root, dir);
    assert.deepEqual(names(), ['src', '.hidden', 'image.bin', 'README.md']);
    assert.equal(b.selected, path.join(dir, 'src'));
    assert.equal(b.preview, undefined);
    // Changes open in the selected folder, or in the folder of the selected file.
    assert.equal(b.selectedFolder(), path.join(dir, 'src'));

    // Folders open in place.
    await b.right();
    assert.deepEqual(names(), ['src', '  main.rs', '.hidden', 'image.bin', 'README.md']);
    await b.right();
    assert.equal(b.selected, path.join(dir, 'src', 'main.rs'));
    await until(() => b.preview?.lines, 'the preview');
    assert.deepEqual(b.preview.lines, ['fn main() {', '\tprintln!("hi");', '}']);
    assert.equal(b.selectedFolder(), path.join(dir, 'src'));

    // ← goes back to the folder, and closes it.
    b.left();
    assert.equal(b.selected, path.join(dir, 'src'));
    b.left();
    assert.deepEqual(names(), ['src', '.hidden', 'image.bin', 'README.md']);

    // Bytes that are not text are not shown as text.
    b.move(2);
    await until(() => b.preview?.path === path.join(dir, 'image.bin') && !b.preview.loading, 'the binary preview');
    assert.equal(b.preview.binary, true);
    assert.equal(b.selectedFolder(), dir);

    // Changes show up by themselves: a new file, then a change to the one shown.
    b.move(1);
    await until(() => b.preview?.path === path.join(dir, 'README.md') && b.preview.lines, 'the readme');
    await until(() => b.watching, 'watching');
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n');
    await until(() => names().includes('new.txt'), 'the new file in the tree');
    fs.writeFileSync(path.join(dir, 'README.md'), '# Project\n\nMore.\n');
    await until(() => b.preview?.lines?.length === 3, 'the changed preview');

    // When the file shown goes away, the selection stays in its place.
    fs.rmSync(path.join(dir, 'README.md'));
    await until(() => !names().includes('README.md'), 'the removed file to leave the tree');
    assert.equal(b.selected, path.join(dir, 'new.txt'));
    assert.ok(changes > 0);
  } finally {
    b.close();
    link.close();
  }
});

test('Missing folders and an older diptych-core are explained', async () => {
  const state = tempDir('diptych-mock-core-');
  process.env.MOCK_CORE_STATE = state;
  fs.writeFileSync(path.join(state, 'machines.json'), JSON.stringify([{ name: 'old', destination: 'old.example', noFiles: true }]));
  const link = linkTo(MOCK);
  await assert.rejects(FileBrowser.open(link, path.join(state, 'missing'), () => undefined), (err) =>
    describeError(err, undefined).startsWith('Nothing is at'),
  );
  link.close();
  const old = linkTo({ ...MOCK, args: [...MOCK.args, '--on', 'old'] }, 'old');
  await assert.rejects(FileBrowser.open(old, '.', () => undefined), (err) =>
    describeError(err, 'old').includes('diptych-core machine update old'),
  );
  old.close();
  // Control characters in what diptych-core says are never obeyed either.
  assert.equal(describeError(new Error('nothing is at /tmp/\x1b[2Jx'), undefined), 'Nothing is at /tmp/␛[2Jx');
});

const real = process.env.DIPTYCH_CORE ? findCore() : undefined;

test('The real diptych-core shows a folder and its changes', { skip: real ? false : 'set DIPTYCH_CORE to run it' }, async () => {
  const home = tempDir('diptych-core-home-');
  const saved = process.env.DIPTYCH_CORE_HOME;
  process.env.DIPTYCH_CORE_HOME = home;
  const dir = project();
  const link = linkTo(real);
  let b;
  try {
    b = await FileBrowser.open(link, dir, () => undefined);
    const names = () => b.rows().filter((r) => r.kind === 'entry').map((r) => r.name);
    assert.deepEqual(names(), ['src', '.hidden', 'image.bin', 'README.md']);
    b.move(3);
    await until(() => b.preview?.lines, 'the preview');
    assert.deepEqual(b.preview.lines, ['# Project']);
    await until(() => b.watching, 'watching', 20000);
    fs.writeFileSync(path.join(dir, 'later.txt'), 'later\n');
    await until(() => names().includes('later.txt'), 'the new file in the tree', 20000);
    // A file replaced as editors do is shown again.
    fs.writeFileSync(path.join(dir, '.README.md.tmp'), '# Project\n\nSaved.\n');
    fs.renameSync(path.join(dir, '.README.md.tmp'), path.join(dir, 'README.md'));
    await until(() => b.preview?.lines?.length === 3, 'the replaced file', 20000);
  } finally {
    b?.close();
    link.close();
    try {
      execFileSync(real.file, ['server', 'stop', '--all'], { stdio: 'ignore', timeout: 30000 });
    } catch {
      // not running
    }
    if (saved === undefined) delete process.env.DIPTYCH_CORE_HOME;
    else process.env.DIPTYCH_CORE_HOME = saved;
  }
});
