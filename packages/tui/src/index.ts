#!/usr/bin/env node
import type { ServiceState } from '@diptych/protocol';
import { ServiceLink, openService } from '@diptych/client/service.js';
import { APP, VERSION, serviceCommand } from './service.js';

const USAGE = `Usage:
  diptych                    open the app
  diptych service status     show whether the background service is running
  diptych service start      start it
  diptych service stop       stop it (replies in progress are saved)
  diptych --version          print the version`;

const args = process.argv.slice(2);
if (args[0] === 'service') {
  try {
    process.exit(await serviceCommand(args.slice(1)));
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
if (args[0] === '--version' || args[0] === '-v') {
  console.log(VERSION);
  process.exit(0);
}
if (args.length) {
  console.log(USAGE);
  process.exit(args[0] === '--help' || args[0] === '-h' || args[0] === 'help' ? 0 : 2);
}

if (!process.stdout.isTTY || !process.stdin.isTTY) {
  console.error('Diptych needs an interactive terminal (Windows Terminal, iTerm2, and so on).');
  process.exit(1);
}

// Load the screen code while the service starts.
const ui = import('./run.js');
ui.catch(() => undefined);

// Chats live in the background service, so they keep going after this window closes.
let link: ServiceLink;
let initial: ServiceState;
try {
  link = new ServiceLink(await openService(APP), APP);
  initial = await link.call('state.get', {});
} catch (err) {
  console.error(`Could not connect to the Diptych service: ${(err as Error).message}`);
  process.exit(1);
}
(await ui).run(link, initial);
