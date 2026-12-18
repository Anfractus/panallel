// Checks the app that `npm run desktop:dist` just packaged on this system,
// without opening a window: the licenses travel with it, and its program
// starts the chat service it carries, which answers with the app's version
// and stops when asked.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServiceClient } from '@diptych/protocol';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const dist = path.join(desktop, 'release', 'dist');
const { version } = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class NotRight extends Error {}
function fail(message) {
  throw new NotRight(message);
}

/** The unpacked app the packager left for this system: its program and its own files. */
function unpacked() {
  const arch = process.arch === 'x64' ? '' : `-${process.arch}`;
  if (process.platform === 'darwin') {
    const bundle = path.join(dist, `mac${arch}`, 'Diptych.app');
    return { exe: path.join(bundle, 'Contents', 'MacOS', 'Diptych'), app: path.join(bundle, 'Contents', 'Resources', 'app') };
  }
  const system = process.platform === 'win32' ? 'win' : 'linux';
  const dir = path.join(dist, `${system}${arch}-unpacked`);
  const names = process.platform === 'win32' ? ['Diptych.exe'] : ['diptych', 'Diptych'];
  const exe = names.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f));
  if (!exe) fail(`no program in ${dir}`);
  return { exe, app: path.join(dir, 'resources', 'app') };
}

function checkFiles(app) {
  const files = ['package.json', 'main/main.js', 'main/service.js', 'preload/preload.cjs', 'renderer/index.html', 'LICENSE', 'THIRD_PARTY_NOTICES.txt'];
  for (const file of files) {
    if (!fs.existsSync(path.join(app, file))) fail(`${file} is missing from ${app}`);
  }
  if (fs.existsSync(path.join(app, 'node_modules'))) fail('it carries node_modules');
  const notices = fs.readFileSync(path.join(app, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  for (const part of ['katex ', 'react ', 'env-paths ', '@xterm/xterm ', 'KaTeX fonts (OFL-1.1)', 'SIL OPEN FONT LICENSE Version 1.1']) {
    if (!notices.includes(part)) fail(`the notices leave out ${part.trim()}`);
  }
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'diptych-package-'));
let service;
let ended = false;
try {
  const { exe, app } = unpacked();
  checkFiles(app);

  // The service, run the way the app runs it, with a data folder of its own.
  service = spawn(exe, [path.join(app, 'main', 'service.js')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DIPTYCH_HOME: home },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exited = new Promise((resolve) =>
    service.on('exit', (code) => {
      ended = true;
      resolve(code);
    }),
  );
  let client;
  for (const end = Date.now() + 30000; !client; ) {
    if (ended) fail(`the service ended with code ${await exited}`);
    if (Date.now() > end) fail('the service did not answer in 30 seconds');
    client = await ServiceClient.connect({ client: 'check', version, root: home, timeoutMs: 2000 }).catch(() => undefined);
    if (!client) await sleep(250);
  }
  if (client.info.version !== version) fail(`the service says version ${client.info.version}, not ${version}`);
  console.log(`The service in the package answers: version ${client.info.version}, build ${client.info.build}.`);
  await client.call('service.stop', {});
  await client.closed;
  const code = await Promise.race([exited, sleep(15000).then(() => 'still running')]);
  if (code !== 0) fail(`the service did not stop cleanly (${code})`);
  console.log('It stops when asked. The package is fine.');
} catch (err) {
  if (!(err instanceof NotRight)) throw err;
  console.error(`The package is not right: ${err.message}`);
  process.exitCode = 1;
} finally {
  if (service && !ended) service.kill();
  await sleep(300);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
