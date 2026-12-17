// The changes view: what git says, parsed and drawn, and a repository's
// changes read through diptych-core (the stand-in in mock-core.mjs, and the
// real one when DIPTYCH_CORE is set). Git itself runs; nothing is mocked there.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import stringWidth from 'string-width';
import { CoreChannel, findCore } from '../packages/client/dist/terminal/core.js';
import { addedFile, lineDigits, parseDiff, parseNumstat, parseStatus, splitRows, unifiedRows, withCounts } from '../packages/client/dist/files/git.js';
import { sideBySideLines, unifiedLines } from '../packages/tui/dist/files/diff.js';
import { ChangesView } from '../packages/client/dist/files/changes.js';
import { describeError } from '../packages/client/dist/files/browser.js';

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

// Git here reads none of this computer's settings, so the tests see the same git everywhere.
const gitHome = tempDir('diptych-git-home-');
fs.writeFileSync(path.join(gitHome, 'config'), '[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tautocrlf = false\n');
process.env.GIT_CONFIG_GLOBAL = path.join(gitHome, 'config');
process.env.GIT_CONFIG_NOSYSTEM = '1';
// Folders made for the tests are never taken for part of a repository above them.
process.env.GIT_CEILING_DIRECTORIES = fs.realpathSync(os.tmpdir());

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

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

/**
 * A repository with one commit, then one of each change: a file changed, one
 * added, one deleted, one renamed, one not known to git, and one of bytes.
 */
function repository() {
  const dir = tempDir('diptych-repo-');
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'main.rs'), 'fn main() {\n    println!("one");\n}\n');
  fs.writeFileSync(path.join(dir, 'old-name.txt'), 'a\nb\nc\nd\ne\n');
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'bye\n');
  fs.writeFileSync(path.join(dir, 'logo.bin'), Buffer.from([0, 1, 2, 3]));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'First');
  fs.writeFileSync(path.join(dir, 'src', 'main.rs'), 'fn main() {\n    println!("two");\n    println!("\x1b[2J");\n}\n');
  fs.writeFileSync(path.join(dir, 'src', 'lib.rs'), 'pub fn lib() {}\n');
  git(dir, 'add', 'src/lib.rs');
  fs.rmSync(path.join(dir, 'gone.txt'));
  git(dir, 'mv', 'old-name.txt', 'new-name.txt');
  fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\n\nNot added yet.\n');
  fs.writeFileSync(path.join(dir, 'logo.bin'), Buffer.from([0, 9, 9, 3]));
  return dir;
}

test('What git says is read as plain data', () => {
  const status = parseStatus(
    [
      '# branch.oid 0123456789abcdef0123456789abcdef01234567',
      '# branch.head main',
      '1 .M N... 100644 100644 100644 aaa bbb src/main file.rs',
      '1 A. N... 000000 100644 100644 000 ccc src/new.rs',
      '1 .D N... 100644 100644 000000 ddd ddd gone.txt',
      '1 AD N... 000000 100644 000000 000 eee added then deleted.txt',
      '2 R. N... 100644 100644 100644 fff fff R100 new name.txt',
      'old name.txt',
      'u UU N... 100644 100644 100644 100644 a b c fight.txt',
      '? notes.md',
      '',
    ].join('\0'),
  );
  assert.equal(status.branch, 'main');
  assert.equal(status.head, '0123456789abcdef0123456789abcdef01234567');
  assert.deepEqual(status.changes, [
    { path: 'src/main file.rs', kind: 'modified' },
    { path: 'src/new.rs', kind: 'added' },
    { path: 'gone.txt', kind: 'deleted' },
    { path: 'new name.txt', from: 'old name.txt', kind: 'renamed' },
    { path: 'fight.txt', kind: 'conflict' },
    { path: 'notes.md', kind: 'untracked' },
  ]);
  // Before the first commit, and on no branch.
  const fresh = parseStatus('# branch.oid (initial)\0# branch.head (detached)\0? a.txt\0');
  assert.equal(fresh.head, undefined);
  assert.equal(fresh.branch, undefined);
  // An answer cut off loses its unfinished last record, never misreads it.
  assert.deepEqual(parseStatus('? a.txt\0? b.t').changes, [{ path: 'a.txt', kind: 'untracked' }]);

  const counts = parseNumstat('3\t1\tsrc/main file.rs\0-\t-\tlogo.bin\x000\t0\t\0old name.txt\0new name.txt\0');
  assert.deepEqual(counts.get('src/main file.rs'), { added: 3, removed: 1 });
  assert.deepEqual(counts.get('logo.bin'), { binary: true });
  assert.deepEqual(counts.get('new name.txt'), { added: 0, removed: 0 });
  assert.deepEqual(
    withCounts([{ path: 'b', kind: 'modified' }, { path: 'a', kind: 'untracked' }], new Map([['b', { added: 1, removed: 2 }]])).map((c) => c.path),
    ['a', 'b'],
  );

  const diff = parseDiff(
    [
      'diff --git a/x b/x',
      '--- a/x',
      '+++ b/x',
      '@@ -1,3 +1,3 @@ fn main() {',
      ' one',
      '-two',
      '+TWO',
      ' three\r',
      '@@ -10 +10,2 @@',
      '-ten',
      '+@@ -1 +1 @@ not a header',
      '+eleven',
      '\\ No newline at end of file',
      '',
    ].join('\n'),
  );
  assert.equal(diff.binary, false);
  assert.equal(diff.hunks.length, 2);
  assert.equal(diff.hunks[0].header, 'fn main() {');
  assert.deepEqual(diff.hunks[0].lines, [
    { kind: 'context', text: 'one', old: 1, new: 1 },
    { kind: 'del', text: 'two', old: 2 },
    { kind: 'add', text: 'TWO', new: 2 },
    { kind: 'context', text: 'three', old: 3, new: 3 },
  ]);
  // A line that looks like a header is still a line: the counts say so.
  assert.deepEqual(diff.hunks[1].lines.map((l) => l.text), ['ten', '@@ -1 +1 @@ not a header', 'eleven']);
  assert.equal(lineDigits(diff), 2);
  assert.equal(parseDiff('diff --git a/x b/x\nBinary files a/x and b/x differ\n').binary, true);
  assert.deepEqual(addedFile([]).hunks, []);
});

test('Changes are drawn in one column or side by side, never wider than asked', () => {
  const diff = parseDiff(
    ['@@ -4,4 +4,4 @@ fn main() {', ' keep', '-old line', '-also old', '+new line \x1b[31mred\x1b[0m', ' keep too', '-' + 'x'.repeat(200), ''].join('\n').replace(/@@ -4,4 \+4,4 @@/, '@@ -4,5 +4,3 @@'),
  );
  const one = unifiedRows(diff);
  // A gap first: lines above were left out.
  assert.equal(one[0].kind, 'gap');
  assert.equal(one.length, 7);
  const side = splitRows(diff);
  // Removed lines face the line that replaced them.
  assert.deepEqual(
    side.filter((r) => r.kind === 'pair').map((r) => [r.left?.text ?? null, r.right?.text ?? null]),
    [
      ['keep', 'keep'],
      ['old line', 'new line \x1b[31mred\x1b[0m'],
      ['also old', null],
      ['keep too', 'keep too'],
      ['x'.repeat(200), null],
    ],
  );
  for (const width of [30, 61, 120]) {
    const a = unifiedLines(one, 0, 20, width, lineDigits(diff));
    const b = sideBySideLines(side, 0, 20, width, lineDigits(diff));
    for (const line of [...a, ...b]) assert.ok(stringWidth(line) <= width, `${stringWidth(line)} > ${width}: ${strip(line)}`);
    // What the file holds is shown, never sent to the terminal as a command.
    assert.ok(a.some((l) => strip(l).includes('␛[31mred')));
    assert.ok(!a.some((l) => l.includes('\x1b[31mred')));
  }
  const shown = unifiedLines(one, 0, 20, 80, 1).map(strip);
  assert.equal(shown[0], '⋯ line 4  fn main() {');
  assert.equal(shown[1], '4 4  keep');
  assert.equal(shown[2], '5   -old line');
  assert.equal(shown[4], '  5 +new line ␛[31mred␛[0m');
  assert.ok(shown[6].endsWith('›'));
  const sides = sideBySideLines(side, 0, 20, 61, 1).map(strip);
  assert.equal(sides[2].trimEnd(), `5 -old line${' '.repeat(19)}│5 +new line ␛[31mred␛[0m`);
});

test('A repository\'s changes are listed, shown and kept up to date', async () => {
  process.env.MOCK_CORE_STATE = tempDir('diptych-mock-core-');
  const dir = repository();
  const link = linkTo(MOCK);
  const v = await ChangesView.open(link, path.join(dir, 'src'), () => undefined, path.join(dir, 'notes.md'));
  try {
    assert.equal(v.root.toLowerCase(), dir.toLowerCase());
    assert.equal(v.branch, 'main');
    assert.ok(v.head);
    assert.deepEqual(
      v.changes.map((c) => [c.kind, c.path, c.from ?? null]),
      [
        ['deleted', 'gone.txt', null],
        ['modified', 'logo.bin', null],
        ['renamed', 'new-name.txt', 'old-name.txt'],
        ['untracked', 'notes.md', null],
        ['added', 'src/lib.rs', null],
        ['modified', 'src/main.rs', null],
      ],
    );
    const byPath = (p) => v.changes.find((c) => c.path === p);
    assert.deepEqual([byPath('src/main.rs').added, byPath('src/main.rs').removed], [2, 1]);
    assert.equal(byPath('logo.bin').binary, true);
    // It starts on the file asked for.
    assert.equal(v.selected, 'notes.md');
    await until(() => v.diff?.path === 'notes.md' && !v.diff.loading, 'the new file');
    assert.deepEqual(v.diff.diff.hunks[0].lines.map((l) => [l.kind, l.text]), [['add', '# Notes'], ['add', ''], ['add', 'Not added yet.']]);

    v.select('src/main.rs');
    await until(() => v.diff?.path === 'src/main.rs' && !v.diff.loading, 'the changed file');
    const lines = v.diff.diff.hunks.flatMap((h) => h.lines.filter((l) => l.kind !== 'context').map((l) => `${l.kind} ${l.text}`));
    assert.deepEqual(lines, ['del     println!("one");', 'add     println!("two");', 'add     println!("\x1b[2J");']);
    v.select('logo.bin');
    await until(() => v.diff?.path === 'logo.bin' && !v.diff.loading, 'the binary file');
    assert.equal(v.diff.binary, true);
    v.select('new-name.txt');
    await until(() => v.diff?.path === 'new-name.txt' && !v.diff.loading, 'the renamed file');
    assert.deepEqual(v.diff.diff.hunks, []);
    v.select('gone.txt');
    await until(() => v.diff?.path === 'gone.txt' && !v.diff.loading, 'the deleted file');
    assert.deepEqual(v.diff.diff.hunks[0].lines.map((l) => [l.kind, l.text]), [['del', 'bye']]);

    // Changes show up by themselves: the file shown changes, a new file appears.
    v.select('src/main.rs');
    await until(() => v.diff?.path === 'src/main.rs' && !v.diff.loading, 'the changed file again');
    await until(() => v.watching, 'watching');
    fs.writeFileSync(path.join(dir, 'src', 'main.rs'), 'fn main() {\n    println!("three");\n}\n');
    await until(() => v.diff?.diff?.hunks.some((h) => h.lines.some((l) => l.text.includes('three'))), 'the new change');
    fs.mkdirSync(path.join(dir, 'docs', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs', 'deep', 'guide.md'), 'Guide\n');
    await until(() => byPath('docs/deep/guide.md'), 'the file in a new folder', 15000);

    // After a commit, nothing differs.
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'Second');
    await until(() => v.changes.length === 0, 'the commit');
    assert.equal(v.selected, undefined);
    await until(() => v.diff === undefined, 'no diff');
  } finally {
    v.close();
    link.close();
  }
});

test('Folders outside git, no commits yet and an older diptych-core are explained', async () => {
  const state = tempDir('diptych-mock-core-');
  process.env.MOCK_CORE_STATE = state;
  fs.writeFileSync(path.join(state, 'machines.json'), JSON.stringify([{ name: 'old', destination: 'old.example', noFiles: true }]));
  const link = linkTo(MOCK);
  const plain = tempDir('diptych-plain-');
  await assert.rejects(ChangesView.open(link, plain, () => undefined), (err) => describeError(err, undefined).endsWith('is not in a git repository.'));
  await assert.rejects(ChangesView.open(link, path.join(plain, 'missing'), () => undefined), (err) => describeError(err, undefined).endsWith('is not a folder'));

  // Before the first commit, every file is new.
  const fresh = tempDir('diptych-fresh-');
  git(fresh, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(fresh, 'staged.txt'), 'one\ntwo\n');
  git(fresh, 'add', 'staged.txt');
  fs.writeFileSync(path.join(fresh, 'staged.txt'), 'one\ntwo\nthree\n');
  const v = await ChangesView.open(link, fresh, () => undefined);
  try {
    assert.equal(v.head, undefined);
    assert.deepEqual(v.changes.map((c) => [c.kind, c.path, c.added]), [['added', 'staged.txt', 3]]);
    await until(() => v.diff && !v.diff.loading, 'the diff');
    assert.deepEqual(v.diff.diff.hunks[0].lines.map((l) => l.kind), ['add', 'add', 'add']);
    // A folder holding a repository of its own is listed as one, and said to be one.
    fs.mkdirSync(path.join(fresh, 'inner'));
    git(path.join(fresh, 'inner'), 'init', '-q');
    await until(() => v.changes.some((c) => c.path === 'inner/'), 'the folder with its own repository', 15000);
    v.select('inner/');
    await until(() => v.diff?.path === 'inner/' && !v.diff.loading, 'its note');
    assert.equal(v.diff.note, 'A folder with a git repository of its own.');
  } finally {
    v.close();
    link.close();
  }

  const old = linkTo({ ...MOCK, args: [...MOCK.args, '--on', 'old'] }, 'old');
  await assert.rejects(ChangesView.open(old, '.', () => undefined), (err) =>
    describeError(err, 'old') === 'The diptych-core on old is too old to show changes. Update it with: diptych-core machine update old',
  );
  old.close();
});

const real = process.env.DIPTYCH_CORE ? findCore() : undefined;

test('The real diptych-core shows a repository\'s changes', { skip: real ? false : 'set DIPTYCH_CORE to run it' }, async () => {
  const home = tempDir('diptych-core-home-');
  const saved = process.env.DIPTYCH_CORE_HOME;
  process.env.DIPTYCH_CORE_HOME = home;
  const dir = repository();
  const link = linkTo(real);
  let v;
  try {
    v = await ChangesView.open(link, dir, () => undefined);
    assert.deepEqual(v.changes.map((c) => c.path), ['gone.txt', 'logo.bin', 'new-name.txt', 'notes.md', 'src/lib.rs', 'src/main.rs']);
    v.select('src/main.rs');
    await until(() => v.diff?.path === 'src/main.rs' && v.diff.diff, 'the diff', 20000);
    await until(() => v.watching, 'watching', 20000);
    // A file replaced as editors do is shown again.
    fs.writeFileSync(path.join(dir, 'src', '.main.rs.tmp'), 'fn main() {}\n');
    fs.renameSync(path.join(dir, 'src', '.main.rs.tmp'), path.join(dir, 'src', 'main.rs'));
    await until(() => v.diff?.diff?.hunks.some((h) => h.lines.some((l) => l.text === 'fn main() {}')), 'the replaced file', 20000);
  } finally {
    v?.close();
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
