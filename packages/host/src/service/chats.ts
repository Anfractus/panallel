import { providerLook, type ChatSnapshot, type ChatSummary, type Events, type UsageRow, type UsageSummary } from '@diptych/protocol';
import { deleteChat, listChats, saveChat, titleFrom } from '../core/store.js';
import { deleteFiles, readFile, requestFiles, saveFiles, type NewFile } from '../core/files.js';
import type { Chat, ChatMessage, ProviderId, StoredSettings, StreamRequest } from '../core/types.js';
import { ProviderError } from '../core/types.js';
import type { Extensions } from '../extensions/registry.js';

/** Chat ids are also file names, so only safe characters are allowed. */
export const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** New text is sent to apps about 12 times a second instead of on every chunk. */
const FLUSH_MS = 80;

interface Active {
  ctrl: AbortController;
  index: number;
  seq: number;
  /** Text not yet sent to apps. */
  text: string;
  reasoning: string;
  done: Promise<void>;
}

export interface ChatDeps {
  emit<E extends keyof Events>(event: E, params: Events[E]): void;
  settings(): StoredSettings;
  extensions: Extensions;
  /** Called when a reply starts or ends. */
  onBusyChange(): void;
  warn(message: string): void;
}

const summary = (c: Chat): ChatSummary => ({ id: c.id, title: c.title, updatedAt: c.updatedAt });

/** A day in this computer's time zone, as YYYY-MM-DD. */
function localDay(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

/**
 * Keeps every chat in memory and writes the replies. A reply keeps going and is
 * saved even if the app that asked for it disconnects.
 */
export class Chats {
  private chats = new Map<string, Chat>();
  private active = new Map<string, Active>();

  constructor(private deps: ChatDeps) {
    for (const c of listChats()) if (CHAT_ID.test(c.id)) this.chats.set(c.id, c);
  }

  get streamingCount(): number {
    return this.active.size;
  }

  streamingIds(): string[] {
    return [...this.active.keys()];
  }

  list(): ChatSummary[] {
    return [...this.chats.values()]
      .filter((c) => c.messages.length > 0)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(summary);
  }

  /** Tokens, replies and costs by day and model. Counts only: no text leaves here. */
  usage(): UsageSummary {
    const rows = new Map<string, UsageRow>();
    for (const chat of this.chats.values()) {
      for (const m of chat.messages) {
        if (m.role !== 'assistant' || !m.provider || !m.usage) continue;
        const at = new Date(m.createdAt);
        if (Number.isNaN(at.getTime())) continue;
        const day = localDay(at);
        const model = typeof m.model === 'string' ? m.model.slice(0, 200) : '';
        const key = `${day}\n${m.provider}\n${model}`;
        let row = rows.get(key);
        if (!row) rows.set(key, (row = { day, provider: m.provider, model, replies: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }));
        row.replies++;
        row.inputTokens += count(m.usage.inputTokens);
        row.outputTokens += count(m.usage.outputTokens);
        row.costUsd += count(m.costUsd);
      }
    }
    const list = [...rows.values()].sort((a, b) => a.day.localeCompare(b.day) || a.model.localeCompare(b.model));
    return { today: localDay(new Date()), rows: list };
  }

  snapshot(id: string): ChatSnapshot {
    const chat = this.chats.get(id);
    if (!chat) throw new ProviderError('That chat no longer exists.', 'not_found');
    const act = this.active.get(id);
    // Send pending text first, so the snapshot matches the last `seq`.
    if (act) this.flush(id, act);
    return { chat, streaming: act ? { index: act.index, seq: act.seq } : undefined };
  }

  /** A file sent with a message in the chat, in base64. */
  attachment(id: string, fileId: string): { type: string; data: string } {
    const meta = this.chats.get(id)?.messages.flatMap((m) => m.attachments ?? []).find((a) => a.id === fileId);
    const data = meta && readFile(id, fileId);
    if (!meta || !data) throw new ProviderError('That file is no longer available.', 'not_found');
    return { type: meta.type, data: data.toString('base64') };
  }

  async send(id: string, text: string, files: NewFile[] = []): Promise<void> {
    const busy = () => {
      if (this.active.has(id)) throw new ProviderError('A reply is still being written in this chat. Stop it or wait for it to finish.', 'busy');
    };
    busy();
    const settings = this.deps.settings();
    const provider: ProviderId = settings.provider;
    const exts = this.deps.extensions;
    if (!provider) throw new ProviderError('Add an AI model in Extensions to start chatting.', 'no_provider');
    const ext = exts.find(provider);
    if (!ext) throw new ProviderError(`${providerLook(provider, []).name} is not installed. Add it in Extensions to keep chatting.`, 'not_installed');
    if (!exts.status(ext).configured) throw new ProviderError(exts.setupHint(ext), 'not_configured');
    if (!settings.model) throw new ProviderError('Choose a model in the model menu first.', 'no_model');
    const model = await exts.modelInfo(provider, settings.model);
    busy();
    if (model?.images === false && files.some((f) => f.meta.kind === 'image')) {
      throw new ProviderError(`${model.label} cannot read pictures. Choose a model that can, or send the message without them.`, 'no_images');
    }
    const now = new Date().toISOString();
    const title = titleFrom(text.trim() ? text : (files[0]?.meta.name ?? ''));
    let chat = this.chats.get(id);
    if (!chat) {
      chat = { id, title, createdAt: now, updatedAt: now, messages: [] };
      this.chats.set(id, chat);
    } else if (!chat.messages.length) chat.title = title;
    saveFiles(id, files);
    const asked: ChatMessage = { role: 'user', content: text, createdAt: now };
    if (files.length) asked.attachments = files.map((f) => f.meta);
    chat.messages.push(asked);
    const reply: ChatMessage = { role: 'assistant', content: '', provider, model: settings.model, createdAt: now };
    chat.messages.push(reply);
    chat.updatedAt = now;
    const index = chat.messages.length - 1;

    const act: Active = { ctrl: new AbortController(), index, seq: 0, text: '', reasoning: '', done: Promise.resolve() };
    this.active.set(id, act);
    this.deps.onBusyChange();
    this.deps.emit('chat.updated', { chat, streaming: { index, seq: 0 } });
    act.done = this.run(chat, reply, act, provider, model?.images !== false, {
      model: settings.model,
      messages: chat.messages.slice(0, index).map((m) => (m.attachments?.length ? { ...m, files: requestFiles(id, m.attachments) } : m)),
      system: settings.systemPrompt || undefined,
      thinking: settings.thinking && (model?.thinking ?? ext.manifest.provider.thinking),
      effort: settings.effort,
    });
  }

  stop(id: string): boolean {
    const act = this.active.get(id);
    act?.ctrl.abort();
    return Boolean(act);
  }

  delete(id: string): void {
    this.active.get(id)?.ctrl.abort();
    this.chats.delete(id);
    deleteChat(id);
    deleteFiles(id);
    this.deps.emit('chat.deleted', { id });
  }

  /** Stops every reply and waits until each one is saved. */
  async stopAll(): Promise<void> {
    const all = [...this.active.values()];
    for (const a of all) a.ctrl.abort();
    await Promise.all(all.map((a) => a.done));
  }

  private flush(id: string, act: Active): void {
    if (!act.text && !act.reasoning) return;
    act.seq++;
    const delta: Events['chat.delta'] = { chatId: id, index: act.index, seq: act.seq };
    if (act.text) delta.content = act.text;
    if (act.reasoning) delta.reasoning = act.reasoning;
    act.text = '';
    act.reasoning = '';
    this.deps.emit('chat.delta', delta);
  }

  private async run(chat: Chat, reply: ChatMessage, act: Active, provider: ProviderId, images: boolean, req: StreamRequest): Promise<void> {
    const timer = setInterval(() => this.flush(chat.id, act), FLUSH_MS);
    try {
      const events = this.deps.extensions.stream(provider, req, images, act.ctrl.signal);
      for await (const ev of events) {
        if (ev.type === 'text') {
          reply.content += ev.text;
          act.text += ev.text;
        } else if (ev.type === 'reasoning') {
          reply.reasoning = (reply.reasoning ?? '') + ev.text;
          act.reasoning += ev.text;
        } else if (ev.type === 'usage') {
          reply.usage = ev.usage;
          reply.costUsd = ev.costUsd;
          if (ev.model) reply.model = ev.model;
        }
      }
      // An extension may end a stopped reply quietly instead of failing.
      if (act.ctrl.signal.aborted) reply.error = 'Stopped.';
    } catch (err) {
      const e = err as ProviderError;
      reply.error = e.code === 'aborted' || act.ctrl.signal.aborted ? 'Stopped.' : e.message;
    } finally {
      clearInterval(timer);
      this.flush(chat.id, act);
      this.active.delete(chat.id);
      // Skip saving if the chat was deleted while the reply was being written.
      if (this.chats.get(chat.id) === chat) {
        chat.updatedAt = new Date().toISOString();
        try {
          saveChat(chat);
        } catch (err) {
          this.deps.warn(`Could not save the chat "${chat.title}": ${(err as Error).message}`);
        }
        this.deps.emit('chat.updated', { chat });
      }
      this.deps.onBusyChange();
    }
  }
}
