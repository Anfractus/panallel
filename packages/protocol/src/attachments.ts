// Files sent with a message: what may be sent, and how big.

/** Pictures the models read. Anything else is sent as text, if it is text. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export const ATTACH_LIMITS = {
  /** Files in one message. */
  files: 8,
  /** One picture. */
  imageBytes: 5 * 1024 * 1024,
  /** One text file. */
  textBytes: 512 * 1024,
  /** Everything in one message. */
  totalBytes: 10 * 1024 * 1024,
} as const;

/** Names a file among a chat's files. */
export const ATTACHMENT_ID = /^[a-f0-9]{16}$/;

export const isImageType = (type: string): boolean => (IMAGE_TYPES as readonly string[]).includes(type);

/** A size for people: 820 B, 14 KB, 2.4 MB. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
