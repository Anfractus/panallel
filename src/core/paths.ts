import envPaths from 'env-paths';
import path from 'node:path';

export const APP_NAME = 'panallel';
export const APP_DISPLAY_NAME = 'Panallel';

const base = process.env.PANALLEL_HOME ?? envPaths(APP_NAME, { suffix: '' }).config;

export const paths = {
  root: base,
  settings: path.join(base, 'settings.json'),
  credentials: path.join(base, 'credentials.json'),
  chats: path.join(base, 'chats'),
};
