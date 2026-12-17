// Keeping the chats on screen in step with the service's events.
import type { Events } from '@diptych/protocol/rpc.js';
import type { Chat, ChatSummary } from '@diptych/protocol/types.js';

/** Ids for new chats; the service creates the chat when the first message arrives. */
export function newChatId(): string {
  return `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

export function draftChat(): Chat {
  const now = new Date().toISOString();
  return { id: newChatId(), title: 'New chat', createdAt: now, updatedAt: now, messages: [] };
}

/** The list with this chat in it, newest first. A chat with no messages is not listed. */
export function withChat(list: ChatSummary[], chat: Chat): ChatSummary[] {
  if (!chat.messages.length) return list;
  const s: ChatSummary = { id: chat.id, title: chat.title, updatedAt: chat.updatedAt };
  return [s, ...list.filter((c) => c.id !== chat.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** More of the reply being written. */
export function applyDelta(c: Chat, d: Events['chat.delta']): Chat {
  const m = c.messages[d.index];
  if (!m) return c;
  const messages = c.messages.slice();
  messages[d.index] = {
    ...m,
    content: m.content + (d.content ?? ''),
    reasoning: d.reasoning ? (m.reasoning ?? '') + d.reasoning : m.reasoning,
  };
  return { ...c, messages };
}

/** 1234 → "1.2k". */
export function shortCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 100000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n / 1000)}k`;
}
