// A chat: its messages, the reply being written, and the box to write in.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatCost } from '@diptych/protocol/format.js';
import { PROVIDERS, PROVIDER_ORDER } from '@diptych/protocol/providers.js';
import type { Chat, ChatMessage, ModelInfo, ProviderId, ProviderStatus, Settings } from '@diptych/protocol/types.js';
import { api } from './api.js';
import { shortCount } from './chats.js';
import { Markdown } from './Markdown.js';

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

function Meta({ m, settings }: { m: ChatMessage; settings: Settings }) {
  const parts: string[] = [];
  if (m.model) parts.push(m.model);
  if (m.usage) parts.push(`${shortCount(m.usage.inputTokens)} in · ${shortCount(m.usage.outputTokens)} out`);
  const cost = formatCost(m.costUsd, settings.currency);
  if (cost) parts.push(cost);
  return parts.length ? <div className="meta">{parts.join(' · ')}</div> : null;
}

function Message({ m, live, settings }: { m: ChatMessage; live: boolean; settings: Settings }) {
  if (m.role === 'user') {
    return (
      <div className="msg user">
        <div className="bubble">{m.content}</div>
      </div>
    );
  }
  const thinking = live && !m.content;
  return (
    <div className="msg assistant">
      {m.reasoning ? (
        <details className="thinking" open={thinking}>
          <summary>{thinking ? 'Thinking…' : 'Thought it through'}</summary>
          <div className="thinking-text">{m.reasoning}</div>
        </details>
      ) : null}
      {m.content ? <Markdown text={m.content} /> : null}
      {live && !m.content && !m.reasoning ? <div className="typing" aria-label="Writing">
          <span />
          <span />
          <span />
        </div> : null}
      {m.error ? <div className="msg-error">{m.error}</div> : null}
      {!live ? <Meta m={m} settings={settings} /> : null}
    </div>
  );
}

interface PickerGroup {
  provider: ProviderId;
  hint?: string;
  /** Not set up: the settings window is where that happens. */
  setup?: boolean;
  models: ModelInfo[];
}

/** Which model answers: every set-up provider's models, read when opened. */
function ModelPicker({ settings, providers, onNotice }: Pick<Props, 'settings' | 'providers' | 'onNotice'>) {
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<PickerGroup[] | null>(null);
  /** Model names by provider and id, for the button. */
  const [labels, setLabels] = useState<Record<string, string>>({});
  const boxRef = useRef<HTMLDivElement>(null);
  const configured = providers.find((p) => p.id === settings.provider)?.configured ?? false;

  const remember = (models: ModelInfo[]) =>
    setLabels((old) => {
      const next = { ...old };
      for (const m of models) next[`${m.provider}/${m.id}`] = m.label;
      return next;
    });

  // The current model's name, for the button.
  useEffect(() => {
    if (!configured || labels[`${settings.provider}/${settings.model}`]) return;
    let live = true;
    api.chat.call('models.list', { provider: settings.provider }).then(
      (models) => live && remember(models),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured, settings.provider, settings.model]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setGroups(null);
    void (async () => {
      const out: PickerGroup[] = [];
      for (const id of PROVIDER_ORDER) {
        const meta = PROVIDERS[id];
        if (!providers.find((p) => p.id === id)?.configured) {
          out.push({ provider: id, hint: meta.keyUrl ? 'Not set up yet. Add a key in Settings.' : 'Not set up yet. Sign in from Settings.', setup: true, models: [] });
          continue;
        }
        try {
          const models = await api.chat.call('models.list', { provider: id });
          remember(models);
          out.push({ provider: id, hint: models.length ? undefined : 'No models found', models });
        } catch (err) {
          out.push({ provider: id, hint: (err as Error).message, models: [] });
        }
      }
      if (live) setGroups(out);
    })();
    const away = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      live = false;
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open, providers]);

  const choose = (m: ModelInfo) => {
    setOpen(false);
    api.chat.call('settings.set', { patch: { provider: m.provider, model: m.id } }).catch((err: Error) => onNotice(`Could not save the settings: ${err.message}`, 'error'));
  };
  const toggleThinking = () => {
    api.chat.call('settings.set', { patch: { thinking: !settings.thinking } }).catch((err: Error) => onNotice(`Could not save the settings: ${err.message}`, 'error'));
  };

  const meta = PROVIDERS[settings.provider];
  return (
    <div className="picker" ref={boxRef}>
      {meta.supportsThinking ? (
        <button type="button" className={`chip${settings.thinking ? ' on' : ''}`} onClick={toggleThinking} title="Let the model think before it answers">
          Thinking {settings.thinking ? 'on' : 'off'}
        </button>
      ) : null}
      <button type="button" className="chip model" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="provider">{meta.label}</span>
        <span className="sep">·</span>
        <span>{labels[`${settings.provider}/${settings.model}`] ?? settings.model}</span>
        <span className="caret">▾</span>
      </button>
      {open ? (
        <div className="menu" role="listbox">
          {!groups ? <div className="menu-note">Loading models…</div> : null}
          {groups?.map((g) => (
            <div key={g.provider} className="menu-group">
              <div className="menu-head">{PROVIDERS[g.provider].label}</div>
              {g.hint ? (
                <div className="menu-note">
                  {g.hint}
                  {g.setup ? (
                    <button
                      type="button"
                      className="menu-link"
                      onClick={() => {
                        setOpen(false);
                        api.openSettings();
                      }}
                    >
                      Open Settings
                    </button>
                  ) : null}
                </div>
              ) : null}
              {g.models.map((m) => {
                const current = m.provider === settings.provider && m.id === settings.model;
                return (
                  <button type="button" key={m.id} role="option" aria-selected={current} className={`menu-item${current ? ' current' : ''}`} onClick={() => choose(m)}>
                    <span className="menu-label">{m.label}</span>
                    {m.note ? <span className="menu-hint">{m.note}</span> : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ChatView({ chat, streamingIndex, settings, providers, connected, onSend, onStop, onNotice }: Props) {
  const [draft, setDraft] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Follow the reply while the view is at the bottom; leave it alone when scrolled up.
  const pinned = useRef(true);
  const streaming = streamingIndex !== undefined;
  const configured = providers.find((p) => p.id === settings.provider)?.configured ?? false;

  useEffect(() => {
    pinned.current = true;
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

  const send = async () => {
    const text = draft.trim();
    if (!text || streaming) return;
    pinned.current = true;
    if (await onSend(text)) setDraft('');
  };

  return (
    <main className="view chat">
      <header className="bar">
        <h1 className="title">{chat.messages.length ? chat.title : 'New chat'}</h1>
        <ModelPicker settings={settings} providers={providers} onNotice={onNotice} />
      </header>
      <div
        className="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        <div className="column">
          {chat.messages.length === 0 ? (
            <div className="empty">
              <div className="empty-mark">◧</div>
              <h2>Start a chat</h2>
              <p>
                {configured
                  ? `${PROVIDERS[settings.provider].label} answers with ${settings.model}. Pick another model at the top.`
                  : `${PROVIDERS[settings.provider].label} is not set up yet. ${PROVIDERS[settings.provider].keyUrl ? 'Add its key in Settings' : 'Sign in from Settings'} to start.`}
              </p>
              {configured ? null : (
                <button type="button" className="primary" onClick={() => api.openSettings()}>
                  Open Settings
                </button>
              )}
            </div>
          ) : (
            chat.messages.map((m, i) => <Message key={i} m={m} live={i === streamingIndex} settings={settings} />)
          )}
        </div>
      </div>
      <footer className="composer">
        <div className="column">
          <div className={`box${connected ? '' : ' off'}`}>
            <textarea
              ref={input}
              rows={1}
              value={draft}
              placeholder={connected ? `Message ${PROVIDERS[settings.provider].label}…` : 'Reconnecting to the Diptych service…'}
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
            {streaming ? (
              <button type="button" className="send stop" onClick={onStop} title="Stop the reply (Esc)">
                Stop
              </button>
            ) : (
              <button type="button" className="send" onClick={() => void send()} disabled={!draft.trim() || !connected} title="Send (Enter)">
                Send
              </button>
            )}
          </div>
          <div className="hint">Enter sends · Shift+Enter starts a new line{streaming ? ' · Esc stops the reply' : ''}</div>
        </div>
      </footer>
    </main>
  );
}
