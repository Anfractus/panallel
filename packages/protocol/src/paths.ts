import envPaths from 'env-paths';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const APP_NAME = 'panallel';
export const APP_DISPLAY_NAME = 'Panallel';

const base = path.resolve(process.env.PANALLEL_HOME ?? envPaths(APP_NAME, { suffix: '' }).config);

export const paths = {
  root: base,
  settings: path.join(base, 'settings.json'),
  credentials: path.join(base, 'credentials.json'),
  chats: path.join(base, 'chats'),
  /** Secret that apps and the service use to prove themselves to each other. Only this user can read it. */
  serviceToken: path.join(base, 'service-token'),
  serviceLog: path.join(base, 'service.log'),
};

/**
 * Where the chat service listens: a named pipe on Windows, a Unix socket elsewhere.
 * Each data folder gets its own service.
 */
export function serviceEndpoint(root = paths.root): string {
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 16);
  if (process.platform === 'win32') {
    const user = (os.userInfo().username || 'user').replace(/[^A-Za-z0-9_.-]/g, '_');
    return `\\\\.\\pipe\\panallel-${user}-${hash}`;
  }
  const inRoot = path.join(root, 'service.sock');
  // Unix socket paths are limited to about 100 bytes.
  if (Buffer.byteLength(inRoot) <= 100) return inRoot;
  return path.join(os.tmpdir(), `panallel-${process.getuid?.() ?? 'user'}`, `${hash}.sock`);
}
