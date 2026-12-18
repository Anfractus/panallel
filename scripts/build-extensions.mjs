// Builds each extension in extensions/ into what gets installed: its folder
// extensions/<name>/dist holds extension.json, main.mjs (the extension and
// everything it uses, in one file), LICENSE and THIRD_PARTY_NOTICES.txt.
// Run after `tsc -b` (npm run build does both).
//
//   node scripts/build-extensions.mjs            every extension
//   node scripts/build-extensions.mjs claude     only those named
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'vite';
import { noteSources, thirdPartyNotices } from './notices.mjs';

// Its real spelling: on Windows a lower-case drive letter would make the bundler load one package twice.
const repo = fs.realpathSync.native(fileURLToPath(new URL('..', import.meta.url)));
const root = path.join(repo, 'extensions');
const only = process.argv.slice(2);

const names = fs
  .readdirSync(root)
  .filter((n) => fs.existsSync(path.join(root, n, 'extension.json')))
  .filter((n) => only.length === 0 || only.includes(n))
  .sort();
if (only.length && names.length !== only.length) throw new Error(`No such extension: ${only.filter((n) => !names.includes(n)).join(', ')}`);

for (const name of names) {
  const dir = path.join(root, name);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'extension.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  if (manifest.version !== pkg.version) throw new Error(`${name}: extension.json says ${manifest.version}, package.json says ${pkg.version}.`);
  if (manifest.license !== pkg.license) throw new Error(`${name}: extension.json says ${manifest.license}, package.json says ${pkg.license}.`);
  const entry = path.join(dir, 'lib', 'main.js');
  if (!fs.existsSync(entry)) throw new Error(`${name}: lib/main.js is missing: run tsc -b first.`);
  const out = path.join(dir, 'dist');
  fs.rmSync(out, { recursive: true, force: true });

  const sources = new Set();
  noteSources(
    await bundle({
      configFile: false,
      root: dir,
      logLevel: 'warn',
      publicDir: false,
      ssr: { noExternal: true, target: 'node' },
      build: {
        ssr: entry,
        target: 'node22',
        outDir: out,
        emptyOutDir: false,
        minify: false,
        copyPublicDir: false,
        rollupOptions: { output: { format: 'es', entryFileNames: manifest.main, codeSplitting: false } },
      },
    }),
    sources,
  );
  fs.copyFileSync(path.join(dir, 'extension.json'), path.join(out, 'extension.json'));
  fs.copyFileSync(path.join(dir, 'LICENSE'), path.join(out, 'LICENSE'));
  const { text, count } = thirdPartyNotices({
    sources,
    from: dir,
    intro: [`The ${manifest.name} extension includes the third-party software below, each with the license it came with.`],
  });
  fs.writeFileSync(path.join(out, 'THIRD_PARTY_NOTICES.txt'), count ? text : `The ${manifest.name} extension includes no third-party software.\n`);
  const size = fs.statSync(path.join(out, manifest.main)).size;
  console.log(`${manifest.id} ${manifest.version}: ${(size / 1024).toFixed(0)} KB, ${count} third-party packages`);
}
