// A message's files, the way models take them: text files as text ahead of
// the words, pictures as pictures for models that read them.
import type { RequestFile, RequestMessage } from '../core/types.js';

/** Each text file between file tags, then the message's own words. */
export function textWithFiles(m: RequestMessage): string {
  const docs = (m.files ?? [])
    .filter((f) => f.kind === 'text')
    .map((f) => `<file name="${f.name.replace(/"/g, "'")}">\n${f.data.toString('utf8')}\n</file>`);
  return docs.length ? `${docs.join('\n\n')}\n\n${m.content}`.trimEnd() : m.content;
}

export const imagesOf = (m: RequestMessage): RequestFile[] => (m.files ?? []).filter((f) => f.kind === 'image');

export const dataUrl = (f: RequestFile): string => `data:${f.type};base64,${f.data.toString('base64')}`;

/** Has the message anything to send: words or files? */
export const hasBody = (m: RequestMessage): boolean => Boolean(m.content) || Boolean(m.files?.length);

/**
 * For a model that cannot read pictures: each picture in the history becomes a
 * line naming it, so the conversation still makes sense.
 */
export function withoutImages(messages: RequestMessage[]): RequestMessage[] {
  return messages.map((m) => {
    const images = imagesOf(m);
    if (!images.length) return m;
    const named = images.map((f) => `(A picture was attached here: ${f.name})`).join('\n');
    return { ...m, content: m.content ? `${named}\n\n${m.content}` : named, files: m.files?.filter((f) => f.kind !== 'image') };
  });
}
