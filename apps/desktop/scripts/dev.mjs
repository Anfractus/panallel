// Runs the desktop app with its page served by Vite, so changes to the page
// show at once. Changes to the main process need `tsc -b` and a restart.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { createServer } from 'vite';

const appDir = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({ configFile: fileURLToPath(new URL('../vite.config.mjs', import.meta.url)) });
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error('The page server did not start.');

const child = spawn(electron, ['.'], {
  cwd: appDir,
  stdio: 'inherit',
  env: { ...process.env, DIPTYCH_DESKTOP_DEV_URL: url },
});
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
