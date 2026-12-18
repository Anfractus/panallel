// The licenses of the packages bundled into a file, for the
// THIRD_PARTY_NOTICES.txt that ships beside it. Used by the desktop packager
// and by the extension builder.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** License texts kept by hand, for packages published without theirs. */
const BY_HAND = fileURLToPath(new URL('./licenses/', import.meta.url));

/** Adds every file a Vite build was made from to `sources`. */
export function noteSources(result, sources) {
  for (const out of [result].flat()) {
    for (const item of out.output) {
      if (item.type !== 'chunk') continue;
      for (const id of item.moduleIds ?? Object.keys(item.modules ?? {})) sources.add(id);
    }
  }
}

/** Where a package the build tools use is installed, looking up from `from`. */
function installed(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const found = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(found, 'package.json'))) return found;
    if (path.dirname(dir) === dir) throw new Error(`${name} is not installed.`);
  }
}

/**
 * The notices text: `intro` lines, then each bundled package with every
 * license file it came with, then `extra` sections ({title, text}). Throws if
 * a package has no license text.
 */
export function thirdPartyNotices({ sources, from, intro, extra = [] }) {
  const packages = new Map();
  /** The small helpers the bundler adds by itself (its runtime, Vite's preload polyfill). */
  const helpers = new Set();
  for (const id of sources) {
    const helper = /^\0(vite|rolldown)\//.exec(id);
    if (helper) {
      const dir = installed(helper[1], from);
      packages.set(dir, helper[1]);
      helpers.add(dir);
      continue;
    }
    const file = id.replace(/^\0/, '').split('?')[0].replace(/\\/g, '/');
    const at = file.lastIndexOf('/node_modules/');
    if (at < 0) continue;
    const rest = file.slice(at + '/node_modules/'.length).split('/');
    const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    const dir = path.join(file.slice(0, at), 'node_modules', name);
    if (!packages.has(dir)) packages.set(dir, name);
  }
  const entries = [];
  const missing = [];
  for (const [dir, name] of packages) {
    if (name.startsWith('@diptych/')) continue;
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const license = typeof meta.license === 'string' ? meta.license : (meta.license?.type ?? 'see below');
    const files = fs.readdirSync(dir).sort();
    const read = (pattern) => files.filter((f) => pattern.test(f) && fs.statSync(path.join(dir, f)).isFile()).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim());
    // Every license file a package has (some carry an older license beside the new one), and an Apache-2.0 package's NOTICE too.
    let text = [...read(/^(licen[cs]e|copying)(\.|-|$)/i), ...read(/^notice(\.|$)/i)].filter(Boolean).join('\n\n');
    // A package published without its license file: the text from its own repository, kept in scripts/licenses.
    const byHand = path.join(BY_HAND, `${name.replace('/', '__')}.txt`);
    if (!text && fs.existsSync(byHand)) text = fs.readFileSync(byHand, 'utf8').replace(/\r\n/g, '\n').trim();
    // A helper carries only its own code, not the packages its tool bundles.
    if (helpers.has(dir)) text = text.split(/^#+ Licenses of bundled dependencies/m)[0].trim();
    if (!text) missing.push(name);
    entries.push({ name, version: meta.version, license, text });
  }
  if (missing.length) throw new Error(`No license file came with: ${missing.join(', ')}. Add its text to scripts/licenses before shipping.`);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const rule = '='.repeat(72);
  const parts = [...intro];
  for (const e of entries) parts.push(`${rule}\n${e.name} ${e.version} (${e.license})\n${rule}\n\n${e.text}`);
  for (const x of extra) parts.push(`${rule}\n${x.title}\n${rule}\n\n${x.text.trim()}`);
  return { text: `${parts.join('\n\n')}\n`, count: entries.length };
}
