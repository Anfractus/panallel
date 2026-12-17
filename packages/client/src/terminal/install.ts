// Installing diptych-core on this computer from its latest release. It goes
// where diptych-core's own install scripts put it, after the same checks:
// %LOCALAPPDATA%\Programs\diptych-core on Windows, ~/.local/bin elsewhere, or
// DIPTYCH_CORE_INSTALL_DIR; checked against the release's SHA256SUMS.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The folder with the latest release's files. */
export const LATEST_RELEASE = 'https://github.com/Anfractus/diptych-core/releases/latest/download';
/** How to install diptych-core by hand, explained. */
export const INSTALL_GUIDE = 'https://github.com/Anfractus/diptych-core#install';

const SCRIPTS = 'https://raw.githubusercontent.com/Anfractus/diptych-core/main';
const SUMS = 'SHA256SUMS';
const MAX_SUMS = 64 * 1024;
const MAX_PROGRAM = 256 * 1024 * 1024;
const SUMS_TIMEOUT_MS = 30_000;
const PROGRAM_TIMEOUT_MS = 10 * 60_000;
const VERSION_TIMEOUT_MS = 15_000;

/** The command that installs diptych-core from a terminal. */
export function installCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? `irm ${SCRIPTS}/install.ps1 | iex` : `curl -fsSL ${SCRIPTS}/install.sh | sh`;
}

/** The release file with diptych-core for a system, or undefined when there is none. */
export function coreAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | undefined {
  if (platform === 'win32') return arch === 'x64' || arch === 'arm64' ? 'diptych-core-x86_64-pc-windows-msvc.exe' : undefined;
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : undefined;
  if (!cpu) return undefined;
  if (platform === 'darwin') return `diptych-core-${cpu}-apple-darwin`;
  if (platform === 'linux') return `diptych-core-${cpu}-unknown-linux-musl`;
  return undefined;
}

/** The folder diptych-core is installed in. */
export function coreInstallDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const chosen = env.DIPTYCH_CORE_INSTALL_DIR;
  if (chosen && path.isAbsolute(chosen)) return path.resolve(chosen);
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA && path.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : path.join(env.USERPROFILE || os.homedir(), 'AppData', 'Local');
    return path.join(local, 'Programs', 'diptych-core');
  }
  return path.join(env.HOME || os.homedir(), '.local', 'bin');
}

/** Where an installed diptych-core is. */
export function installedCore(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return path.join(coreInstallDir(env, platform), platform === 'win32' ? 'diptych-core.exe' : 'diptych-core');
}

/**
 * Puts the folder of the diptych-core in use first on `env`'s PATH, so the
 * terminals it starts find the same one. Returns whether PATH changed.
 */
export function putCoreOnPath(file: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const dir = path.dirname(file);
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const entries = (env[key] ?? '').split(path.delimiter).filter(Boolean);
  const same = (a: string) => (process.platform === 'win32' ? a.toLowerCase() === dir.toLowerCase() : a === dir);
  if (entries.some(same)) return false;
  env[key] = [dir, ...entries].join(path.delimiter);
  return true;
}

export interface InstallProgress {
  received: number;
  /** Bytes in all, when the server says. */
  total?: number;
}

export interface InstallOptions {
  /** The folder with the release's files: the latest release when left out. */
  from?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  onProgress?: (p: InstallProgress) => void;
  signal?: AbortSignal;
}

export interface Installed {
  file: string;
  /** There was a diptych-core here before. */
  updated: boolean;
}

/** Releases come over HTTPS; plain HTTP only from this computer, for tests. */
function releaseFolder(from: string): string {
  let url: URL;
  try {
    url = new URL(from);
  } catch {
    throw new Error(`${from} is not an address.`);
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('diptych-core is downloaded over HTTPS only.');
  return url.href.replace(/\/+$/, '');
}

class Missing extends Error {}

async function download(url: string, max: number, timeoutMs: number, signal: AbortSignal | undefined, onProgress?: (p: InstallProgress) => void): Promise<Buffer> {
  const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
  let res: Response;
  try {
    res = await fetch(url, { redirect: 'follow', signal: AbortSignal.any(signals) });
  } catch (err) {
    if (signal?.aborted) throw new Error('The download was stopped.');
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    throw new Error(`Could not reach the download server${cause ? ` (${cause})` : ''}. Check your internet connection and try again.`);
  }
  if (res.status === 404) throw new Missing();
  if (!res.ok || !res.body) throw new Error(`The download server answered ${res.status}. Try again later.`);
  const said = Number(res.headers.get('content-length'));
  const total = Number.isFinite(said) && said > 0 ? said : undefined;
  if (total !== undefined && total > max) throw new Error('The download is larger than diptych-core can be.');
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      received += chunk.length;
      if (received > max) throw new Error('The download is larger than diptych-core can be.');
      chunks.push(Buffer.from(chunk));
      onProgress?.({ received, total });
    }
  } catch (err) {
    if (signal?.aborted) throw new Error('The download was stopped.');
    if ((err as Error).message.startsWith('The download')) throw err;
    throw new Error('The download broke off. Check your internet connection and try again.');
  }
  return Buffer.concat(chunks);
}

/** The checksum SHA256SUMS lists for `name`. */
export function checksumOf(sums: string, name: string): string | undefined {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$/.exec(line);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return undefined;
}

/**
 * Downloads diptych-core for this system from the latest release, checks it,
 * and installs it, replacing an older one. A diptych-core that is running
 * keeps running: on Windows it is moved aside, and removed by a later install.
 */
export async function installCore(opts: InstallOptions = {}): Promise<Installed> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const asset = coreAsset(platform, opts.arch ?? process.arch);
  if (!asset) throw new Error(`There is no ready-made diptych-core for this system. See ${INSTALL_GUIDE}`);
  const from = releaseFolder(opts.from ?? LATEST_RELEASE);

  let sums: string;
  try {
    sums = (await download(`${from}/${SUMS}`, MAX_SUMS, SUMS_TIMEOUT_MS, opts.signal)).toString('utf8');
  } catch (err) {
    if (err instanceof Missing) throw new Error('diptych-core has no release to download yet.');
    throw err;
  }
  const expected = checksumOf(sums, asset);
  if (!expected) throw new Error(`The latest release of diptych-core has nothing for this system (${asset}).`);
  let program: Buffer;
  try {
    program = await download(`${from}/${asset}`, MAX_PROGRAM, PROGRAM_TIMEOUT_MS, opts.signal, opts.onProgress);
  } catch (err) {
    if (err instanceof Missing) throw new Error(`The latest release of diptych-core has nothing for this system (${asset}).`);
    throw err;
  }
  const actual = crypto.createHash('sha256').update(program).digest('hex');
  if (actual !== expected) throw new Error('The download did not match its checksum. Nothing was installed.');

  const dir = coreInstallDir(env, platform);
  const file = installedCore(env, platform);
  const name = path.basename(file);
  await fs.promises.mkdir(dir, { recursive: true });
  // Written next to where it goes, so putting it there is one step.
  const tmp = path.join(dir, `.download-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  const removeSetAside = async () => {
    for (const entry of await fs.promises.readdir(dir).catch(() => [] as string[])) {
      if (entry.startsWith(`${name}.old`)) await fs.promises.rm(path.join(dir, entry), { force: true }).catch(() => undefined);
    }
  };
  let updated = false;
  try {
    await fs.promises.writeFile(tmp, program, { mode: 0o755 });
    updated = fs.existsSync(file);
    if (updated && platform === 'win32') {
      // A running program can be moved aside, not overwritten.
      await removeSetAside();
      await fs.promises.rename(file, path.join(dir, `${name}.old-${process.pid}-${crypto.randomBytes(4).toString('hex')}`));
    }
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
    throw new Error(`Could not put diptych-core in ${dir}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
  if (platform === 'win32') await removeSetAside();
  return { file, updated };
}

/** What `diptych-core --version` says, such as "diptych-core 0.2.0". Fails when it does not start. */
export function coreVersion(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, ['--version'], { timeout: VERSION_TIMEOUT_MS, windowsHide: true, cwd: os.homedir() }, (err, stdout) => {
      const line = stdout.split(/\r?\n/)[0]?.trim();
      if (err || !line) reject(err ?? new Error('diptych-core said nothing.'));
      else resolve(line);
    });
  });
}

// Adds a folder to the user's PATH, kept as written (entries such as
// %USERPROFILE%\bin stay as they are), then tells running programs.
const ADD_TO_PATH = `
$ErrorActionPreference = 'Stop'
$dir = $env:DIPTYCH_CORE_DIR
$key = Get-Item -LiteralPath $env:DIPTYCH_CORE_KEY
$saved = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$parts = @($saved -split ';' | Where-Object { $_ -ne '' })
if ($parts -contains $dir) { 'there'; return }
Set-ItemProperty -LiteralPath $env:DIPTYCH_CORE_KEY -Name Path -Value (($parts + $dir) -join ';') -Type ExpandString
if ($env:DIPTYCH_CORE_ANNOUNCE) {
  [Environment]::SetEnvironmentVariable('DIPTYCH_CORE_INSTALLING', '1', 'User')
  [Environment]::SetEnvironmentVariable('DIPTYCH_CORE_INSTALLING', $null, 'User')
}
'added'
`;

/**
 * Windows: puts `dir` on the user's PATH for programs started from now on.
 * `key` is the registry key to change, for tests. Resolves to whether it is there now.
 */
export function addToUserPath(dir: string, opts: { key?: string } = {}): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const key = opts.key ?? 'HKCU:\\Environment';
  return new Promise((resolve) => {
    const root = process.env.SystemRoot ?? 'C:\\Windows';
    const ps = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ADD_TO_PATH, 'utf16le').toString('base64')], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, DIPTYCH_CORE_DIR: dir, DIPTYCH_CORE_KEY: key, DIPTYCH_CORE_ANNOUNCE: opts.key ? '' : '1' },
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    const timer = setTimeout(() => child.kill(), 30_000);
    child.on('error', () => resolve(false));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 && /\b(added|there)\b/.test(out));
    });
  });
}
