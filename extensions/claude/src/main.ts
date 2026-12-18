// The Claude extension: Claude's models with an API key from the Claude Console,
// billed per token. Only API keys: no Claude.ai sign-in.
import { pipe, serve } from '@diptych/extension';
import { listClaudeModels, streamClaude } from './claude.js';

const key = (secrets: Record<string, unknown>) => (typeof secrets.apiKey === 'string' ? secrets.apiKey : undefined);

serve({
  models: ({ secrets }) => listClaudeModels(key(secrets)),
  chat: (c) => pipe(streamClaude(key(c.secrets), c, c.signal), c),
});
