// The settings window: keys, ChatGPT sign-in and preferences. It shows
// nothing from chats, terminals or machines. A key typed here goes to the
// main process once and is never shown again, here or anywhere.
import { useEffect, useRef, useState } from 'react';
import { PROVIDERS } from '@diptych/protocol/providers.js';
import type { Effort, ProviderStatus } from '@diptych/protocol/types.js';
import type { AccountsState, KeyProvider } from '../shared/api.js';
import { Logo } from './icons.js';
import { settingsApi as api } from './settings-api.js';
import { useTheme } from './theme.js';

type Tone = 'ok' | 'error' | 'info';
interface Note {
  text: string;
  tone: Tone;
}

function Status({ note }: { note: Note | null }) {
  if (!note) return null;
  return (
    <p className={`set-note ${note.tone}`} role="status">
      {note.text}
    </p>
  );
}

function Pill({ on, children }: { on: boolean; children: string }) {
  return <span className={`pill${on ? ' on' : ''}`}>{children}</span>;
}

function KeyAccount({ provider, status, blurb }: { provider: KeyProvider; status: ProviderStatus | undefined; blurb: string }) {
  const meta = PROVIDERS[provider];
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const configured = Boolean(status?.configured);

  const save = async () => {
    const value = input.current?.value ?? '';
    setBusy(true);
    try {
      const text = await api.setKey(provider, value);
      // The key leaves the page: nothing keeps it after this.
      if (input.current) input.current.value = '';
      setEditing(false);
      setNote({ text, tone: 'ok' });
    } catch (err) {
      setNote({ text: `The key was not saved: ${(err as Error).message}`, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="account" aria-label={meta.label}>
      <div className="account-head">
        <h3>{provider === 'openai' ? 'OpenAI' : meta.label}</h3>
        <Pill on={configured}>{configured ? 'Key saved' : 'No key'}</Pill>
      </div>
      <p className="account-text">
        {blurb}{' '}
        {meta.keyUrl ? (
          <>
            Get a key at{' '}
            <a
              href={meta.keyUrl}
              onClick={(e) => {
                e.preventDefault();
                api.openLink(meta.keyUrl!);
              }}
            >
              {new URL(meta.keyUrl).host}
            </a>
            .
          </>
        ) : null}
      </p>
      {editing ? (
        <form
          className="key-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input
            ref={input}
            type="password"
            className="field"
            placeholder={`Paste your ${provider === 'openai' ? 'OpenAI' : meta.label} key`}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            disabled={busy}
            aria-label={`${meta.label} key`}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
            }}
          />
          <button type="submit" className="primary" disabled={busy}>
            Save
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="account-actions">
          <button
            type="button"
            className={configured ? 'secondary' : 'primary'}
            onClick={() => {
              setNote(null);
              setEditing(true);
            }}
          >
            {configured ? 'Replace key' : 'Add key'}
          </button>
        </div>
      )}
      <Status note={note} />
    </section>
  );
}

function ChatGptAccount({ status, signingIn }: { status: ProviderStatus | undefined; signingIn: boolean }) {
  const [note, setNote] = useState<Note | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const signedIn = Boolean(status?.configured);

  const signIn = async () => {
    setNote({ text: 'Finish signing in in your browser. This window waits for it.', tone: 'info' });
    try {
      const r = await api.signIn();
      setNote({ text: r.message, tone: r.ok ? 'ok' : 'error' });
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'error' });
    }
  };

  const signOut = async () => {
    setConfirming(false);
    setBusy(true);
    try {
      setNote({ text: await api.signOut(), tone: 'ok' });
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  let text = 'Use your ChatGPT Plus or Pro plan. You sign in in your browser; the app never sees your password.';
  if (signedIn) text = `Signed in${status?.email ? ` as ${status.email}` : ''}. ${status?.planUsage ? 'Plan usage is on.' : 'Plan usage was not allowed: sign in again and allow it.'}`;

  return (
    <section className="account" aria-label="ChatGPT">
      <div className="account-head">
        <h3>ChatGPT</h3>
        <Pill on={signedIn}>{signingIn ? 'Signing in…' : signedIn ? 'Signed in' : 'Not connected'}</Pill>
      </div>
      <p className="account-text">{text}</p>
      <div className="account-actions">
        {signingIn ? (
          <>
            <span className="signin-wait">Waiting for the browser…</span>
            <button type="button" className="secondary" onClick={() => void api.cancelSignIn().catch((err: Error) => setNote({ text: err.message, tone: 'error' }))}>
              Cancel
            </button>
          </>
        ) : signedIn ? (
          <>
            <button type="button" className="secondary" onClick={() => void signIn()} disabled={busy}>
              Sign in again
            </button>
            <button type="button" className={confirming ? 'danger' : 'secondary'} disabled={busy} onClick={() => (confirming ? void signOut() : setConfirming(true))} onBlur={() => setConfirming(false)}>
              {confirming ? 'Sign out?' : 'Sign out'}
            </button>
          </>
        ) : (
          <button type="button" className="primary" onClick={() => void signIn()}>
            Sign in with ChatGPT
          </button>
        )}
      </div>
      <Status note={note} />
    </section>
  );
}

const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'high', label: 'High' },
  { value: 'max', label: 'Max' },
];

function Preferences({ state }: { state: AccountsState }) {
  const s = state.settings;
  const [prompt, setPrompt] = useState(s.systemPrompt);
  const [promptNote, setPromptNote] = useState<Note | null>(null);
  const [code, setCode] = useState(s.currency?.code ?? '');
  const [rate, setRate] = useState(s.currency ? String(s.currency.rate) : '');
  const [moneyNote, setMoneyNote] = useState<Note | null>(null);
  const [effortNote, setEffortNote] = useState<Note | null>(null);
  // What was saved last, so a change made elsewhere shows unless this one is being edited.
  const saved = useRef({ prompt: s.systemPrompt, code: s.currency?.code ?? '', rate: s.currency ? String(s.currency.rate) : '' });

  useEffect(() => {
    if (prompt === saved.current.prompt) setPrompt(s.systemPrompt);
    saved.current.prompt = s.systemPrompt;
    const nextCode = s.currency?.code ?? '';
    const nextRate = s.currency ? String(s.currency.rate) : '';
    if (code === saved.current.code && rate === saved.current.rate) {
      setCode(nextCode);
      setRate(nextRate);
    }
    saved.current.code = nextCode;
    saved.current.rate = nextRate;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.systemPrompt, s.currency?.code, s.currency?.rate]);

  const savePrompt = async (value: string) => {
    try {
      await api.save({ systemPrompt: value });
      setPrompt(value);
      setPromptNote({ text: value ? 'Saved. New replies start from it.' : 'Cleared.', tone: 'ok' });
    } catch (err) {
      setPromptNote({ text: (err as Error).message, tone: 'error' });
    }
  };

  const saveMoney = async (off: boolean) => {
    try {
      if (off) {
        await api.save({ currency: null });
        setCode('');
        setRate('');
        setMoneyNote({ text: 'Costs are shown in US dollars only.', tone: 'ok' });
        return;
      }
      const n = Number(rate.replace(',', '.'));
      const next = await api.save({ currency: { code: code.trim().toUpperCase(), rate: n } });
      setCode(next.currency?.code ?? '');
      setMoneyNote({ text: `Costs are also shown in ${next.currency?.code}.`, tone: 'ok' });
    } catch (err) {
      setMoneyNote({ text: (err as Error).message, tone: 'error' });
    }
  };

  const promptChanged = prompt !== s.systemPrompt;
  const moneyChanged = code.trim().toUpperCase() !== (s.currency?.code ?? '') || rate !== (s.currency ? String(s.currency.rate) : '');

  return (
    <>
      <section className="pref" aria-label="System prompt">
        <h3>System prompt</h3>
        <p className="account-text">Instructions every new reply starts from, in every chat.</p>
        <textarea className="field" rows={5} value={prompt} placeholder="For example: Answer briefly. Use British spelling." onChange={(e) => setPrompt(e.target.value)} spellCheck={false} />
        <div className="account-actions">
          <button type="button" className="primary" disabled={!promptChanged} onClick={() => void savePrompt(prompt)}>
            Save
          </button>
          {s.systemPrompt ? (
            <button type="button" className="secondary" onClick={() => void savePrompt('')}>
              Clear
            </button>
          ) : null}
        </div>
        <Status note={promptNote} />
      </section>

      <section className="pref" aria-label="Thinking effort">
        <h3>DeepSeek thinking effort</h3>
        <p className="account-text">How long DeepSeek thinks before it answers, when thinking is on.</p>
        <div className="segmented" role="group" aria-label="Thinking effort">
          {EFFORTS.map((e) => (
            <button
              key={e.value}
              type="button"
              className={s.effort === e.value ? 'on' : ''}
              aria-pressed={s.effort === e.value}
              onClick={() =>
                void api.save({ effort: e.value }).then(
                  () => setEffortNote(null),
                  (err: Error) => setEffortNote({ text: err.message, tone: 'error' }),
                )
              }
            >
              {e.label}
            </button>
          ))}
        </div>
        <Status note={effortNote} />
      </section>

      <section className="pref" aria-label="Costs in your currency">
        <h3>Costs in your currency</h3>
        <p className="account-text">Costs are shown in US dollars. Give a currency and its rate to see them in it too.</p>
        <form
          className="money"
          onSubmit={(e) => {
            e.preventDefault();
            void saveMoney(false);
          }}
        >
          <span className="money-text">1 USD =</span>
          <input className="field rate" inputMode="decimal" value={rate} placeholder="0.92" aria-label="Rate" onChange={(e) => setRate(e.target.value)} />
          <input className="field code" value={code} placeholder="EUR" maxLength={3} aria-label="Currency code" onChange={(e) => setCode(e.target.value.toUpperCase())} spellCheck={false} />
          <button type="submit" className="primary" disabled={!moneyChanged || !code.trim() || !rate.trim()}>
            Save
          </button>
          {s.currency ? (
            <button type="button" className="secondary" onClick={() => void saveMoney(true)}>
              Turn off
            </button>
          ) : null}
        </form>
        <Status note={moneyNote} />
      </section>
    </>
  );
}

export function SettingsPage() {
  const [state, setState] = useState<AccountsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Follows the theme chosen in the main window.
  useTheme();

  useEffect(() => {
    let live = true;
    const off = api.onState((s) => live && setState(s));
    api.state().then(
      (s) => live && setState(s),
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
      off();
    };
  }, []);

  const status = (id: string) => state?.providers.find((p) => p.id === id);

  return (
    <div className="settings-page">
      <div className="window-drag" />
      <div className="settings-scroll">
        <div className="settings-column">
          <header className="settings-head">
            <Logo size={26} />
            <div>
              <h1>Settings</h1>
              <p className="section-text">Keys, sign-ins and how your chats work.</p>
            </div>
          </header>
          {error ? <p className="set-note error">{error}</p> : null}
          {!state && !error ? <p className="muted">Loading…</p> : null}
          {state ? (
            <>
              <h2>Accounts</h2>
              <p className="section-text">Keys and sign-ins stay on this computer, with the Diptych service. A saved key is never shown again.</p>
              <KeyAccount provider="deepseek" status={status('deepseek')} blurb="Pay as you go." />
              <ChatGptAccount status={status('chatgpt')} signingIn={state.signingIn} />
              <KeyAccount provider="openai" status={status('openai')} blurb="Pay as you go, with an API key." />
              <h2>Chats</h2>
              <Preferences state={state} />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
