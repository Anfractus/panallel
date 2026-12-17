// The desktop app's main process: the main window, a settings window, and
// everything that needs Node (the chat service, diptych-core). Both pages run
// sandboxed, without Node, and may only send the requests in checks.ts; keys
// and sign-in are taken only from the settings window.
import { existsSync } from 'node:fs';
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
  type BrowserWindowConstructorOptions,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { setServiceMain } from '@diptych/client/service.js';
import { cleanText, describeActivity } from '@diptych/client/terminal/activity.js';
import { terminalName } from '@diptych/client/terminal/names.js';
import type { ProgramStatus } from '@diptych/client/terminal/core.js';
import type { Term, TermRef } from '@diptych/client/terminal/link.js';
import { TITLEBAR_HEIGHT, type Tone, type WindowTheme } from '../shared/api.js';
import { Accounts } from './accounts.js';
import { ChatBridge } from './chat.js';
import { FilesHub } from './files.js';
import * as check from './checks.js';
import { TerminalHub } from './terminals.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// A packaged app carries the chat service in one file beside this one.
const OWN_SERVICE = path.join(here, 'service.js');
if (existsSync(OWN_SERVICE)) setServiceMain(OWN_SERVICE);
/** The window icon on Linux; elsewhere the program's own icon is used. */
const ICON = path.join(here, '..', 'icon.png');
const PAGE_DIR = path.join(here, '..', 'renderer');
const PRELOAD = path.join(here, '..', 'preload', 'preload.cjs');
const SETTINGS_PRELOAD = path.join(here, '..', 'preload', 'settings.cjs');
const SETTINGS_PAGE = 'settings.html';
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
let settingsWin: BrowserWindow | null = null;
let lastAlert = 0;

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/**
 * Web links open in the browser, never in the app. Automated checks of an
 * unpackaged app keep them instead, so a check can follow a sign-in page
 * without a real browser opening.
 */
const KEEP_LINKS = TESTING && !app.isPackaged;
const keptLinks: string[] = [];
if (KEEP_LINKS) (globalThis as { diptychOpenedLinks?: string[] }).diptychOpenedLinks = keptLinks;
function openExternal(url: unknown): void {
  const link = check.webLink(url);
  if (!link) return;
  if (KEEP_LINKS) keptLinks.push(link);
  else void shell.openExternal(link);
}

const chat = new ChatBridge(
  { client: 'desktop', version: app.getVersion() },
  {
    event: (e) => {
      send('chat:event', e);
      if (e.event === 'providers.updated' || e.event === 'settings.updated') pushAccounts();
    },
    status: (s) => {
      send('chat:status', s);
      if (s === 'lost') accounts.lost();
    },
    login: (r) => accounts.loginFinished(r),
  },
);

const accounts = new Accounts((method, params) => chat.request(method, params), {
  openUrl: openExternal,
  changed: () => pushAccounts(),
  warnings: (list) => {
    for (const w of list) notice(w, 'error');
  },
});

/** The settings window hears of changes to keys, sign-in and settings, gathered into one update. */
let pushQueued = false;
function pushAccounts(): void {
  if (pushQueued || !settingsWin || settingsWin.isDestroyed()) return;
  pushQueued = true;
  queueMicrotask(() => {
    pushQueued = false;
    accounts.state().then(
      (state) => {
        if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings:changed', state);
      },
      () => undefined,
    );
  });
}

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

/** The canvas and its ink in each theme, as styles.css has them. */
const WINDOW_COLORS: Record<WindowTheme, { color: string; symbolColor: string }> = {
  light: { color: '#fafafa', symbolColor: '#383838' },
  dark: { color: '#1f1f1f', symbolColor: '#c2c2c2' },
};

/** The theme the last page asked for; a new window starts in it. */
let windowTheme: WindowTheme = 'light';

/**
 * The page draws the whole window, its top row too: the system's window
 * buttons sit over the row's right end, or its left on macOS.
 */
function frame(): BrowserWindowConstructorOptions {
  const colors = WINDOW_COLORS[windowTheme];
  const icon = process.platform === 'linux' && existsSync(ICON) ? { icon: ICON } : {};
  if (process.platform === 'darwin') return { backgroundColor: colors.color, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 16 } };
  return { ...icon, backgroundColor: colors.color, titleBarStyle: 'hidden', titleBarOverlay: { ...colors, height: TITLEBAR_HEIGHT } };
}

/** Draws a window's buttons and background in the page's theme. */
function paintFrame(w: BrowserWindow | null, theme: WindowTheme): void {
  windowTheme = theme;
  if (!w || w.isDestroyed()) return;
  const colors = WINDOW_COLORS[theme];
  w.setBackgroundColor(colors.color);
  if (process.platform !== 'darwin') w.setTitleBarOverlay({ ...colors, height: TITLEBAR_HEIGHT });
}

type Sender = IpcMainInvokeEvent | IpcMainEvent;

/** Whether a request comes from `page` of the app, shown in `w`, in its main frame. */
function fromPage(e: Sender, w: BrowserWindow | null, page: string): boolean {
  const frame = e.senderFrame;
  if (!frame || frame !== e.sender.mainFrame || !w || w.isDestroyed() || e.sender !== w.webContents) return false;
  return frame.url.startsWith(`${ORIGIN}/${page}`) || (DEV_URL !== undefined && frame.url.startsWith(`${DEV_URL}/${page}`));
}

/** Requests come only from the app's own page, in its main frame. */
function trusted(e: Sender): boolean {
  return fromPage(e, win, '');
}

/** Keys and sign-in are taken only from the settings window. */
function fromSettings(e: Sender): boolean {
  return fromPage(e, settingsWin, SETTINGS_PAGE);
}

/** A request that wants an answer. Errors go back as text; the window shows them. */
function handle(channel: string, fn: (...args: unknown[]) => unknown, allowed: (e: Sender) => boolean = trusted): void {
  ipcMain.handle(channel, async (e, ...args: unknown[]) => {
    if (!allowed(e)) return { ok: false, message: 'Not allowed.' };
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      return { ok: false, message: (err as Error).message || 'Something went wrong.' };
    }
  });
}

/** A request that wants no answer. */
function listen(channel: string, fn: (...args: unknown[]) => void, allowed: (e: Sender) => boolean = trusted): void {
  ipcMain.on(channel, (e, ...args: unknown[]) => {
    if (!allowed(e)) return;
    try {
      fn(...args);
    } catch {
      // A bad request is dropped.
    }
  });
}

/**
 * Installs diptych-core from its latest release. Automated checks of an
 * unpackaged app may name another release folder (on this computer).
 */
const CORE_RELEASE = TESTING && !app.isPackaged ? process.env.DIPTYCH_CORE_LATEST || undefined : undefined;
const PROGRESS_MS = 100;
function installCore(): Promise<string> {
  let last = 0;
  return terminals().install({
    from: CORE_RELEASE,
    onProgress: (p) => {
      const done = p.total !== undefined && p.received >= p.total;
      if (!done && Date.now() - last < PROGRESS_MS) return;
      last = Date.now();
      send('term:install', p);
    },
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
  handle('term:install-core', () => installCore());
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

  listen('open-link', (url) => openExternal(url));
  listen('copy', (value) => clipboard.writeText(check.text(value)));
  listen('settings:open', () => openSettings());
  listen('window:theme', (theme) => paintFrame(win, check.windowTheme(theme)));

  // The settings window, and nothing else.
  handle('settings:state', () => accounts.state(), fromSettings);
  handle('settings:key', (provider, key) => accounts.setKey(check.keyProvider(provider), check.apiKey(key)), fromSettings);
  handle('settings:sign-in', () => accounts.signIn(), fromSettings);
  handle('settings:cancel-sign-in', () => accounts.cancelSignIn(), fromSettings);
  handle('settings:sign-out', () => accounts.signOut(), fromSettings);
  handle('settings:save', (patch) => accounts.save(check.preferencesPatch(patch)), fromSettings);
  listen('settings:open-link', (url) => openExternal(url), fromSettings);
  listen('settings:window-theme', (theme) => paintFrame(settingsWin, check.windowTheme(theme)), fromSettings);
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
    openExternal(url);
    return { action: 'deny' };
  });
}

/** Developer tools while developing only. */
function devTools(w: BrowserWindow): void {
  if (app.isPackaged) return;
  w.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      w.webContents.toggleDevTools();
      e.preventDefault();
    }
  });
}

/** Keys, sign-in and preferences, in a window of their own. */
function openSettings(): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.focus();
    return;
  }
  const w = new BrowserWindow({
    width: 640,
    height: 720,
    minWidth: 480,
    minHeight: 420,
    title: 'Settings',
    ...frame(),
    show: false,
    parent: win && !win.isDestroyed() ? win : undefined,
    webPreferences: {
      preload: SETTINGS_PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  settingsWin = w;
  w.once('ready-to-show', () => w.show());
  w.on('closed', () => {
    if (settingsWin === w) settingsWin = null;
  });
  devTools(w);
  void w.loadURL(DEV_URL ? `${DEV_URL}/${SETTINGS_PAGE}` : `${ORIGIN}/${SETTINGS_PAGE}`);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 760,
    minHeight: 480,
    title: 'Diptych',
    ...frame(),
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
  devTools(win);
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
