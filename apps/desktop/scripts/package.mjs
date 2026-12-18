// Packages the desktop app for this system: an installer in release/dist,
// unsigned. Run after `tsc -b` (npm run desktop:dist does both).
//
// The app carries no node_modules. Its page, its main process and the chat
// service are each bundled into their own files, and the licenses of all the
// code bundled into them go into THIRD_PARTY_NOTICES.txt beside them.
//
//   node scripts/package.mjs          the installer (NSIS, dmg and zip, or AppImage and deb)
//   node scripts/package.mjs --dir    only the unpacked app, to try it out
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as buildApp, Platform } from 'electron-builder';
import { build as bundle } from 'vite';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const repo = path.join(desktop, '..', '..');
const stage = path.join(desktop, 'release', 'app');
const output = path.join(desktop, 'release', 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const electronVersion = createRequire(path.join(desktop, 'package.json'))('electron/package.json').version;
const onlyDir = process.argv.includes('--dir');

for (const built of ['dist/main/main.js', 'dist/preload/preload.cjs', 'dist/preload/settings.cjs']) {
  if (!fs.existsSync(path.join(desktop, built))) throw new Error(`${built} is missing: run tsc -b first.`);
}
fs.rmSync(path.join(desktop, 'release'), { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

/** Every file the bundles were made from. */
const sources = new Set();
function note(result) {
  for (const out of [result].flat()) {
    for (const item of out.output) {
      if (item.type !== 'chunk') continue;
      for (const id of item.moduleIds ?? Object.keys(item.modules ?? {})) sources.add(id);
    }
  }
}

// The windows' pages.
note(await bundle({ configFile: path.join(desktop, 'vite.config.mjs'), logLevel: 'warn' }));
fs.cpSync(path.join(desktop, 'dist', 'renderer'), path.join(stage, 'renderer'), { recursive: true });

// The main process and the chat service, each in one file. The main process
// finds the service beside it (main.ts), and both name the same build.
async function nodeBundle(entry, name) {
  note(
    await bundle({
      configFile: false,
      root: desktop,
      logLevel: 'warn',
      publicDir: false,
      ssr: { noExternal: true, target: 'node' },
      build: {
        ssr: entry,
        target: 'node22',
        outDir: path.join(stage, 'main'),
        emptyOutDir: false,
        minify: false,
        copyPublicDir: false,
        rollupOptions: { external: ['electron'], output: { format: 'es', entryFileNames: name, codeSplitting: false } },
      },
    }),
  );
}
await nodeBundle(path.join(desktop, 'dist', 'main', 'main.js'), 'main.js');
// The service the client package would start, found the way it finds it.
const fromClient = createRequire(path.join(repo, 'packages', 'client', 'package.json'));
await nodeBundle(fromClient.resolve('@diptych/host/main'), 'service.js');

// The preloads stay as they are: they load nothing but Electron.
fs.mkdirSync(path.join(stage, 'preload'));
for (const f of ['preload.cjs', 'settings.cjs']) fs.copyFileSync(path.join(desktop, 'dist', 'preload', f), path.join(stage, 'preload', f));
fs.copyFileSync(path.join(desktop, 'build', 'icon.png'), path.join(stage, 'icon.png'));

// What the app is, for the packager and for the service, which reads its version from here.
fs.writeFileSync(
  path.join(stage, 'package.json'),
  `${JSON.stringify(
    {
      name: 'diptych',
      productName: pkg.productName,
      version: pkg.version,
      description: pkg.description,
      license: pkg.license,
      author: { name: 'Anfractus', url: 'https://github.com/Anfractus' },
      homepage: 'https://github.com/Anfractus/diptych',
      type: 'module',
      main: 'main/main.js',
    },
    null,
    2,
  )}\n`,
);

// Licenses: Diptych's own, and those of everything bundled into it.
fs.copyFileSync(path.join(repo, 'LICENSE'), path.join(stage, 'LICENSE'));
fs.writeFileSync(path.join(stage, 'THIRD_PARTY_NOTICES.txt'), notices());

/** Where a package the build tools use is installed. */
function installed(name) {
  for (let dir = desktop; ; dir = path.dirname(dir)) {
    const found = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(found, 'package.json'))) return found;
    if (path.dirname(dir) === dir) throw new Error(`${name} is not installed.`);
  }
}

function notices() {
  const packages = new Map();
  /** The small helpers the bundler adds by itself (its runtime, Vite's preload polyfill). */
  const helpers = new Set();
  for (const id of sources) {
    const helper = /^\0(vite|rolldown)\//.exec(id);
    if (helper) {
      const dir = installed(helper[1]);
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
    // A package published without its license file: the text from its own repository, kept in build/licenses.
    const byHand = path.join(desktop, 'build', 'licenses', `${name.replace('/', '__')}.txt`);
    if (!text && fs.existsSync(byHand)) text = fs.readFileSync(byHand, 'utf8').replace(/\r\n/g, '\n').trim();
    // A helper carries only its own code, not the packages its tool bundles.
    if (helpers.has(dir)) text = text.split(/^#+ Licenses of bundled dependencies/m)[0].trim();
    if (!text) missing.push(name);
    entries.push({ name, version: meta.version, license, text });
  }
  if (missing.length) throw new Error(`No license file came with: ${missing.join(', ')}. Add its text by hand before shipping.`);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const rule = '='.repeat(72);
  const parts = [
    'Diptych includes the third-party software below, each with the license it came with.',
    'Electron and Chromium list their own licenses in LICENSE.electron.txt and LICENSES.chromium.html.',
  ];
  for (const e of entries) parts.push(`${rule}\n${e.name} ${e.version} (${e.license})\n${rule}\n\n${e.text}`);
  parts.push(`${rule}\nKaTeX fonts (OFL-1.1)\n${rule}\n\n${fs.readFileSync(path.join(desktop, 'build', 'licenses', 'KaTeX-fonts.txt'), 'utf8').trim()}`);
  console.log(`Notices for ${entries.length} packages and the KaTeX fonts.`);
  return `${parts.join('\n\n')}\n`;
}

// The installer, unsigned: Windows and macOS warn before opening it.
const year = new Date().getFullYear();
await buildApp({
  projectDir: desktop,
  targets: onlyDir ? Platform.current().createTarget('dir') : undefined,
  publish: 'never',
  config: {
    appId: 'com.anfractus.diptych',
    electronVersion,
    productName: pkg.productName,
    copyright: `Copyright © ${year} Anfractus`,
    directories: { app: 'release/app', output: 'release/dist', buildResources: 'build' },
    files: ['**/*'],
    // Plain files: the main process and the service name their build by the
    // files beside them, and the service runs as a Node program of its own.
    asar: false,
    // The bundles carry all the code: nothing to install, rebuild or copy
    // from node_modules (left to itself, the packager copies the workspace's).
    beforeBuild: async () => false,
    nodeGypRebuild: false,
    win: { target: ['nsis'] },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      deleteAppDataOnUninstall: false,
      artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
    },
    mac: {
      // One Mac makes both: for Apple silicon and for Intel.
      target: [
        { target: 'dmg', arch: ['arm64', 'x64'] },
        { target: 'zip', arch: ['arm64', 'x64'] },
      ],
      category: 'public.app-category.developer-tools',
      // Signed ad hoc, with no certificate: Apple silicon runs nothing that
      // carries no signature at all, and macOS still asks before the first start.
      identity: '-',
      hardenedRuntime: false,
      artifactName: '${productName}-${version}-${arch}.${ext}',
    },
    linux: {
      target: ['AppImage', 'deb'],
      category: 'Development',
      maintainer: 'Anfractus',
      synopsis: pkg.description,
      artifactName: '${productName}-${version}-${arch}.${ext}',
    },
  },
});
console.log(`Packaged in ${output}`);
