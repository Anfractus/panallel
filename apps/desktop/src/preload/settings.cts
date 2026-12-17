// The settings page's only door to the main process. It alone may save
// keys and sign in; the main window's door has none of this. Runs sandboxed,
// so it is CommonJS and may load nothing but Electron's own modules.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { SettingsApi } from '../shared/api.js';

type Answer = { ok: true; value: unknown } | { ok: false; message: string };

async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  const answer = (await ipcRenderer.invoke(channel, ...args)) as Answer | undefined;
  if (answer?.ok) return answer.value;
  throw new Error(answer?.message ?? 'Something went wrong.');
}

const api: SettingsApi = {
  platform: process.platform,
  state: () => invoke('settings:state'),
  onState: (fn) => {
    const handler = (_e: IpcRendererEvent, payload: unknown) => fn(payload as never);
    ipcRenderer.on('settings:changed', handler);
    return () => {
      ipcRenderer.removeListener('settings:changed', handler);
    };
  },
  onPage: (fn) => {
    const handler = (_e: IpcRendererEvent, page: unknown) => fn(page as never);
    ipcRenderer.on('settings:page', handler);
    return () => {
      ipcRenderer.removeListener('settings:page', handler);
    };
  },
  setKey: (provider, key) => invoke('settings:key', provider, key),
  signIn: () => invoke('settings:sign-in'),
  cancelSignIn: () => invoke('settings:cancel-sign-in'),
  signOut: () => invoke('settings:sign-out'),
  save: (patch) => invoke('settings:save', patch),
  usage: () => invoke('settings:usage'),
  openLink: (url) => ipcRenderer.send('settings:open-link', url),
  close: () => ipcRenderer.send('settings:close'),
  setWindowTheme: (theme) => ipcRenderer.send('settings:window-theme', theme),
};

contextBridge.exposeInMainWorld('diptychSettings', api);
