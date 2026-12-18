// The extensions on this computer: each in `extensions/<id>/<version>/`, listed
// in `extensions/installed.json`.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { checkManifest, paths, type ExtensionManifest } from '@diptych/protocol';
import { writeAtomic } from '../core/store.js';
import { ProviderError } from '../core/types.js';

export interface Installed {
  id: string;
  version: string;
  /** From the catalog, or from a folder that nobody has reviewed. */
  source: 'catalog' | 'local';
  installedAt: string;
}

export interface Loaded extends Installed {
  manifest: ExtensionManifest;
  dir: string;
}

const MAX_MANIFEST = 64 * 1024;
const MAX_FILES = 1000;
const MAX_BYTES = 200 * 1024 * 1024;

const listFile = () => path.join(paths.extensions, 'installed.json');

export const folderOf = (id: string, version: string): string => path.join(paths.extensions, id, version);

/** Reads and checks the manifest in a folder; the message says what is wrong. */
export function readManifest(dir: string): ExtensionManifest {
  const file = path.join(dir, 'extension.json');
  let raw: string;
  try {
    if (fs.statSync(file).size > MAX_MANIFEST) throw new Error('too large');
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new ProviderError(`There is no extension.json in ${dir}.`, 'bad_extension');
  }
  let manifest: ExtensionManifest;
  try {
    manifest = checkManifest(JSON.parse(raw));
  } catch (err) {
    throw new ProviderError(`The extension in ${dir} cannot be used: ${(err as Error).message}`, 'bad_extension');
  }
  const main = path.join(dir, manifest.main);
  if (!fs.statSync(main, { throwIfNoEntry: false })?.isFile()) throw new ProviderError(`The extension in ${dir} has no ${manifest.main}.`, 'bad_extension');
  return manifest;
}

/** The installed extensions that can be used, and a message for each one that cannot. */
export function readInstalled(): { loaded: Loaded[]; problems: string[] } {
  let list: unknown;
  try {
    list = JSON.parse(fs.readFileSync(listFile(), 'utf8'));
  } catch {
    return { loaded: [], problems: [] };
  }
  const loaded: Loaded[] = [];
  const problems: string[] = [];
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e.id !== 'string' || typeof e.version !== 'string') continue;
    const dir = folderOf(e.id, e.version);
    try {
      const manifest = readManifest(dir);
      if (manifest.id !== e.id || manifest.version !== e.version) throw new ProviderError('its files do not match the list of extensions.');
      loaded.push({ id: e.id, version: e.version, source: e.source === 'catalog' ? 'catalog' : 'local', installedAt: String(e.installedAt ?? ''), manifest, dir });
    } catch (err) {
      problems.push(`The extension ${e.id} could not be loaded: ${(err as Error).message} Add it again in Extensions.`);
    }
  }
  return { loaded, problems };
}

export function writeInstalled(list: Installed[]): void {
  writeAtomic(listFile(), JSON.stringify(list.map(({ id, version, source, installedAt }) => ({ id, version, source, installedAt })), null, 2));
}

/** Every file under a folder, as paths relative to it; links are left out. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  let bytes = 0;
  const walk = (rel: string) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? path.join(rel, d.name) : d.name;
      if (d.isDirectory()) walk(child);
      else if (d.isFile()) {
        bytes += fs.statSync(path.join(dir, child)).size;
        out.push(child);
      }
      if (out.length > MAX_FILES || bytes > MAX_BYTES) throw new ProviderError('The extension is too large: up to 1000 files and 200 MB.', 'bad_extension');
    }
  };
  walk('');
  return out;
}

/** Copies an extension's folder in, as `<id>/<version>`, replacing that version if it is there. */
export function copyIn(from: string, manifest: ExtensionManifest): string {
  const files = filesUnder(from);
  fs.mkdirSync(paths.extensions, { recursive: true });
  const tmp = path.join(paths.extensions, `.new-${randomBytes(6).toString('hex')}`);
  try {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
      fs.copyFileSync(path.join(from, f), path.join(tmp, f));
    }
    return moveIn(tmp, manifest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Puts a prepared folder in place as `<id>/<version>`. */
export function moveIn(tmp: string, manifest: ExtensionManifest): string {
  const target = folderOf(manifest.id, manifest.version);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(tmp, target);
  return target;
}

/** Removes the versions of an extension other than `keep`, or all of them. */
export function removeFolders(id: string, keep?: string): void {
  const dir = path.join(paths.extensions, id);
  if (!keep) {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  }
  for (const v of fs.readdirSync(dir, { withFileTypes: true })) {
    if (v.name !== keep) fs.rmSync(path.join(dir, v.name), { recursive: true, force: true });
  }
}
