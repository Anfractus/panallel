// Terminals on every machine, then chats; the theme and the settings at the foot.
import { useState } from 'react';
import { WAITING_MARK, activityOf, cleanText, describeActivity } from '@diptych/client/terminal/activity.js';
import type { Term, TermRef } from '@diptych/client/terminal/link.js';
import { terminalName } from '@diptych/client/terminal/names.js';
import type { ChatSummary } from '@diptych/protocol/types.js';
import type { CoreAbsent, FilesKind, InstallProgress, TermGroup } from '../shared/api.js';
import { api } from './api.js';
import { ChangesIcon, CloseIcon, FolderIcon, HelpIcon, Logo, MoonIcon, NewChatIcon, PanelIcon, PlusIcon, SettingsIcon } from './icons.js';
import type { Theme } from './theme.js';

/** Where Help leads. */
const HELP_URL = 'https://github.com/Anfractus/diptych#readme';

interface Props {
  groups: TermGroup[];
  /** Why there are no terminals, when diptych-core is not installed. */
  coreMissing: CoreAbsent | null;
  coreSetup: CoreSetup;
  onInstallCore: () => void;
  chats: ChatSummary[];
  busyChats: Set<string>;
  shownTerm: TermRef | null;
  currentChatId: string | null;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  onHide: () => void;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  onDeleteChat: (id: string) => void;
  onNewTerm: (machine: string | undefined) => void;
  onOpenTerm: (ref: TermRef) => void;
  /** `where`: a folder; the machine's home folder when left out. */
  onOpenFiles: (kind: FilesKind, machine: string | undefined, where?: string) => void;
}

/** Installing diptych-core from the window. */
export interface CoreSetup {
  busy: boolean;
  progress?: InstallProgress;
  error?: string;
}

const mod = () => (api.platform === 'darwin' ? '⌘' : 'Ctrl+');

/** Terminals need diptych-core: offer to install it, or say why not. */
function CoreSetupNote({ absent, setup, onInstall }: { absent: CoreAbsent; setup: CoreSetup; onInstall: () => void }) {
  if (!absent.canInstall) {
    return (
      <section className="group">
        <h2 className="group-head">Terminals</h2>
        <p className="side-note" title={absent.message}>
          {absent.message}
        </p>
      </section>
    );
  }
  const { progress } = setup;
  const pct = progress?.total ? Math.min(100, Math.floor((progress.received / progress.total) * 100)) : undefined;
  const label = setup.busy ? (pct === undefined ? 'Installing…' : `Installing… ${pct}%`) : setup.error ? 'Try again' : 'Install diptych-core';
  return (
    <section className="group core-setup" aria-label="Set up terminals">
      <h2 className="group-head">Terminals</h2>
      <div className="setup-card">
        <p className="setup-text">Terminals run in diptych-core, a small program that keeps them going after the window closes.</p>
        <button type="button" className="primary core-install" disabled={setup.busy} onClick={onInstall} title={`Installs its latest release in ${absent.folder}`}>
          {label}
        </button>
        {setup.busy && (
          <div className="core-progress" role="progressbar" aria-label="Installing diptych-core" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0}>
            <span style={{ width: `${pct ?? 0}%` }} />
          </div>
        )}
        {setup.error && (
          <p className="side-note bad" role="alert">
            {setup.error}
          </p>
        )}
        <p className="setup-text">
          Or{' '}
          <button type="button" className="text-link" onClick={() => api.openLink(absent.guide)}>
            install it yourself
          </button>
          .
        </p>
      </div>
    </section>
  );
}

/** A terminal's state as a colored dot, like a project's color. */
function TermDot({ t }: { t: Term }) {
  if (t.waiting) {
    return (
      <span className="mark waiting" title="Waiting to run again">
        {WAITING_MARK}
      </span>
    );
  }
  const a = activityOf(t);
  if (a && a.state !== 'idle') return <span className={`dot state-${a.state}`} title={cleanText(describeActivity(a))} />;
  return <span className={`dot ${t.status === 'exited' ? 'ended' : 'idle'}`} />;
}

function groupTitle(g: TermGroup, many: boolean): { label: string; note?: string; bad?: boolean } {
  if (!g.machine) return { label: many ? 'This computer' : 'Terminals' };
  if (g.state === 'connecting') return { label: g.machine, note: 'connecting…' };
  if (g.state === 'unreachable') return { label: g.machine, note: 'not reachable', bad: true };
  return { label: g.machine };
}

export function Sidebar(p: Props) {
  const [deleting, setDeleting] = useState<string | null>(null);
  const many = p.groups.some((g) => g.machine);
  const dark = p.theme === 'dark';
  return (
    <aside className="side">
      <div className="brand">
        <Logo />
        <span className="brand-name">Diptych</span>
        <button type="button" className="icon side-toggle" onClick={p.onHide} title="Hide the sidebar" aria-label="Hide the sidebar">
          <PanelIcon />
        </button>
      </div>
      <button type="button" className="item new-chat" onClick={p.onNewChat} title={`New chat (${mod()}N)`}>
        <NewChatIcon />
        <span className="item-text">New chat</span>
        <kbd>{mod()}N</kbd>
      </button>
      <div className="side-scroll">
        {p.coreMissing ? (
          <CoreSetupNote absent={p.coreMissing} setup={p.coreSetup} onInstall={p.onInstallCore} />
        ) : (
          p.groups.map((g) => {
            const head = groupTitle(g, many);
            return (
              <section className="group" key={g.machine ?? ''}>
                <h2 className="group-head">
                  <span className="group-label">{head.label}</span>
                  {head.note ? (
                    <span className={`group-note${head.bad ? ' bad' : ''}`} title={g.error ? cleanText(g.error) : undefined}>
                      {head.note}
                    </span>
                  ) : null}
                  <button type="button" className="icon push" onClick={() => p.onOpenFiles('tree', g.machine)} title={g.machine ? `Files on ${g.machine}` : 'Files in your home folder'} aria-label="Files">
                    <FolderIcon size={14} />
                  </button>
                  <button type="button" className="icon" onClick={() => p.onNewTerm(g.machine)} title={g.machine ? `New terminal on ${g.machine}` : 'New terminal'} aria-label="New terminal">
                    <PlusIcon size={14} />
                  </button>
                </h2>
                <ul>
                  {g.terminals.map((t) => {
                    const active = p.shownTerm?.id === t.id && p.shownTerm.machine === g.machine;
                    return (
                      <li key={t.id}>
                        <button type="button" className={`item${active ? ' active' : ''}`} onClick={() => p.onOpenTerm(g.machine ? { machine: g.machine, id: t.id } : { id: t.id })}>
                          <TermDot t={t} />
                          <span className="item-text">{cleanText(terminalName(t))}</span>
                          {t.status === 'exited' && !t.waiting ? <span className="item-note">ended</span> : null}
                        </button>
                        {t.cwd ? (
                          <span className="item-actions">
                            <button type="button" onClick={() => p.onOpenFiles('tree', g.machine, t.cwd)} title="Files in its folder" aria-label="Files">
                              <FolderIcon size={14} />
                            </button>
                            <button type="button" onClick={() => p.onOpenFiles('changes', g.machine, t.cwd)} title="What changed in its folder" aria-label="Changes">
                              <ChangesIcon size={14} />
                            </button>
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                  {g.terminals.length === 0 && g.state !== 'connecting' && g.state !== 'unreachable' ? <li className="side-note">No terminals yet.</li> : null}
                </ul>
              </section>
            );
          })
        )}
        <section className="group">
          <h2 className="group-head">
            <span className="group-label">Chats</span>
          </h2>
          <ul>
            {p.chats.map((c) => (
              <li key={c.id} onMouseLeave={() => deleting === c.id && setDeleting(null)}>
                <button type="button" className={`item chat-item${p.currentChatId === c.id ? ' active' : ''}`} onClick={() => p.onOpenChat(c.id)}>
                  <span className="item-text">{c.title}</span>
                  {p.busyChats.has(c.id) ? <span className="dot state-working" title="Writing a reply" /> : null}
                </button>
                <button
                  type="button"
                  className={`item-delete${deleting === c.id ? ' sure' : ''}`}
                  onClick={() => {
                    if (deleting === c.id) {
                      setDeleting(null);
                      p.onDeleteChat(c.id);
                    } else setDeleting(c.id);
                  }}
                  title="Delete chat"
                  aria-label="Delete chat"
                >
                  {deleting === c.id ? 'Delete?' : <CloseIcon size={13} />}
                </button>
              </li>
            ))}
            {p.chats.length === 0 ? <li className="side-note">Your chats will be here.</li> : null}
          </ul>
        </section>
      </div>
      <div className="side-foot">
        <div className="theme-row">
          <MoonIcon />
          <span id="dark-mode-label">Dark Mode</span>
          <button type="button" role="switch" aria-checked={dark} aria-labelledby="dark-mode-label" className="switch" onClick={() => p.onTheme(dark ? 'light' : 'dark')} />
        </div>
        <div className="foot-buttons">
          <button type="button" className="secondary settings-button" onClick={() => api.openSettings()} title={`Keys, sign-in and preferences (${mod()},)`}>
            <SettingsIcon size={15} /> Settings
          </button>
          <button type="button" className="secondary" onClick={() => api.openLink(HELP_URL)} title="Diptych's guide, in your browser">
            <HelpIcon size={15} /> Help
          </button>
        </div>
      </div>
    </aside>
  );
}
