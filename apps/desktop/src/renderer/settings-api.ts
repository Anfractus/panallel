// The settings window's requests, as its own preload hands them to the page.
import type { SettingsApi } from '../shared/api.js';

declare global {
  interface Window {
    diptychSettings: SettingsApi;
  }
}

export const settingsApi: SettingsApi = window.diptychSettings;
