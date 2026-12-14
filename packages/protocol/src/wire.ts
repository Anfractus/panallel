import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

/** Longest message accepted, in characters. Longer lines close the connection. */
export const MAX_LINE = 16 * 1024 * 1024;

const TOKEN_RE = /^[0-9a-f]{64}$/;
const NONCE_RE = /^[0-9a-f]{32,128}$/;

export function newToken(): string {
  return randomBytes(32).toString('hex');
}

export function newNonce(): string {
  return randomBytes(32).toString('hex');
}

export function isNonce(v: unknown): v is string {
  return typeof v === 'string' && NONCE_RE.test(v);
}

/** Reads the service token. Undefined if the file is missing or not a valid token. */
export function readToken(file: string): string | undefined {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    return TOKEN_RE.test(t) ? t : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Shows that one side knows the token without revealing it.
 * The service signs (app nonce, service nonce); the app signs them the other way round.
 */
export function proof(token: string, role: 'service' | 'app', first: string, second: string): string {
  return createHmac('sha256', token).update(`panallel/${role}/${first}/${second}`).digest('hex');
}

export function sameProof(given: unknown, expected: string): boolean {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** Splits incoming bytes into lines, keeping multi-byte characters intact. */
export class LineSplitter {
  private buf = '';
  private decoder = new StringDecoder('utf8');

  constructor(
    private onLine: (line: string) => void,
    private onOverflow: () => void,
  ) {}

  push(chunk: Buffer | string): void {
    this.buf += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    let start = 0;
    for (let i = this.buf.indexOf('\n'); i >= 0; i = this.buf.indexOf('\n', start)) {
      const line = this.buf.slice(start, i);
      start = i + 1;
      if (line.trim()) this.onLine(line);
    }
    this.buf = this.buf.slice(start);
    if (this.buf.length > MAX_LINE) {
      this.buf = '';
      this.onOverflow();
    }
  }
}

function listJs(dir: string, prefix = ''): string[] {
  let out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out = out.concat(listJs(path.join(dir, e.name), rel));
    else if (e.name.endsWith('.js')) {
      const st = fs.statSync(path.join(dir, e.name));
      out.push(`${rel}:${st.size}:${st.mtimeMs}`);
    }
  }
  return out;
}

/**
 * Identifies the build of the service code, so an app can tell that a running
 * service was started from older files. Covers the service's own files and this package.
 */
export function serviceBuildId(serviceMain: string): string {
  const own = path.dirname(fileURLToPath(import.meta.url));
  const lines = [...listJs(path.dirname(serviceMain)).map((l) => `s/${l}`), ...listJs(own).map((l) => `p/${l}`)].sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}
