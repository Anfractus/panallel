// The DeepSeek extension: DeepSeek's models with an API key, billed per token.
import { pipe, serve } from '@diptych/extension';
import { listDeepSeekModels, streamDeepSeek } from './deepseek.js';

const key = (secrets: Record<string, unknown>) => (typeof secrets.apiKey === 'string' ? secrets.apiKey : undefined);

serve({
  models: ({ secrets }) => listDeepSeekModels(key(secrets)),
  chat: (c) => pipe(streamDeepSeek(key(c.secrets), c, c.signal), c),
});
