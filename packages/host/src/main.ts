/**
 * Runs the Panallel chat service. Apps start it in the background when it is not
 * running; it exits on its own after a while with no app connected and nothing running.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serviceBuildId } from '@panallel/protocol';
import { startService, type ChatService } from './service/server.js';
import { errorLocation, log } from './service/log.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
process.title = 'panallel-service';

const crash = (err: unknown) => {
  log(`crashed: ${errorLocation(err)}`);
  process.exit(1);
};
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

const idle = Number(process.env.PANALLEL_SERVICE_IDLE_MS);
let service: ChatService;
try {
  service = await startService({
    version: pkg.version,
    build: serviceBuildId(fileURLToPath(import.meta.url)),
    idleMs: Number.isFinite(idle) && idle > 0 ? idle : undefined,
  });
} catch (err) {
  // Another service already serves this data folder: nothing to do.
  if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') process.exit(0);
  log(`could not start: ${errorLocation(err)}`);
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => void service.stop(`signal ${signal}`));
}
await service.closed;
log('stopped');
process.exit(0);
