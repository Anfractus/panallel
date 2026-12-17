// Tests for installing diptych-core from a release: where it goes, the checks
// on what is downloaded, and replacing a copy that is running. Releases come
// from a stand-in server on this computer.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  addToUserPath,
  checksumOf,
  coreAsset,
  coreInstallDir,
  coreVersion,
  installCommand,
  installCore,
  installedCore,
  putCoreOnPath,
} from '../packages/client/dist/terminal/install.js';
import { coreMissingMessage } from '../packages/client/dist/terminal/core.js';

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

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const ASSET = coreAsset();

// Release folders by name: each is a map of file name to contents.
const releases = new Map();
const requests = [];
let server;
let base;
before(async () => {
  server = http.createServer((req, res) => {
    requests.push(req.url);
    const [, release, name] = req.url.split('/');
    const body = releases.get(release)?.[name];
    if (body === undefined) {
      res.writeHead(404).end('Not Found');
      return;
    }
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

function release(name, program, sums) {
  releases.set(name, {
    [ASSET]: program,
    SHA256SUMS: Buffer.from(sums ?? `${sha(program)}  ${ASSET}\n0000000000000000000000000000000000000000000000000000000000000000  diptych-core-other\n`),
  });
  return `${base}/${name}`;
}

test('Each system gets its own release file', () => {
  assert.equal(coreAsset('win32', 'x64'), 'diptych-core-x86_64-pc-windows-msvc.exe');
  assert.equal(coreAsset('win32', 'arm64'), 'diptych-core-x86_64-pc-windows-msvc.exe', 'Windows on Arm runs the x86_64 program');
  assert.equal(coreAsset('darwin', 'arm64'), 'diptych-core-aarch64-apple-darwin');
  assert.equal(coreAsset('darwin', 'x64'), 'diptych-core-x86_64-apple-darwin');
  assert.equal(coreAsset('linux', 'x64'), 'diptych-core-x86_64-unknown-linux-musl');
  assert.equal(coreAsset('linux', 'arm64'), 'diptych-core-aarch64-unknown-linux-musl');
  assert.equal(coreAsset('win32', 'ia32'), undefined);
  assert.equal(coreAsset('freebsd', 'x64'), undefined);
});

test('It goes where the install scripts put it', () => {
  assert.equal(coreInstallDir({ LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'win32'), path.join('C:\\Users\\me\\AppData\\Local', 'Programs', 'diptych-core'));
  assert.equal(coreInstallDir({ HOME: '/home/me' }, 'linux'), path.join('/home/me', '.local', 'bin'));
  const chosen = tempDir('diptych-core-chosen-');
  assert.equal(coreInstallDir({ DIPTYCH_CORE_INSTALL_DIR: chosen, HOME: '/home/me' }, 'linux'), chosen);
  assert.equal(coreInstallDir({ DIPTYCH_CORE_INSTALL_DIR: 'relative', HOME: '/home/me' }, 'linux'), path.join('/home/me', '.local', 'bin'), 'a relative folder is not used');
  assert.equal(path.basename(installedCore({ HOME: '/home/me' }, 'linux')), 'diptych-core');
  assert.match(installCommand('win32'), /^irm https:\/\/raw\.githubusercontent\.com\/Anfractus\/diptych-core\/main\/install\.ps1 \| iex$/);
  assert.match(installCommand('linux'), /^curl -fsSL https:\/\/.+\/install\.sh \| sh$/);
  assert.ok(coreMissingMessage({}).includes(installCommand()), 'the terminal app says how to install it');
  assert.match(coreMissingMessage({ DIPTYCH_CORE: '/nowhere/diptych-core' }), /not found at \/nowhere\/diptych-core/);
});

test('SHA256SUMS is read as sha256sum writes it, in text or binary mode', () => {
  const sums = `${'a'.repeat(64)}  one\n${'B'.repeat(64)} *two\r\nnot a line\n`;
  assert.equal(checksumOf(sums, 'one'), 'a'.repeat(64));
  assert.equal(checksumOf(sums, 'two'), 'b'.repeat(64));
  assert.equal(checksumOf(sums, 'three'), undefined);
  assert.equal(checksumOf(sums, 'on'), undefined);
});

test('The core in use comes first on PATH, once', () => {
  const dir = tempDir('diptych-core-path-');
  const file = path.join(dir, 'diptych-core');
  const key = process.platform === 'win32' ? 'Path' : 'PATH';
  const env = { [key]: ['/usr/bin', '/bin'].join(path.delimiter) };
  assert.equal(putCoreOnPath(file, env), true);
  assert.deepEqual(Object.keys(env), [key], 'the variable keeps its name');
  assert.equal(env[key].split(path.delimiter)[0], dir);
  assert.equal(putCoreOnPath(file, env), false);
  assert.equal(env[key].split(path.delimiter).filter((d) => d === dir).length, 1);
});

test('diptych-core is downloaded, checked and installed', async () => {
  const dir = tempDir('diptych-core-install-');
  const env = { DIPTYCH_CORE_INSTALL_DIR: dir };
  const program = crypto.randomBytes(300_000);
  const from = release('good', program);
  const progress = [];
  const result = await installCore({ from, env, onProgress: (p) => progress.push(p) });
  assert.deepEqual(result, { file: installedCore(env), updated: false });
  assert.ok(fs.readFileSync(result.file).equals(program));
  if (process.platform !== 'win32') assert.equal(fs.statSync(result.file).mode & 0o777, 0o755);
  assert.ok(progress.length >= 1);
  assert.deepEqual(progress.at(-1), { received: program.length, total: program.length });
  assert.deepEqual(fs.readdirSync(dir), [path.basename(result.file)], 'nothing else is left behind');

  // Again: an update.
  const newer = crypto.randomBytes(1000);
  const again = await installCore({ from: release('newer', newer), env });
  assert.equal(again.updated, true);
  assert.ok(fs.readFileSync(result.file).equals(newer));
  assert.deepEqual(fs.readdirSync(dir), [path.basename(result.file)]);
});

test('A download that does not match its checksum installs nothing', async () => {
  const dir = tempDir('diptych-core-tampered-');
  const env = { DIPTYCH_CORE_INSTALL_DIR: dir };
  const program = Buffer.from('the real one');
  await installCore({ from: release('real', program), env });
  const from = release('tampered', Buffer.from('something else'), `${sha(program)}  ${ASSET}\n`);
  await assert.rejects(installCore({ from, env }), /did not match its checksum\. Nothing was installed\./);
  assert.ok(fs.readFileSync(installedCore(env)).equals(program), 'the installed one is untouched');
  assert.deepEqual(fs.readdirSync(dir), [path.basename(installedCore(env))]);
});

test('What can go wrong is said plainly', async () => {
  const env = { DIPTYCH_CORE_INSTALL_DIR: tempDir('diptych-core-wrong-') };
  const nothingForUs = release('other-systems', Buffer.from('x'), `${'c'.repeat(64)}  diptych-core-other\n`);
  await assert.rejects(installCore({ from: nothingForUs, env }), /has nothing for this system \(diptych-core-/);
  releases.set('sums-only', { SHA256SUMS: Buffer.from(`${'d'.repeat(64)}  ${ASSET}\n`) });
  await assert.rejects(installCore({ from: `${base}/sums-only`, env }), /has nothing for this system/);
  await assert.rejects(installCore({ from: `${base}/no-such-release`, env }), /has no release to download yet/);
  await assert.rejects(installCore({ from: 'http://127.0.0.1:9/release', env }), /Could not reach the download server/);
  await assert.rejects(installCore({ from: 'http://example.com/release', env }), /over HTTPS only/);
  await assert.rejects(installCore({ from: 'file:///etc', env }), /over HTTPS only/);
  await assert.rejects(installCore({ from: base, env, platform: 'freebsd' }), /no ready-made diptych-core for this system/);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(installCore({ from: release('stop', Buffer.from('y')), env, signal: stopped.signal }), /stopped/);
  assert.deepEqual(fs.readdirSync(env.DIPTYCH_CORE_INSTALL_DIR), []);
});

test('A diptych-core that is running keeps running while a new one is installed', { skip: process.platform !== 'win32' && 'Windows only: elsewhere a running program is replaced in place' }, async () => {
  const dir = tempDir('diptych-core-running-');
  const env = { DIPTYCH_CORE_INSTALL_DIR: dir };
  // Any program will do: this one waits until it is ended.
  const file = installedCore(env);
  fs.copyFileSync(process.execPath, file);
  const running = spawn(file, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  await new Promise((r) => running.once('spawn', r));
  try {
    assert.throws(() => fs.writeFileSync(file, 'x'), 'a running program cannot be overwritten');
    const program = Buffer.from('new');
    const result = await installCore({ from: release('while-running', program), env });
    assert.equal(result.updated, true);
    assert.ok(fs.readFileSync(file).equals(program));
    const aside = fs.readdirSync(dir).filter((f) => f.startsWith('diptych-core.exe.old-'));
    assert.equal(aside.length, 1, 'the running copy was moved aside');
    assert.equal(running.exitCode, null);
  } finally {
    running.kill();
    await new Promise((r) => (running.exitCode !== null ? r() : running.once('exit', r)));
  }
  await installCore({ from: release('after', Buffer.from('later')), env });
  assert.deepEqual(fs.readdirSync(dir), ['diptych-core.exe'], 'the copy set aside goes once nothing runs it');
});

test('Its version is read from the program', async () => {
  await assert.rejects(coreVersion(path.join(tempDir('diptych-core-none-'), 'diptych-core')));
  if (!process.env.DIPTYCH_CORE) return;
  assert.match(await coreVersion(process.env.DIPTYCH_CORE), /^diptych-core \d+\.\d+\.\d+/);
});

test('On Windows, the folder joins the user PATH as written', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  // A registry key of the test's own, never the real Environment key.
  const name = `DiptychTest-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const key = `HKCU:\\Software\\${name}`;
  const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
  ps(`New-Item -Path '${key}' -Force | Out-Null; New-ItemProperty -Path '${key}' -Name Path -PropertyType ExpandString -Value '%USERPROFILE%\\bin;C:\\Tools' | Out-Null`);
  try {
    const dir = 'C:\\Users\\Someone\\AppData\\Local\\Programs\\diptych-core';
    assert.equal(await addToUserPath(dir, { key }), true);
    const read = `$k = Get-Item -LiteralPath '${key}'; $k.GetValueKind('Path').ToString() + '|' + $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')`;
    assert.equal(ps(read), `ExpandString|%USERPROFILE%\\bin;C:\\Tools;${dir}`);
    assert.equal(await addToUserPath(dir, { key }), true, 'already there');
    assert.equal(ps(read), `ExpandString|%USERPROFILE%\\bin;C:\\Tools;${dir}`, 'not twice');
  } finally {
    ps(`Remove-Item -LiteralPath '${key}' -Recurse -Force`);
  }
});
