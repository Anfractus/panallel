// An example extension: a model that answers with what it was told. Copy this
// folder to start your own; extension.json says what your extension is.
import { serve, textWithFiles } from '@diptych/extension';

serve({
  async models() {
    return [{ id: 'echo', label: 'Echo', note: 'says back what you write' }];
  },
  async chat(c) {
    const last = c.messages.at(-1);
    const words = last ? textWithFiles(last) : '';
    if (c.thinking) c.reasoning('Nothing to think about: saying it back.');
    // Words go to the chat as they are written; Diptych shows them as they come.
    for (const word of words.split(/(\s+)/)) {
      if (c.signal.aborted) return;
      c.text(word);
      if (word.trim()) await new Promise((r) => setTimeout(r, 20));
    }
    c.usage({ inputTokens: words.length, outputTokens: words.length });
  },
});
