// The desktop app's main process: one window, and everything that needs Node
// (the chat service, diptych-core) stays here. The window's page runs
// sandboxed, without Node, and may only send the requests in checks.ts.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BrowserWindow,
  Menu,
  Notification,
  app,
  clipboard,
  ipcMain,
  protocol,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { cleanText, describeActivity } from '@diptych/client/terminal/activity.js';
import { terminalName } from '@diptych/client/terminal/names.js';
import type { ProgramStatus } from '@diptych/client/terminal/core.js';
import type { Term, TermRef } from '@diptych/client/terminal/link.js';
import type { Tone } from '../shared/api.js';
import { ChatBridge } from './chat.js';
import { FilesHub } from './files.js';
import * as check from './checks.js';
import { TerminalHub } from './terminals.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.join(here, '..', 'renderer');
const PRELOAD = path.join(here, '..', 'preload', 'preload.cjs');
const SCHEME = 'app';
const ORIGIN = `${SCHEME}://diptych`;
const TESTING = process.env.DIPTYCH_DESKTOP_TEST === '1';
/** A bell or system notification at most this often. */
const ALERT_GAP_MS = 3000;

/** While developing, the page can come from Vite's server on this computer, so changes show at once. */
const DEV_URL = (() => {
  const url = process.env.DIPTYCH_DESKTOP_DEV_URL;
  if (app.isPackaged || !url) return undefined;
  const m = /^http:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}\/?$/.exec(url);
  return m ? new URL(url).origin : undefined;
})();

// Nothing in the page may run outside its sandbox, or load from anywhere but the app.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  // The terminal and React set styles as they draw.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.enableSandbox();
app.setAppUserModelId('dev.anfractus.diptych');

let win: BrowserWindow | null = null;
let lastAlert = 0;

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

const chat = new ChatBridge(
  { client: 'desktop', version: app.getVersion() },
  {
    event: (e) => send('chat:event', e),
    status: (s) => send('chat:status', s),
  },
);

let hub: TerminalHub | null = null;
let files: FilesHub | null = null;

function notice(text: string, tone: Tone): void {
  send('notice', { text, tone });
}

/** A program in a terminal needs the user: say so in the window, and outside it when the window is not in front. */
function onActivity(t: Term, status: ProgramStatus, shown: boolean): void {
  const name = cleanText(terminalName(t));
  const where = t.machine ? ` on ${t.machine}` : '';
  const what = describeActivity(status);
  const focused = Boolean(win && !win.isDestroyed() && win.isFocused());
  if (!shown || !focused) send('notice', { text: `"${name}"${where}: ${what}`, tone: status.state === 'done' ? 'ok' : status.state === 'error' ? 'error' : 'info' });
  if (focused || Date.now() - lastAlert < ALERT_GAP_MS || !Notification.isSupported()) return;
  lastAlert = Date.now();
  const n = new Notification({ title: `${name}${where}`, body: what, silent: false });
  const ref: TermRef = t.machine ? { machine: t.machine, id: t.id } : { id: t.id };
  n.on('click', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    send('term:show', ref);
  });
  n.show();
}

/** Requests come only from the app's own page, in its main frame. */
function trusted(e: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const frame = e.senderFrame;
  if (!frame || frame !== e.sender.mainFrame || !win || e.sender !== win.webContents) return false;
  return frame.url.startsWith(`${ORIGIN}/`) || (DEV_URL !== undefined && frame.url.startsWith(`${DEV_URL}/`));
}

/** A request that wants an answer. Errors go back as text; the window shows them. */
function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, async (e, ...args: unknown[]) => {
    if (!trusted(e)) return { ok: false, message: 'Not allowed.' };
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      return { ok: false, message: (err as Error).message || 'Something went wrong.' };
    }
  });
}

/** A request that wants no answer. */
function listen(channel: string, fn: (...args: unknown[]) => void): void {
  ipcMain.on(channel, (e, ...args: unknown[]) => {
    if (!trusted(e)) return;
    try {
      fn(...args);
    } catch {
      // A bad request is dropped.
    }
  });
}

function terminals(): TerminalHub {
  hub ??= new TerminalHub({
    list: (groups) => send('term:list', groups),
    term: (event) => send('term:event', event),
    notice,
    activity: onActivity,
  });
  return hub;
}

function fileViews(): FilesHub {
  files ??= new FilesHub((machine) => terminals().link(machine), (state) => send('files:state', state));
  return files;
}

function registerRequests(): void {
  handle('chat:call', (method, params) => chat.call(method, params));

  handle('term:missing', () => terminals().missing());
  handle('term:list', () => terminals().groups());
  listen('term:refresh', () => terminals().refresh());
  handle('term:create', (machine, cols, rows) => terminals().create(check.machine(machine), check.size(cols, rows)));
  handle('term:attach', (seq, ref, cols, rows) => terminals().attach(check.seq(seq), check.termRef(ref), check.size(cols, rows)));
  listen('term:input', (data, binary) => terminals().input(check.text(data), binary === true));
  listen('term:resize', (cols, rows) => terminals().resize(check.size(cols, rows)));
  listen('term:detach', () => terminals().detach());
  handle('term:kill', (ref) => terminals().kill(check.termRef(ref)));
  handle('term:resume', (ref, shell) => terminals().resume(check.termRef(ref), shell === true));

  handle('files:open', (kind, machine, where, select) => fileViews().open(check.filesKind(kind), check.machine(machine), check.optionalPath(where), check.optionalPath(select)));
  handle('files:select', (path) => fileViews().select(check.filePath(path)));
  handle('files:toggle', (path) => fileViews().toggle(check.filePath(path)));
  handle('files:act', (action) => fileViews().act(check.filesAction(action)));
  listen('files:close', () => files?.close());

  listen('open-link', (url) => {
    const link = check.webLink(url);
    if (link) void shell.openExternal(link);
  });
  listen('copy', (value) => clipboard.writeText(check.text(value)));
}

/** Serves the page's own files, and nothing outside their folder. */
function servePage(): void {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'diptych') return new Response('Not found', { status: 404 });
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.resolve(PAGE_DIR, `.${rel}`);
    const inside = path.relative(PAGE_DIR, file);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return new Response('Not found', { status: 404 });
    try {
      const body = await fs.readFile(file);
      const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
      return new Response(body, { headers: { 'content-type': type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/** The page may not go anywhere else, open windows, or embed other pages; web links open in the browser. */
function guardContents(contents: WebContents): void {
  contents.on('will-navigate', (e, url) => {
    const ok = url.startsWith(`${ORIGIN}/`) || (DEV_URL !== undefined && url.startsWith(`${DEV_URL}/`));
    if (!ok) e.preventDefault();
  });
  contents.on('will-redirect', (e, url) => {
    if (!url.startsWith(`${ORIGIN}/`) && !(DEV_URL && url.startsWith(`${DEV_URL}/`))) e.preventDefault();
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const link = check.webLink(url);
    if (link) void shell.openExternal(link);
    return { action: 'deny' };
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 760,
    minHeight: 480,
    title: 'Diptych',
    backgroundColor: '#15161a',
    show: false,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: TESTING ? ['--diptych-test'] : [],
    },
  });
  win.once('ready-to-show', () => win?.show());
  // A page loaded again starts with nothing on screen.
  win.webContents.on('did-start-loading', () => {
    hub?.detach();
    files?.close();
  });
  win.on('closed', () => {
    win = null;
    hub?.detach();
    files?.close();
  });
  // Developer tools while developing only.
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') {
        win?.webContents.toggleDevTools();
        e.preventDefault();
      }
    });
  }
  void win.loadURL(DEV_URL ? `${DEV_URL}/` : `${ORIGIN}/index.html`);
}

function setMenu(): void {
  // macOS needs an Edit menu for copy and paste to work; elsewhere the window has no menu bar.
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('web-contents-created', (_e, contents) => guardContents(contents));
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (!win && app.isReady()) createWindow();
  });
  app.on('will-quit', () => {
    // Terminals keep running in diptych-core and replies in the service.
    files?.close();
    hub?.close();
    chat.dispose();
  });
  void app.whenReady().then(() => {
    // The page needs no camera, microphone, location or the like.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    servePage();
    registerRequests();
    setMenu();
    createWindow();
    void chat.connect().catch(() => undefined);
  });
}
