import React from 'react';
import { render } from 'ink';
import type { ServiceState } from '@diptych/protocol';
import { App } from './app.js';
import type { ServiceLink } from '@diptych/client/service.js';
import { MOUSE_OFF } from './terminal/mouse.js';

const ALT_ON = '\x1b[?1049h\x1b[H';
const ALT_OFF = '\x1b[?1049l';
const CURSOR_HIDE = '\x1b[?25l';
const CURSOR_SHOW = '\x1b[?25h';

/** Draws the full-screen app until the user quits. */
export function run(link: ServiceLink, initial: ServiceState): void {
  // Full screen: switch to the terminal's alternate screen and restore the old one on exit.
  process.stdout.write(ALT_ON + CURSOR_HIDE);

  // Wrap every frame in synchronized-output markers: terminals that support them
  // draw the whole frame at once, so there is no flicker. Others ignore the markers.
  const BSU = '\x1b[?2026h';
  const ESU = '\x1b[?2026l';
  const rawWrite = process.stdout.write.bind(process.stdout) as (...args: any[]) => boolean;
  (process.stdout as any).write = (chunk: any, ...rest: any[]) =>
    typeof chunk === 'string' ? rawWrite(BSU + chunk + ESU, ...rest) : rawWrite(chunk, ...rest);
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    // Also turn off pasted-text markers and mouse reports, which a terminal view may have turned on.
    process.stdout.write(MOUSE_OFF + '\x1b[?2004l' + CURSOR_SHOW + ALT_OFF);
  };
  process.on('exit', restore);

  const instance = render(<App link={link} initial={initial} onQuit={() => instance.unmount()} />, { exitOnCtrlC: false });
  instance.waitUntilExit().then(() => {
    link.dispose();
    restore();
    process.exit(0);
  });
}
