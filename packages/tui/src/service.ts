import fs from 'node:fs';
import { ServiceClient, isNotRunning } from '@diptych/protocol';
import { openService, type AppInfo } from '@diptych/client/service.js';

export const VERSION = (JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
/** How this app introduces itself to the service. */
export const APP: AppInfo = { client: 'tui', version: VERSION };

/** `diptych service <status|start|stop>`: manage the background service. */
export async function serviceCommand(args: string[]): Promise<number> {
  const cmd = args[0] ?? 'status';
  if (cmd === 'start') {
    const client = await openService(APP);
    console.log(`The Diptych service is running (process ${client.info.pid}, version ${client.info.version}).`);
    client.close();
    return 0;
  }
  if (cmd !== 'status' && cmd !== 'stop') {
    console.error('Usage: diptych service status | start | stop');
    return 2;
  }
  let client: ServiceClient;
  try {
    client = await ServiceClient.connect(APP);
  } catch (err) {
    if (!isNotRunning(err)) throw err;
    console.log('The Diptych service is not running.');
    return cmd === 'stop' ? 0 : 1;
  }
  if (cmd === 'stop') {
    await client.call('service.stop', {});
    await client.closed;
    console.log('The Diptych service has stopped.');
    return 0;
  }
  const s = await client.call('service.status', {});
  client.close();
  const replies = s.streaming === 1 ? '1 reply' : `${s.streaming} replies`;
  const apps = s.clients - 1 === 1 ? '1 app' : `${s.clients - 1} apps`;
  console.log(`The Diptych service is running (process ${s.pid}, version ${s.version}).`);
  console.log(`Running since ${s.startedAt}; ${apps} connected, ${replies} being written.`);
  return 0;
}
