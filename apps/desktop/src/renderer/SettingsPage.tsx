// The settings window: usage at a glance, keys, sign-in and preferences. It shows no text from chats, terminals or machines: usage
// comes as counts only. A key typed here goes to the main process once and
// is never shown again, here or anywhere.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Effort, ExtensionInfo } from '@diptych/protocol/types.js';
import { SETTINGS_PAGES, type AccountsState, type SettingsPageId } from '../shared/api.js';
import { ChatIcon, CloseIcon, CodeIcon, ContrastIcon, ExternalIcon, FlagIcon, GridIcon, HelpIcon, KeyIcon, Logo, ReceiptIcon, StarIcon } from './icons.js';
import { ISSUES_URL, Overview, useUsage, type Go } from './Overview.js';
import { settingsApi as api } from './settings-api.js';
import { useTheme, type Theme } from './theme.js';
import { byMonth, compact, localCost, monthName, usd } from './usage.js';

const REPO_URL = 'https://github.com/Anfractus/diptych';
const HELP_URL = `${REPO_URL}#readme`;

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

/** A web link in a page's text, opened in the browser. */
function WebLink({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a
      href={url}
      onClick={(e) => {
        e.preventDefault();
        api.openLink(url);
      }}
    >
      {children}
    </a>
  );
}

/** An extension set up with an API key. */
function KeyAccount({ ext }: { ext: ExtensionInfo }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const configured = ext.status.configured;
  const keyUrl = ext.auth.type === 'apiKey' ? ext.auth.keyUrl : undefined;

  const save = async () => {
    const value = input.current?.value ?? '';
    setBusy(true);
    try {
      const text = await api.setKey(ext.id, value);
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
    <section className="account" aria-label={ext.name}>
      <div className="account-head">
        <h3>{ext.name}</h3>
        <Pill on={configured}>{configured ? 'Key saved' : 'No key'}</Pill>
      </div>
      <p className="account-text">
        {ext.description}{' '}
        {keyUrl ? (
          <>
            Get a key at <WebLink url={keyUrl}>{new URL(keyUrl).host}</WebLink>.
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
            placeholder={`Paste your ${ext.name} key`}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            disabled={busy}
            aria-label={`${ext.name} key`}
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

/** An extension set up by signing in, in the browser. */
function SignInAccount({ ext, signingIn, busyElsewhere }: { ext: ExtensionInfo; signingIn: boolean; busyElsewhere: boolean }) {
  const [note, setNote] = useState<Note | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { configured, account, detail } = ext.status;
  const label = ext.auth.type === 'signin' ? ext.auth.label : 'Sign in';

  const signIn = async () => {
    setNote({ text: 'Finish signing in in your browser. This window waits for it.', tone: 'info' });
    try {
      const r = await api.signIn(ext.id);
      setNote({ text: r.message, tone: r.ok ? 'ok' : 'error' });
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'error' });
    }
  };

  const signOut = async () => {
    setConfirming(false);
    setBusy(true);
    try {
      setNote({ text: await api.signOut(ext.id), tone: 'ok' });
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const signedIn = configured || Boolean(account);
  const text = signedIn ? `Signed in${account ? ` as ${account}` : ''}.${detail ? ` ${detail}` : ''}` : `${ext.description} You sign in in your browser; the app never sees your password.`;

  return (
    <section className="account" aria-label={ext.name}>
      <div className="account-head">
        <h3>{ext.name}</h3>
        <Pill on={configured}>{signingIn ? 'Signing in…' : configured ? 'Signed in' : signedIn ? 'Not ready' : 'Not connected'}</Pill>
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
            <button type="button" className="secondary" onClick={() => void signIn()} disabled={busy || busyElsewhere}>
              Sign in again
            </button>
            <button type="button" className={confirming ? 'danger' : 'secondary'} disabled={busy} onClick={() => (confirming ? void signOut() : setConfirming(true))} onBlur={() => setConfirming(false)}>
              {confirming ? 'Sign out?' : 'Sign out'}
            </button>
          </>
        ) : (
          <button type="button" className="primary" onClick={() => void signIn()} disabled={busyElsewhere}>
            {label}
          </button>
        )}
      </div>
      <Status note={note} />
    </section>
  );
}

/** An extension with nothing to set up here: it says whether it is ready. */
function ReadyAccount({ ext }: { ext: ExtensionInfo }) {
  const { configured, detail, link } = ext.status;
  return (
    <section className="account" aria-label={ext.name}>
      <div className="account-head">
        <h3>{ext.name}</h3>
        <Pill on={configured}>{configured ? 'Ready' : 'Not ready'}</Pill>
      </div>
      <p className="account-text">
        {detail ?? ext.description}
        {link ? (
          <>
            {' '}
            <WebLink url={link}>{new URL(link).host}</WebLink>
          </>
        ) : null}
      </p>
    </section>
  );
}

/** A preference's own section, the same way everywhere. */
function Pref({ id, title, text, children }: { id: string; title: string; text: string; children: ReactNode }) {
  return (
    <section className="pref" aria-label={title} id={id}>
      <h3>{title}</h3>
      <p className="account-text">{text}</p>
      {children}
    </section>
  );
}

/**
 * Keeps an edit in progress, but takes a value changed elsewhere when there
 * is no edit: what was saved last tells the two apart.
 */
function useDraft(value: string): [string, (v: string) => void] {
  const [draft, setDraft] = useState(value);
  const saved = useRef(value);
  useEffect(() => {
    if (draft === saved.current) setDraft(value);
    saved.current = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return [draft, setDraft];
}

function SystemPrompt({ state }: { state: AccountsState }) {
  const s = state.settings;
  const [prompt, setPrompt] = useDraft(s.systemPrompt);
  const [note, setNote] = useState<Note | null>(null);
  const save = async (value: string) => {
    try {
      await api.save({ systemPrompt: value });
      setPrompt(value);
      setNote({ text: value ? 'Saved. New replies start from it.' : 'Cleared.', tone: 'ok' });
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'error' });
    }
  };
  return (
    <Pref id="prompt" title="System prompt" text="Instructions every new reply starts from, in every chat.">
      <textarea className="field" rows={6} value={prompt} placeholder="For example: Answer briefly. Use British spelling." onChange={(e) => setPrompt(e.target.value)} spellCheck={false} />
      <div className="account-actions">
        <button type="button" className="primary" disabled={prompt === s.systemPrompt} onClick={() => void save(prompt)}>
          Save
        </button>
        {s.systemPrompt ? (
          <button type="button" className="secondary" onClick={() => void save('')}>
            Clear
          </button>
        ) : null}
      </div>
      <Status note={note} />
    </Pref>
  );
}

const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'high', label: 'High' },
  { value: 'max', label: 'Max' },
];

function ThinkingEffort({ state }: { state: AccountsState }) {
  const [note, setNote] = useState<Note | null>(null);
  const effort = state.settings.effort;
  return (
    <Pref id="effort" title="Thinking effort" text="How long the model thinks before it answers, when thinking is on.">
      <div className="segmented" role="group" aria-label="Thinking effort">
        {EFFORTS.map((e) => (
          <button
            key={e.value}
            type="button"
            className={effort === e.value ? 'on' : ''}
            aria-pressed={effort === e.value}
            onClick={() =>
              void api.save({ effort: e.value }).then(
                () => setNote(null),
                (err: Error) => setNote({ text: err.message, tone: 'error' }),
              )
            }
          >
            {e.label}
          </button>
        ))}
      </div>
      <Status note={note} />
    </Pref>
  );
}

function Budget({ state }: { state: AccountsState }) {
  const budget = state.settings.budget;
  const [amount, setAmount] = useDraft(budget ? String(budget) : '');
  const [note, setNote] = useState<Note | null>(null);
  const save = async (off: boolean) => {
    try {
      if (off) {
        await api.save({ budget: null });
        setAmount('');
        setNote({ text: 'No monthly budget.', tone: 'ok' });
        return;
      }
      const n = Number(amount.replace(',', '.'));
      const next = await api.save({ budget: n });
      setAmount(String(next.budget ?? ''));
      setNote({ text: `Each month's costs are shown against ${usd(next.budget ?? n)}.`, tone: 'ok' });
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'error' });
    }
  };
  return (
    <Pref id="budget" title="Monthly budget" text="A limit to see each month's costs against, on the overview. Nothing stops when it is reached.">
      <form
        className="money"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <span className="money-text">$</span>
        <input className="field rate" inputMode="decimal" value={amount} placeholder="20" aria-label="Budget in US dollars" onChange={(e) => setAmount(e.target.value)} />
        <span className="money-text">a month</span>
        <button type="submit" className="primary" disabled={!amount.trim() || amount === (budget ? String(budget) : '')}>
          Save
        </button>
        {budget ? (
          <button type="button" className="secondary" onClick={() => void save(true)}>
            Turn off
          </button>
        ) : null}
      </form>
      <Status note={note} />
    </Pref>
  );
}

function Currency({ state }: { state: AccountsState }) {
  const s = state.settings;
  const [code, setCode] = useDraft(s.currency?.code ?? '');
  const [rate, setRate] = useDraft(s.currency ? String(s.currency.rate) : '');
  const [note, setNote] = useState<Note | null>(null);
  const save = async (off: boolean) => {
    try {
      if (off) {
        await api.save({ currency: null });
        setCode('');
        setRate('');
        setNote({ text: 'Costs are shown in US dollars only.', tone: 'ok' });
        return;
      }
      const n = Number(rate.replace(',', '.'));
      const next = await api.save({ currency: { code: code.trim().toUpperCase(), rate: n } });
      setCode(next.currency?.code ?? '');
      setNote({ text: `Costs are also shown in ${next.currency?.code}.`, tone: 'ok' });
    } catch (err) {
      setNote({ text: (err as Error).message, tone: 'error' });
    }
  };
  const changed = code.trim().toUpperCase() !== (s.currency?.code ?? '') || rate !== (s.currency ? String(s.currency.rate) : '');
  return (
    <Pref id="currency" title="Costs in your currency" text="Costs are shown in US dollars. Give a currency and its rate to see them in it too.">
      <form
        className="money"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <span className="money-text">1 USD =</span>
        <input className="field rate" inputMode="decimal" value={rate} placeholder="0.92" aria-label="Rate" onChange={(e) => setRate(e.target.value)} />
        <input className="field code" value={code} placeholder="EUR" maxLength={3} aria-label="Currency code" onChange={(e) => setCode(e.target.value.toUpperCase())} spellCheck={false} />
        <button type="submit" className="primary" disabled={!changed || !code.trim() || !rate.trim()}>
          Save
        </button>
        {s.currency ? (
          <button type="button" className="secondary" onClick={() => void save(true)}>
            Turn off
          </button>
        ) : null}
      </form>
      <Status note={note} />
    </Pref>
  );
}

function Months({ state }: { state: AccountsState }) {
  const { usage, error } = useUsage();
  const months = usage ? byMonth(usage).slice(0, 12) : [];
  return (
    <Pref id="months" title="By month" text="Replies, tokens and costs in each month, counted from the chats on this computer. Replies on a ChatGPT plan cost nothing here.">
      {error ? <p className="set-note error">{error}</p> : null}
      {!usage && !error ? <p className="muted">Counting…</p> : null}
      {usage && !months.length ? <p className="muted">No replies yet.</p> : null}
      {months.length ? (
        <table className="months">
          <thead>
            <tr>
              <th>Month</th>
              <th>Replies</th>
              <th>Tokens</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {months.map(([month, t]) => (
              <tr key={month}>
                <td>{monthName(month)}</td>
                <td>{t.replies.toLocaleString('en')}</td>
                <td>{compact(t.tokens)}</td>
                <td>
                  {usd(t.cost)}
                  {state.settings.currency ? <span className="months-local"> {localCost(t.cost, state.settings.currency)}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </Pref>
  );
}

function ThemeChoice({ theme, choose }: { theme: Theme; choose: (t: Theme) => void }) {
  return (
    <Pref id="theme" title="Theme" text="Light or dark. Every Diptych window follows it.">
      <div className="segmented" role="group" aria-label="Theme">
        {(['light', 'dark'] as const).map((t) => (
          <button key={t} type="button" className={theme === t ? 'on' : ''} aria-pressed={theme === t} onClick={() => choose(t)}>
            {t === 'light' ? 'Light' : 'Dark'}
          </button>
        ))}
      </div>
    </Pref>
  );
}

// ---------- The window ----------

interface PageInfo {
  title: string;
  text: string;
  icon: ReactNode;
}

const PAGES: Record<SettingsPageId, PageInfo> = {
  overview: { title: 'Overview', text: 'Your Diptych usage at a glance, from the chats on this computer.', icon: <GridIcon /> },
  accounts: { title: 'Accounts', text: 'Keys and sign-ins stay on this computer, with the Diptych service. A saved key is never shown again.', icon: <KeyIcon /> },
  costs: { title: 'Costs', text: 'What replies cost, estimated from each model’s prices.', icon: <ReceiptIcon /> },
  chats: { title: 'Chats', text: 'How every new reply starts.', icon: <ChatIcon /> },
  appearance: { title: 'Appearance', text: 'How Diptych looks on this computer.', icon: <ContrastIcon /> },
};

const GROUPS: { label: string; pages: SettingsPageId[] }[] = [
  { label: 'General', pages: ['overview', 'accounts'] },
  { label: 'Billing', pages: ['costs'] },
  { label: 'Settings', pages: ['chats', 'appearance'] },
];

const LINKS: { label: string; url: string; icon: ReactNode }[] = [
  { label: 'Get help', url: HELP_URL, icon: <HelpIcon /> },
  { label: 'Report a problem', url: ISSUES_URL, icon: <FlagIcon /> },
  { label: 'Source code', url: REPO_URL, icon: <CodeIcon /> },
];

const CARD_KEY = 'diptych.settings.card';

function cardHidden(): boolean {
  try {
    return localStorage.getItem(CARD_KEY) === 'hidden';
  } catch {
    return false;
  }
}

/** The version, and a way to the project: hidden once closed. */
function VersionCard({ version }: { version: string }) {
  const [hidden, setHidden] = useState(cardHidden);
  if (hidden) return null;
  return (
    <div className="set-card">
      <button
        type="button"
        className="icon set-card-close"
        aria-label="Hide"
        onClick={() => {
          try {
            localStorage.setItem(CARD_KEY, 'hidden');
          } catch {
            // hidden for now
          }
          setHidden(true);
        }}
      >
        <CloseIcon size={13} />
      </button>
      <span className="set-card-label">Open source</span>
      <span className="set-card-title">Diptych {version}</span>
      <button type="button" className="set-card-button" onClick={() => api.openLink(REPO_URL)}>
        <StarIcon size={14} />
        Star on GitHub
      </button>
    </div>
  );
}

function pageFromHash(): SettingsPageId {
  const h = location.hash.slice(1);
  return (SETTINGS_PAGES as readonly string[]).includes(h) ? (h as SettingsPageId) : 'overview';
}

export function SettingsPage() {
  const [state, setState] = useState<AccountsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<SettingsPageId>(pageFromHash);
  const [focus, setFocus] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Follows the theme chosen in any window, and chooses it here too.
  const [theme, chooseTheme] = useTheme();

  useEffect(() => {
    let live = true;
    const off = api.onState((s) => live && setState(s));
    const offPage = api.onPage((p) => {
      setPage(p);
      setFocus(null);
    });
    api.state().then(
      (s) => live && setState(s),
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
      off();
      offPage();
    };
  }, []);

  // A new page starts at its top, or at the part asked for.
  useEffect(() => {
    if (!state) return;
    const el = focus ? document.getElementById(focus) : null;
    if (el) {
      el.scrollIntoView({ block: 'start' });
      el.querySelector<HTMLElement>('input, textarea')?.focus();
    } else scroller.current?.scrollTo(0, 0);
  }, [page, focus, state === null]);

  // Esc closes the settings, unless something inside used it (a menu, a key being typed).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) api.close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go: Go = (next, part) => {
    setPage(next);
    setFocus(part ?? null);
  };
  const info = PAGES[page];

  let body: ReactNode = null;
  if (state) {
    if (page === 'overview') body = <Overview state={state} go={go} />;
    else if (page === 'accounts')
      body = (
        <>
          {state.extensions.length ? null : (
            <section className="account" aria-label="No AI models">
              <div className="account-head">
                <h3>No AI models yet</h3>
              </div>
              <p className="account-text">Diptych comes without any. Each AI model comes as an extension: add the ones you want, then set them up here.</p>
            </section>
          )}
          {state.extensions.map((ext) =>
            ext.auth.type === 'apiKey' ? (
              <KeyAccount key={ext.id} ext={ext} />
            ) : ext.auth.type === 'signin' ? (
              <SignInAccount key={ext.id} ext={ext} signingIn={state.signingIn === ext.id} busyElsewhere={Boolean(state.signingIn) && state.signingIn !== ext.id} />
            ) : (
              <ReadyAccount key={ext.id} ext={ext} />
            ),
          )}
        </>
      );
    else if (page === 'costs')
      body = (
        <>
          <Budget state={state} />
          <Currency state={state} />
          <Months state={state} />
        </>
      );
    else if (page === 'chats')
      body = (
        <>
          <SystemPrompt state={state} />
          <ThinkingEffort state={state} />
        </>
      );
    else body = <ThemeChoice theme={theme} choose={chooseTheme} />;
  }

  return (
    <div className="modal">
      <div className="set-brand">
        <Logo size={20} />
        <span className="brand-name">Settings</span>
      </div>
      <div className="bar set-bar">
        <div className="crumbs">
          <span className="crumb-icon">{info.icon}</span>
          <span className="crumb">{GROUPS.find((g) => g.pages.includes(page))?.label}</span>
          <span className="slash">/</span>
          <h1 className="title">{info.title}</h1>
        </div>
        <button type="button" className="icon-btn" aria-label="Close settings" title="Close (Esc)" onClick={() => api.close()}>
          <CloseIcon />
        </button>
      </div>
      <nav className="side set-nav" aria-label="Settings">
        <div className="side-scroll">
          {GROUPS.map((g) => (
            <div key={g.label} className="group">
              <div className="group-head">
                <span className="group-label">{g.label}</span>
              </div>
              <ul>
                {g.pages.map((id) => (
                  <li key={id}>
                    <button type="button" className={`item${page === id ? ' active' : ''}`} aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}>
                      {PAGES[id].icon}
                      <span className="item-text">{PAGES[id].title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div className="group">
            <div className="group-head">
              <span className="group-label">Other</span>
            </div>
            <ul>
              {LINKS.map((l) => (
                <li key={l.label}>
                  <button type="button" className="item" onClick={() => api.openLink(l.url)}>
                    {l.icon}
                    <span className="item-text">{l.label}</span>
                    <ExternalIcon size={13} className="item-ext" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        {state ? <VersionCard version={state.version} /> : null}
      </nav>
      <main className="view set-view">
        <div className="set-scroll" ref={scroller}>
          <div className={`set-content${page === 'overview' ? '' : ' narrow'}`}>
            <p className="page-intro">{info.text}</p>
            {error ? <p className="set-note error">{error}</p> : null}
            {!state && !error ? <p className="muted">Loading…</p> : null}
            {body}
          </div>
        </div>
      </main>
    </div>
  );
}
