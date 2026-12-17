// A chat: its messages, the reply being written, and the box to write in.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { formatCost } from '@diptych/protocol/format.js';
import { PROVIDERS } from '@diptych/protocol/providers.js';
import type { Chat, ChatMessage, ProviderStatus, Settings } from '@diptych/protocol/types.js';
import { api } from './api.js';
import { shortCount } from './chats.js';
import { BulbIcon, ChatIcon, ChevronRightIcon, CloseIcon, DownIcon, GlobeIcon, Logo, MicIcon, PlusIcon, QuoteIcon, StopIcon, UpIcon } from './icons.js';
import { Markdown } from './Markdown.js';
import { ModelPicker } from './ModelMenu.js';
import { Bar } from './titlebar.js';

interface Props {
  chat: Chat;
  /** The message the reply is being written into. */
  streamingIndex: number | undefined;
  settings: Settings;
  providers: ProviderStatus[];
  connected: boolean;
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
  onNotice: (text: string, tone: 'info' | 'ok' | 'error') => void;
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

function Message({ m, live, settings }: { m: ChatMessage; live: boolean; settings: Settings }) {
  if (m.role === 'user') {
    const { quote, text } = splitQuote(m.content);
    return (
      <div className="msg user">
        {quote ? (
          <div className="bubble-quote">
            <QuoteIcon size={13} />
            <span>{quote}</span>
          </div>
        ) : null}
        <div className="bubble">{text}</div>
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

export function ChatView({ chat, streamingIndex, settings, providers, connected, onSend, onStop, onNotice }: Props) {
  const [draft, setDraft] = useState('');
  const [quote, setQuote] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  /** Scrolled up, away from the newest message. */
  const [away, setAway] = useState(false);
  const view = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Follow the reply while the view is at the bottom; leave it alone when scrolled up.
  const pinned = useRef(true);
  const streaming = streamingIndex !== undefined;
  const meta = PROVIDERS[settings.provider];
  const configured = providers.find((p) => p.id === settings.provider)?.configured ?? false;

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
    if (!text || streaming) return;
    pinned.current = true;
    setAway(false);
    if (await onSend(quote ? withQuote(quote, text) : text)) {
      setDraft('');
      setQuote(null);
    }
  };

  return (
    <main className="view chat" ref={view}>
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
                {configured
                  ? `Ask ${meta.name} anything, or pick another model below.`
                  : `${meta.label} is not set up yet. ${meta.keyUrl ? 'Add its key in Settings' : 'Sign in from Settings'} to start.`}
              </p>
              {configured ? null : (
                <button type="button" className="primary" onClick={() => api.openSettings('accounts')}>
                  Open Settings
                </button>
              )}
            </div>
          ) : (
            chat.messages.map((m, i) => <Message key={i} m={m} live={i === streamingIndex} settings={settings} />)
          )}
        </div>
      </div>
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
            <textarea
              ref={input}
              rows={1}
              value={draft}
              placeholder={connected ? (quote ? 'Ask about this…' : `Message ${meta.name}…`) : 'Reconnecting to the Diptych service…'}
              aria-label="Message"
              disabled={!connected}
              onChange={(e) => setDraft(e.target.value)}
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
              <Tool label="Add files and photos" soon>
                <PlusIcon size={17} />
              </Tool>
              <ModelPicker settings={settings} providers={providers} onNotice={onNotice} />
              {meta.supportsThinking ? (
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
                <button type="button" className="send" onClick={() => void send()} disabled={!draft.trim() || !connected} title="Send (Enter)" aria-label="Send">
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
