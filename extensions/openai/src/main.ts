// The OpenAI extension: OpenAI's models with an API key.
import { ExtensionError, pipe, serve } from '@diptych/extension';
import { listApiModels, streamResponses } from '@diptych/openai-common/responses.js';
import { toExtensionError } from '@diptych/openai-common/errors.js';

const key = (secrets: Record<string, unknown>) => (typeof secrets.apiKey === 'string' ? secrets.apiKey : undefined);

serve({
  async models({ secrets }) {
    const apiKey = key(secrets);
    if (!apiKey) return [];
    try {
      return await listApiModels(apiKey);
    } catch (err) {
      throw toExtensionError(err, 'OpenAI');
    }
  },
  async chat(c) {
    const apiKey = key(c.secrets);
    if (!apiKey) throw new ExtensionError('No OpenAI API key. Add one with /key openai.', 'no_key');
    await pipe(streamResponses(apiKey, c, c.signal, 'OpenAI'), c);
  },
});
