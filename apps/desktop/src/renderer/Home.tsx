// The start pages: Home, with what to do next, what was going on and this
// month's use; and the terminal section's page when no terminal is open.
import { useEffect, useState, type ReactNode } from 'react';
import { cleanText } from '@diptych/client/terminal/activity.js';
import type { Term, TermRef } from '@diptych/client/terminal/link.js';
import { terminalName } from '@diptych/client/terminal/names.js';
import { providerLook } from '@diptych/protocol/extension.js';
import type { ChatSummary, ExtensionInfo, Settings, UsageSummary } from '@diptych/protocol/types.js';
import type { CoreAbsent, TermGroup } from '../shared/api.js';
import type { Activity } from './ActivityBar.js';
import { api } from './api.js';
import { Card, percent, toneFor } from './cards.js';
import { ChatIcon, FolderIcon, GearIcon, HomeIcon, NewChatIcon, PlusIcon, PulseIcon, TerminalIcon } from './icons.js';
import { TermDot, mod } from './Sidebar.js';
import { Bar } from './titlebar.js';
import { between, compact, localCost, usd } from './usage.js';

/** How many chats and terminals Home lists. */
const LISTED = 6;

function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'Good morning';
  if (h >= 12 && h < 18) return 'Good afternoon';
  return 'Good evening';
}

/** 5m, 3h, 2d: how long ago. */
function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Usage from the service: read on opening, when the window comes back, every minute and when a chat changes. */
function useUsage(chats: ChatSummary[]): UsageSummary | null {
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    api.chat.call('usage.summary', {}).then(
      (u) => live && setUsage(u),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [chats, tick]);
  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    const timer = setInterval(again, 60_000);
    window.addEventListener('focus', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', again);
    };
  }, []);
  return usage;
}

interface Props {
  settings: Settings;
  extensions: ExtensionInfo[];
  chats: ChatSummary[];
  busyChats: Set<string>;
  groups: TermGroup[];
  coreMissing: CoreAbsent | null;
  onPick: (a: Activity) => void;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  onNewTerm: () => void;
  onOpenTerm: (ref: TermRef) => void;
  onOpenFiles: () => void;
}

function Action({ icon, title, sub, keys, onClick }: { icon: ReactNode; title: string; sub: string; keys?: string; onClick: () => void }) {
  return (
    <button type="button" className="home-action" onClick={onClick}>
      <span className="home-action-icon">{icon}</span>
      <span className="home-action-text">
        <span className="home-action-title">{title}</span>
        <span className="home-action-sub">{sub}</span>
      </span>
      {keys ? <kbd>{keys}</kbd> : null}
    </button>
  );
}

function ThisMonth({ usage, settings }: { usage: UsageSummary | null; settings: Settings }) {
  const month = usage ? between(usage, `${usage.today.slice(0, 8)}01`, usage.today) : null;
  const budget = settings.budget;
  const local = month ? localCost(month.cost, settings.currency) : undefined;
  const ratio = month && budget ? month.cost / budget : 0;
  return (
    <Card
      icon={<PulseIcon />}
      title="This month"
      className="ov-wide"
      extra={
        <button type="button" className="secondary small" onClick={() => api.openSettings('overview')}>
          Overview
        </button>
      }
    >
      {month ? (
        <>
          <div className="home-figures">
            <p className="home-figure">
              <span className="ov-num">{compact(month.tokens)}</span>
              <span className="home-figure-label">tokens</span>
            </p>
            <p className="home-figure">
              <span className="ov-num">{month.replies}</span>
              <span className="home-figure-label">{month.replies === 1 ? 'reply' : 'replies'}</span>
            </p>
            <p className="home-figure">
              <span className="ov-num">{usd(month.cost)}</span>
              <span className="home-figure-label">{budget ? `of ${usd(budget)} (${percent(ratio)})` : 'cost'}</span>
              {local ? <span className="home-figure-label">{local}</span> : null}
            </p>
          </div>
          {budget ? (
            <div className="meter" role="presentation">
              <span className={`meter-fill ${toneFor(ratio)}`} style={{ width: `${Math.round(Math.min(1, ratio) * 100)}%` }} />
            </div>
          ) : null}
        </>
      ) : (
        <p className="home-none">Counting…</p>
      )}
    </Card>
  );
}

export function Home(p: Props) {
  const usage = useUsage(p.chats);
  const terms: { machine?: string; t: Term }[] = p.groups.flatMap((g) => g.terminals.map((t) => ({ machine: g.machine, t })));
  const look = p.settings.provider ? providerLook(p.settings.provider, p.extensions) : undefined;
  const noCore = Boolean(p.coreMissing);
  return (
    <main className="view home">
      <Bar>
        <div className="crumbs">
          <HomeIcon className="crumb-icon" />
          <h1 className="title">Home</h1>
        </div>
      </Bar>
      <div className="home-scroll">
        <div className="home-content">
          <header className="home-head">
            <h2>{greeting()}</h2>
            <p>Chat with your models and run your terminals, side by side.</p>
          </header>
          <div className="home-actions">
            <Action icon={<NewChatIcon size={18} />} title="New chat" sub={look ? `${look.name}${p.settings.model ? ` · ${p.settings.model}` : ''}` : 'Add an AI model first'} keys={`${mod()}N`} onClick={p.onNewChat} />
            <Action icon={<PlusIcon size={18} />} title="New terminal" sub={noCore ? 'Set up diptych-core first' : 'On this computer'} onClick={noCore ? () => p.onPick('terminal') : p.onNewTerm} />
            <Action icon={<FolderIcon size={18} />} title="Files" sub={noCore ? 'Set up diptych-core first' : 'In your home folder'} onClick={noCore ? () => p.onPick('terminal') : p.onOpenFiles} />
            <Action icon={<GearIcon size={18} />} title="Settings" sub="Keys, sign-in and costs" keys={`${mod()},`} onClick={() => api.openSettings()} />
          </div>
          <div className="ov-grid two">
            <Card
              icon={<ChatIcon />}
              title="Recent chats"
              extra={
                <button type="button" className="ghost small" onClick={() => p.onPick('chat')}>
                  All chats
                </button>
              }
            >
              {p.chats.length ? (
                <ul className="home-list">
                  {p.chats.slice(0, LISTED).map((c) => (
                    <li key={c.id}>
                      <button type="button" className="home-row" onClick={() => p.onOpenChat(c.id)}>
                        <span className="home-row-text">{c.title}</span>
                        {p.busyChats.has(c.id) ? <span className="dot state-working" title="Writing a reply" /> : <span className="home-row-note">{ago(c.updatedAt)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="home-none">Your chats will be here.</p>
              )}
            </Card>
            <Card
              icon={<TerminalIcon />}
              title="Terminals"
              extra={
                <button type="button" className="ghost small" onClick={() => p.onPick('terminal')}>
                  All terminals
                </button>
              }
            >
              {terms.length ? (
                <ul className="home-list">
                  {terms.slice(0, LISTED).map(({ machine, t }) => (
                    <li key={`${machine ?? ''}/${t.id}`}>
                      <button type="button" className="home-row" onClick={() => p.onOpenTerm(machine ? { machine, id: t.id } : { id: t.id })}>
                        <TermDot t={t} />
                        <span className="home-row-text">{cleanText(terminalName(t))}</span>
                        <span className="home-row-note">{t.status === 'exited' && !t.waiting ? 'ended' : machine ? `on ${machine}` : ''}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="home-none">{noCore ? 'Terminals run in diptych-core, which is not set up yet.' : 'No terminals yet.'}</p>
              )}
            </Card>
          </div>
          <ThisMonth usage={usage} settings={p.settings} />
        </div>
      </div>
    </main>
  );
}

/** The terminal section with no terminal open. */
export function NoTerminal({ coreMissing, onNewTerm }: { coreMissing: CoreAbsent | null; onNewTerm: () => void }) {
  return (
    <main className="view terminal-none">
      <Bar>
        <div className="crumbs">
          <TerminalIcon className="crumb-icon" />
          <h1 className="title">Terminals</h1>
        </div>
      </Bar>
      <div className="empty">
        <div className="logo-tile">
          <TerminalIcon size={26} />
        </div>
        <h2>No terminal open</h2>
        <p>{coreMissing ? 'Terminals run in diptych-core. Set it up on the left to start one.' : 'Pick one on the left or start a new one. Terminals keep running after the window closes.'}</p>
        {coreMissing ? null : (
          <button type="button" className="primary" onClick={onNewTerm}>
            New terminal
          </button>
        )}
      </div>
    </main>
  );
}
