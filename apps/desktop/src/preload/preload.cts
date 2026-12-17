// The only door between the window and the main process: a fixed set of
// requests, never Electron or Node themselves. Runs sandboxed, so it is
// CommonJS and may load nothing but Electron's own modules.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DiptychApi } from '../shared/api.js';

type Answer = { ok: true; value: unknown } | { ok: false; message: string };

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const answer = (await ipcRenderer.invoke(channel, ...args)) as Answer | undefined;
  if (answer?.ok) return answer.value;
  throw new Error(answer?.message ?? 'Something went wrong.');
}

function listen(channel: string, fn: (payload: any) => void): () => void {
  const handler = (_e: IpcRendererEvent, payload: unknown) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: DiptychApi = {
  platform: process.platform,
  testing: process.argv.includes('--diptych-test'),
  chat: {
    call: (method, params) => invoke('chat:call', method, params),
    onEvent: (fn) => listen('chat:event', fn),
    onStatus: (fn) => listen('chat:status', fn),
  },
  terminals: {
    missing: () => invoke('term:missing'),
    installCore: () => invoke('term:install-core'),
    onInstall: (fn) => listen('term:install', fn),
    list: () => invoke('term:list'),
    onList: (fn) => listen('term:list', fn),
    refresh: () => ipcRenderer.send('term:refresh'),
    create: (machine, cols, rows) => invoke('term:create', machine, cols, rows),
    attach: (seq, ref, cols, rows) => invoke('term:attach', seq, ref, cols, rows),
    onEvent: (fn) => listen('term:event', fn),
    input: (data, binary) => ipcRenderer.send('term:input', data, binary === true),
    resize: (cols, rows) => ipcRenderer.send('term:resize', cols, rows),
    detach: () => ipcRenderer.send('term:detach'),
    kill: (ref) => invoke('term:kill', ref),
    resume: (ref, shell) => invoke('term:resume', ref, shell),
    onShow: (fn) => listen('term:show', fn),
  },
  files: {
    open: (kind, machine, where, select) => invoke('files:open', kind, machine, where, select),
    onState: (fn) => listen('files:state', fn),
    select: (path) => invoke('files:select', path),
    toggle: (path) => invoke('files:toggle', path),
    act: (action) => invoke('files:act', action),
    close: () => ipcRenderer.send('files:close'),
  },
  onNotice: (fn) => listen('notice', fn),
  openLink: (url) => ipcRenderer.send('open-link', url),
  copy: (text) => ipcRenderer.send('copy', text),
  openSettings: (page) => (page ? ipcRenderer.send('settings:open', page) : ipcRenderer.send('settings:open')),
  closeSettings: () => ipcRenderer.send('settings:close'),
  onSettings: (fn) => listen('settings:shown', fn),
  setWindowTheme: (theme) => ipcRenderer.send('window:theme', theme),
};

contextBridge.exposeInMainWorld('diptych', api);
