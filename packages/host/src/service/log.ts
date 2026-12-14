import fs from 'node:fs';
import { paths } from '@panallel/protocol';

const MAX_LOG_BYTES = 1_000_000;

/**
 * Writes a line to service.log. Only lifecycle events and error locations go here:
 * never messages, keys, tokens or error texts that could contain them.
 */
export function log(line: string): void {
  try {
    fs.appendFileSync(paths.serviceLog, `${new Date().toISOString()} [${process.pid}] ${line}\n`, { mode: 0o600 });
  } catch {
    // logging must never break the service
  }
}

/** Keeps the log small: the previous one is kept as service.log.old. */
export function rotateLog(): void {
  try {
    if (fs.statSync(paths.serviceLog).size > MAX_LOG_BYTES) fs.renameSync(paths.serviceLog, `${paths.serviceLog}.old`);
  } catch {
    // no log yet
  }
}

/** An error's type and where it happened, without its message. */
export function errorLocation(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const frames = (err.stack ?? '').split('\n').slice(1, 8).join('\n');
  return `${err.name}\n${frames}`;
}
