// The main process's requests, as the preload hands them to the page.
import type { DiptychApi } from '../shared/api.js';

declare global {
  interface Window {
    diptych: DiptychApi;
  }
}

export const api: DiptychApi = window.diptych;
