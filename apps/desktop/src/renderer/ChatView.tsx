// A chat: its messages, the reply being written, and the box to write in.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { formatCost } from '@diptych/protocol/format.js';
import { providerLook } from '@diptych/protocol/extension.js';
import { ATTACH_LIMITS, formatBytes, isImageType } from '@diptych/protocol/attachments.js';
import type { Attachment, AttachmentInput, Chat, ChatMessage, ExtensionInfo, Settings } from '@diptych/protocol/types.js';
import { api } from './api.js';
import { shortCount } from './chats.js';
import { BulbIcon, ChatIcon, ChevronRightIcon, CloseIcon, DownIcon, DropIcon, FileIcon, GlobeIcon, Logo, MicIcon, PlusIcon, QuoteIcon, StopIcon, UpIcon } from './icons.js';
import { Markdown } from './Markdown.js';
import { ModelPicker } from './ModelMenu.js';
import { Bar } from './titlebar.js';

interface Props {
  chat: Chat;
  /** The message the reply is being written into. */
  streamingIndex: number | undefined;
  settings: Settings;
  extensions: ExtensionInfo[];
  connected: boolean;
  onSend: (text: string, attachments?: AttachmentInput[]) => Promise<boolean>;
  onStop: () => void;
  onNotice: (text: string, tone: 'info' | 'ok' | 'error') => void;
}

/** A file waiting in the box to be sent. */
interface Draft {
  key: number;
  name: string;
  type: string;
  size: number;
  kind: 'image' | 'text';
  /** The bytes, in base64. */
  data: string;
  /** A picture's preview. */
  url?: string;
}

let draftKey = 0;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** A file as a draft, or why it cannot be sent. The service checks it again. */
async function readDraft(file: File): Promise<Draft | string> {
  const image = isImageType(file.type);
  if (!image && file.type.startsWith('image/')) return `${file.name}: only PNG, JPEG, WebP and GIF pictures can be sent.`;
  const max = image ? ATTACH_LIMITS.imageBytes : ATTACH_LIMITS.textBytes;
  if (file.size > max) return `${file.name} is larger than ${formatBytes(max)}.`;
  const buf = await file.arrayBuffer();
  if (!image) {
    let text = '\0';
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      // not text
    }
    if (text.includes('\0')) return `${file.name} is not a picture or a text file.`;
  }
  return {
    key: ++draftKey,
    name: file.name,
    type: image ? file.type : file.type || 'text/plain',
    size: file.size,
    kind: image ? 'image' : 'text',
    data: toBase64(buf),
    url: image ? URL.createObjectURL(file) : undefined,
  };
}

/** Pictures of sent messages, read from the service once each. */
const pictures = new Map<string, Promise<string>>();

function pictureUrl(chatId: string, id: string): Promise<string> {
  const key = `${chatId}/${id}`;
  let url = pictures.get(key);
  if (!url) {
    url = api.chat.call('chat.attachment', { chatId, id }).then(({ type, data }) => {
      const bin = atob(data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type }));
    });
    url.catch(() => pictures.delete(key));
    pictures.set(key, url);
  }
  return url;
}

function SentPicture({ chatId, a }: { chatId: string; a: Attachment }) {
  const [url, setUrl] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let live = true;
    pictureUrl(chatId, a.id).then(
      (u) => live && setUrl(u),
      () => live && setGone(true),
    );
    return () => {
      live = false;
    };
  }, [chatId, a.id]);
  if (gone) return <FileChip name={a.name} size={a.size} note="no longer available" />;
  return <div className="sent-picture">{url ? <img src={url} alt={a.name} title={a.name} /> : null}</div>;
}

function FileChip({ name, size, note, onRemove }: { name: string; size: number; note?: string; onRemove?: () => void }) {
  return (
    <div className="file-chip" title={name}>
      <span className="file-chip-icon">
        <FileIcon size={15} />
      </span>
      <span className="file-chip-text">
        <span className="file-chip-name">{name}</span>
        <span className="file-chip-size">{note ?? formatBytes(size)}</span>
      </span>
      {onRemove ? (
        <button type="button" className="draft-x" onClick={onRemove} aria-label={`Remove ${name}`} title="Remove">
          <CloseIcon size={12} />
        </button>
      ) : null}
    </div>
  );
}

/** The longest piece of a reply that can be quoted. */
const QUOTE_MAX = 4000;

/** A quoted piece of a reply, ahead of the question about it, as markdown. */
export function withQuote(quote: string, text: string): string {
  const lines = quote.split(/\r?\n/).map((line) => (line.trim() ? `> ${line}` : '>'));
  return `${lines.join('\n')}\n\n${text}`;
}

/** A message that starts with a quote: the quote and the rest. */
function splitQuote(content: string): { quote?: string; text: string } {
  const match = /^((?:>[^\n]*(?:\n|$))+)\n*([\s\S]*)$/.exec(content);
  if (!match) return { text: content };
  const quote = match[1]
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => line.replace(/^> ?/, ''))
    .join('\n');
  return { quote, text: match[2] };
}

function Meta({ m, settings }: { m: ChatMessage; settings: Settings }) {
  const parts: string[] = [];
  if (m.model) parts.push(m.model);
  if (m.usage) parts.push(`${shortCount(m.usage.inputTokens)} in · ${shortCount(m.usage.outputTokens)} out`);
  const cost = formatCost(m.costUsd, settings.currency);
  if (cost) parts.push(cost);
  return parts.length ? <div className="meta">{parts.join(' · ')}</div> : null;
}

/** What the model is doing, with a turning ring and a shine running over the words. */
function Working({ text }: { text: string }) {
  return (
    <span className="working" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="shimmer">{text}</span>
    </span>
  );
}

function Message({ chatId, m, live, settings }: { chatId: string; m: ChatMessage; live: boolean; settings: Settings }) {
  if (m.role === 'user') {
    const { quote, text } = splitQuote(m.content);
    return (
      <div className="msg user">
        {m.attachments?.length ? (
          <div className="msg-files">
            {m.attachments.map((a) => (a.kind === 'image' ? <SentPicture key={a.id} chatId={chatId} a={a} /> : <FileChip key={a.id} name={a.name} size={a.size} />))}
          </div>
        ) : null}
        {quote ? (
          <div className="bubble-quote">
            <QuoteIcon size={13} />
            <span>{quote}</span>
          </div>
        ) : null}
        {text ? <div className="bubble">{text}</div> : null}
      </div>
    );
  }
  const thinking = live && !m.content;
  return (
    <div className="msg assistant">
      {m.reasoning ? (
        <details className="thinking">
          <summary>
            {thinking ? <Working text="Thinking…" /> : <span>Thought</span>}
            <ChevronRightIcon size={13} className="chev" />
          </summary>
          <div className="thinking-text">{m.reasoning}</div>
        </details>
      ) : null}
      {m.content ? (
        <div className="reply" data-reply>
          <Markdown text={m.content} />
        </div>
      ) : null}
      {live && (m.content || !m.reasoning) ? (
        <div className="msg-status">
          <Working text={m.content ? 'Writing…' : 'Thinking…'} />
        </div>
      ) : null}
      {m.error ? <div className="msg-error">{m.error}</div> : null}
      {!live ? <Meta m={m} settings={settings} /> : null}
    </div>
  );
}

/** A button in the message box's row, with its name above it on hover. */
function Tool({ label, soon, on, onClick, children, kbd }: { label: string; soon?: boolean; on?: boolean; onClick?: () => void; children: ReactNode; kbd?: string }) {
  return (
    <button
      type="button"
      className={`tool${soon ? ' soon' : ''}${on ? ' on' : ''}`}
      aria-label={soon ? `${label}, coming soon` : label}
      aria-disabled={soon || undefined}
      aria-pressed={on === undefined ? undefined : on}
      onClick={soon ? undefined : onClick}
    >
      {children}
      <span className="tool-tip" role="tooltip">
        {label}
        {soon ? <span className="act-soon">Coming soon</span> : null}
        {kbd ? <kbd>{kbd}</kbd> : null}
      </span>
    </button>
  );
}

/** Where a selected piece of a reply is, for its Reply button. */
interface Picked {
  text: string;
  x: number;
  y: number;
}

export function ChatView({ chat, streamingIndex, settings, extensions, connected, onSend, onStop, onNotice }: Props) {
  const [draft, setDraft] = useState('');
  const [quote, setQuote] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  /** Files are being dragged over the chat. */
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  /** Scrolled up, away from the newest message. */
  const [away, setAway] = useState(false);
  const view = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Follow the reply while the view is at the bottom; leave it alone when scrolled up.
  const pinned = useRef(true);
  const streaming = streamingIndex !== undefined;
  const cur = extensions.find((e) => e.id === settings.provider);
  const look = settings.provider ? providerLook(settings.provider, extensions) : undefined;
  const configured = cur?.status.configured ?? false;
  /** Why chatting cannot start yet, and whether the settings can fix it. */
  const blocked = configured
    ? null
    : cur
      ? { text: `${cur.name} is not set up yet. ${cur.auth.type === 'apiKey' ? 'Add its key in Settings to start.' : cur.auth.type === 'signin' ? 'Sign in from Settings to start.' : (cur.status.detail ?? '')}`, settings: cur.auth.type !== 'none' }
      : look
        ? { text: `${look.name} is not installed. Add it in Extensions to keep chatting.`, settings: false }
        : extensions.length
          ? { text: 'Pick a model below to start.', settings: false }
          : { text: 'No AI models yet. Diptych comes without any: add the ones you want as extensions.', settings: false };

  useEffect(() => {
    pinned.current = true;
    setAway(false);
    setQuote(null);
    setPicked(null);
    input.current?.focus();
  }, [chat.id]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [chat]);

  // The box grows with what is written, up to a point.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [draft]);

  // A selection inside a reply gets a Reply button above it.
  const pick = useCallback(() => {
    const sel = window.getSelection();
    const box = view.current;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !box) return setPicked(null);
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const reply = (node instanceof Element ? node : node.parentElement)?.closest('[data-reply]');
    const text = sel.toString().trim();
    if (!reply || !scroller.current?.contains(reply) || !text) return setPicked(null);
    const rect = range.getBoundingClientRect();
    const at = box.getBoundingClientRect();
    setPicked({ text: text.slice(0, QUOTE_MAX), x: rect.left + rect.width / 2 - at.left, y: Math.max(rect.top - at.top, 46) });
  }, []);

  useEffect(() => {
    const gone = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) setPicked(null);
    };
    document.addEventListener('selectionchange', gone);
    return () => document.removeEventListener('selectionchange', gone);
  }, []);

  // Previews are let go with the view.
  const draftsNow = useRef(drafts);
  draftsNow.current = drafts;
  useEffect(() => () => draftsNow.current.forEach((d) => d.url && URL.revokeObjectURL(d.url)), []);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    const room = ATTACH_LIMITS.files - draftsNow.current.length;
    if (files.length > room) onNotice(`A message can carry up to ${ATTACH_LIMITS.files} files.`, 'error');
    const added: Draft[] = [];
    let total = draftsNow.current.reduce((n, d) => n + d.size, 0);
    for (const file of files.slice(0, Math.max(0, room))) {
      const d = await readDraft(file);
      if (typeof d === 'string') {
        onNotice(d, 'error');
        continue;
      }
      if (total + d.size > ATTACH_LIMITS.totalBytes) {
        if (d.url) URL.revokeObjectURL(d.url);
        onNotice(`The files come to more than ${formatBytes(ATTACH_LIMITS.totalBytes)} together.`, 'error');
        break;
      }
      total += d.size;
      added.push(d);
    }
    if (added.length) setDrafts((old) => [...old, ...added]);
    input.current?.focus();
  };

  const removeDraft = (key: number) =>
    setDrafts((old) => {
      const d = old.find((x) => x.key === key);
      if (d?.url) URL.revokeObjectURL(d.url);
      return old.filter((x) => x.key !== key);
    });

  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

  const toBottom = () => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = true;
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const reply = () => {
    if (!picked) return;
    setQuote(picked.text);
    setPicked(null);
    window.getSelection()?.removeAllRanges();
    input.current?.focus();
  };

  const toggleThinking = () => {
    api.chat.call('settings.set', { patch: { thinking: !settings.thinking } }).catch((err: Error) => onNotice(`Could not save the settings: ${err.message}`, 'error'));
  };

  const send = async () => {
    const text = draft.trim();
    if ((!text && !drafts.length) || streaming) return;
    pinned.current = true;
    setAway(false);
    const files = drafts.map(({ name, type, data }) => ({ name, type, data }));
    if (await onSend(quote ? withQuote(quote, text).trimEnd() : text, files)) {
      setDraft('');
      setQuote(null);
      drafts.forEach((d) => d.url && URL.revokeObjectURL(d.url));
      setDrafts([]);
    }
  };

  return (
    <main
      className="view chat"
      ref={view}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current++;
        setDropping(true);
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDropping(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDropping(false);
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      <Bar>
        <div className="crumbs">
          <ChatIcon className="crumb-icon" />
          <span className="crumb">Chats</span>
          <span className="slash">/</span>
          <h1 className="title">{chat.messages.length ? chat.title : 'New chat'}</h1>
        </div>
      </Bar>
      <div
        className="messages"
        ref={scroller}
        onMouseUp={() => requestAnimationFrame(pick)}
        onKeyUp={(e) => e.shiftKey && pick()}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          setAway(!pinned.current);
          setPicked(null);
        }}
      >
        <div className="column">
          {chat.messages.length === 0 ? (
            <div className="empty">
              <div className="logo-tile">
                <Logo size={30} />
              </div>
              <h2>Start a chat</h2>
              <p>
                {blocked ? blocked.text : `Ask ${look?.name ?? 'a model'} anything, or pick another model below.`}
              </p>
              {!blocked?.settings ? null : (
                <button type="button" className="primary" onClick={() => api.openSettings('accounts')}>
                  Open Settings
                </button>
              )}
            </div>
          ) : (
            chat.messages.map((m, i) => <Message key={i} chatId={chat.id} m={m} live={i === streamingIndex} settings={settings} />)
          )}
        </div>
      </div>
      {dropping ? (
        <div className="drop-zone" aria-hidden="true">
          <span className="drop-tile">
            <DropIcon size={22} />
          </span>
          <strong>Drop files here</strong>
          <span>PNG, JPEG, WebP or GIF pictures and text files, up to {ATTACH_LIMITS.files} at a time</span>
        </div>
      ) : null}
      {picked ? (
        <button
          type="button"
          className="reply-pick"
          style={{ left: picked.x, top: picked.y }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={reply}
        >
          <QuoteIcon size={14} />
          Reply
        </button>
      ) : null}
      <footer className="composer">
        <div className="column">
          {away ? (
            <button type="button" className="to-bottom" onClick={toBottom} aria-label="Go to the newest message" title="Go to the newest message">
              <DownIcon size={16} />
            </button>
          ) : null}
          <div className={`box${connected ? '' : ' off'}`}>
            {quote ? (
              <div className="quote">
                <QuoteIcon size={14} />
                <span className="quote-text">{quote}</span>
                <button type="button" className="quote-x" onClick={() => setQuote(null)} aria-label="Remove the quote" title="Remove the quote">
                  <CloseIcon size={13} />
                </button>
              </div>
            ) : null}
            {drafts.length ? (
              <div className="drafts">
                {drafts.map((d) =>
                  d.kind === 'image' ? (
                    <div className="draft-picture" key={d.key} title={d.name}>
                      <img src={d.url} alt={d.name} />
                      <button type="button" className="draft-x" onClick={() => removeDraft(d.key)} aria-label={`Remove ${d.name}`} title="Remove">
                        <CloseIcon size={12} />
                      </button>
                    </div>
                  ) : (
                    <FileChip key={d.key} name={d.name} size={d.size} onRemove={() => removeDraft(d.key)} />
                  ),
                )}
              </div>
            ) : null}
            <textarea
              ref={input}
              rows={1}
              value={draft}
              placeholder={connected ? (quote ? 'Ask about this…' : `Message ${look?.name ?? 'a model'}…`) : 'Reconnecting to the Diptych service…'}
              aria-label="Message"
              disabled={!connected}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                const files = [...e.clipboardData.files];
                // A copied picture is added; text that comes with one is pasted as text.
                if (!files.length || e.clipboardData.getData('text/plain')) return;
                e.preventDefault();
                void addFiles(files);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                } else if (e.key === 'Escape' && streaming) {
                  e.preventDefault();
                  onStop();
                }
              }}
            />
            <div className="box-row">
              <Tool label="Add pictures and text files" onClick={() => picker.current?.click()}>
                <PlusIcon size={17} />
              </Tool>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                aria-label="Add files"
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = '';
                  void addFiles(files);
                }}
              />
              <ModelPicker settings={settings} extensions={extensions} onNotice={onNotice} />
              {cur?.thinking ? (
                <Tool label={settings.thinking ? 'Thinking is on' : 'Thinking is off'} on={settings.thinking} onClick={toggleThinking}>
                  <BulbIcon size={16} />
                </Tool>
              ) : null}
              <Tool label="Search the web" soon>
                <GlobeIcon size={16} />
              </Tool>
              <span className="box-gap" />
              <Tool label="Voice" soon>
                <MicIcon size={16} />
              </Tool>
              {streaming ? (
                <button type="button" className="send stop" onClick={onStop} title="Stop the reply (Esc)" aria-label="Stop">
                  <StopIcon size={14} />
                </button>
              ) : (
                <button type="button" className="send" onClick={() => void send()} disabled={(!draft.trim() && !drafts.length) || !connected} title="Send (Enter)" aria-label="Send">
                  <UpIcon size={16} />
                </button>
              )}
            </div>
          </div>
          <div className="hint">Models can make mistakes. Check the answers that matter.</div>
        </div>
      </footer>
    </main>
  );
}
