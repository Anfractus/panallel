// The strip down the window's left edge: the app's sections, those still to
// come, and help and the settings at its foot.
import type { ReactNode } from 'react';
import { api } from './api.js';
import { ChatIcon, CodeIcon, DesignIcon, ExtensionsIcon, GearIcon, HelpIcon, HomeIcon, TerminalIcon } from './icons.js';

export type Activity = 'home' | 'chat' | 'terminal';

/** Where Help leads. */
export const HELP_URL = 'https://github.com/Anfractus/diptych#readme';

const SIZE = 28;

const SECTIONS: { id: Activity; label: string; icon: ReactNode }[] = [
  { id: 'home', label: 'Home', icon: <HomeIcon size={SIZE} /> },
  { id: 'chat', label: 'Chat', icon: <ChatIcon size={SIZE} /> },
  { id: 'terminal', label: 'Terminal', icon: <TerminalIcon size={SIZE} /> },
];

const COMING: { label: string; icon: ReactNode }[] = [
  { label: 'Code', icon: <CodeIcon size={SIZE} /> },
  { label: 'Design', icon: <DesignIcon size={SIZE} /> },
  { label: 'Extensions', icon: <ExtensionsIcon size={SIZE} /> },
];

/** Its name beside it, when the pointer rests on it or the keyboard reaches it. */
function Tip({ label, soon, keys }: { label: string; soon?: boolean; keys?: string }) {
  return (
    <span className="act-tip" aria-hidden="true">
      {label}
      {soon ? <span className="act-soon">Coming soon</span> : null}
      {keys ? <kbd>{keys}</kbd> : null}
    </span>
  );
}

export function ActivityBar({ activity, onPick }: { activity: Activity; onPick: (a: Activity) => void }) {
  const mod = api.platform === 'darwin' ? '⌘' : 'Ctrl+';
  return (
    <nav className="activity" aria-label="Sections">
      <div className="act-group">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`act${activity === s.id ? ' active' : ''}`}
            aria-label={s.label}
            aria-current={activity === s.id ? 'page' : undefined}
            onClick={() => onPick(s.id)}
          >
            {s.icon}
            <Tip label={s.label} />
          </button>
        ))}
        {COMING.map((s) => (
          <button key={s.label} type="button" className="act soon" aria-label={`${s.label}, coming soon`} aria-disabled="true">
            {s.icon}
            <Tip label={s.label} soon />
          </button>
        ))}
      </div>
      <div className="act-group">
        <button type="button" className="act" aria-label="Help" onClick={() => api.openLink(HELP_URL)}>
          <HelpIcon size={SIZE} />
          <Tip label="Help" />
        </button>
        <button type="button" className="act" aria-label="Settings" onClick={() => api.openSettings()}>
          <GearIcon size={SIZE} />
          <Tip label="Settings" keys={`${mod},`} />
        </button>
      </div>
    </nav>
  );
}
