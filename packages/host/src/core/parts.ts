// The chat so far, the way an extension takes it: replies that failed and
// empty messages left out, files in base64.
import type { WireMessage } from '@diptych/protocol';
import type { RequestMessage } from './types.js';

/** Has the message anything to send: words or files? */
const hasBody = (m: RequestMessage): boolean => Boolean(m.content) || Boolean(m.files?.length);

/**
 * The messages to send. For a model that cannot read pictures, each picture in
 * the history becomes a line naming it, so the conversation still makes sense.
 */
export function wireMessages(messages: RequestMessage[], images: boolean): WireMessage[] {
  const out: WireMessage[] = [];
  for (const m of messages) {
    if (m.error || !hasBody(m)) continue;
    let content = m.content;
    let files = m.files ?? [];
    if (!images && files.some((f) => f.kind === 'image')) {
      const named = files
        .filter((f) => f.kind === 'image')
        .map((f) => `(A picture was attached here: ${f.name})`)
        .join('\n');
      content = content ? `${named}\n\n${content}` : named;
      files = files.filter((f) => f.kind !== 'image');
    }
    const msg: WireMessage = { role: m.role, content };
    if (files.length) msg.files = files.map((f) => ({ name: f.name, type: f.type, kind: f.kind, data: f.data.toString('base64') }));
    out.push(msg);
  }
  return out;
}
