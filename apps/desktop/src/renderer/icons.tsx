// Line icons, drawn in the text color on a 16-unit grid.
import type { ReactNode } from 'react';

const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

function Icon({ size = 16, className, children }: { size?: number; className?: string; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-hidden="true" focusable="false" {...line}>
      {children}
    </svg>
  );
}

interface IconProps {
  size?: number;
  className?: string;
}

/** Diptych's mark: two panels side by side, one filled. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden="true" focusable="false" className="logo">
      <rect x="0.5" y="0.5" width="21" height="21" rx="6.5" fill="currentColor" />
      <rect x="5.25" y="5.5" width="5" height="11" rx="1.6" fill="var(--logo-ink)" />
      <rect x="12.5" y="6.25" width="3.5" height="9.5" rx="1.2" fill="none" stroke="var(--logo-ink)" strokeWidth="1.5" />
    </svg>
  );
}

export const FolderIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2 4.6c0-.75.6-1.35 1.35-1.35h2.6c.4 0 .77.18 1.03.48l.9 1.07h4.77c.75 0 1.35.6 1.35 1.35v5.7c0 .75-.6 1.35-1.35 1.35H3.35C2.6 13.2 2 12.6 2 11.85z" />
  </Icon>
);

export const ChangesIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="4.5" cy="4" r="1.6" />
    <circle cx="11.5" cy="12" r="1.6" />
    <path d="M4.5 5.6v4.15c0 1.25 1 2.25 2.25 2.25H9.9M11.5 10.4V6.25C11.5 5 10.5 4 9.25 4H6.1" />
  </Icon>
);

export const SettingsIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 4.75h5.5M11.5 4.75h2M2.5 11.25h2M8 11.25h5.5" />
    <circle cx="9.75" cy="4.75" r="1.6" />
    <circle cx="6.25" cy="11.25" r="1.6" />
  </Icon>
);

export const ChatIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.25 2.75h7.5c.83 0 1.5.67 1.5 1.5v5.25c0 .83-.67 1.5-1.5 1.5H7.6l-2.85 2.25V11h-.5c-.83 0-1.5-.67-1.5-1.5V4.25c0-.83.67-1.5 1.5-1.5z" />
  </Icon>
);

export const NewChatIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7.5 2.75H4.25c-.83 0-1.5.67-1.5 1.5v7.5c0 .83.67 1.5 1.5 1.5h7.5c.83 0 1.5-.67 1.5-1.5V8.5" />
    <path d="M11.9 2.35a1.2 1.2 0 0 1 1.7 1.7L8.75 8.9l-2.25.6.6-2.25z" />
  </Icon>
);

export const TerminalIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
    <path d="M4.75 6.25 6.75 8l-2 1.75M8.75 10h2.5" />
  </Icon>
);

export const MoonIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85z" />
  </Icon>
);

export const HelpIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M6.35 6.35a1.75 1.75 0 0 1 3.4.55c0 1.15-1.75 1.5-1.75 2.6" />
    <path d="M8 11.5h.01" strokeWidth="2" />
  </Icon>
);

export const PanelIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
    <path d="M6.25 2.75v10.5" />
  </Icon>
);

export const PlusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 3.25v9.5M3.25 8h9.5" />
  </Icon>
);

export const SendIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M13.75 2.25 7.1 8.9" />
    <path d="M13.75 2.25 9.6 13.6 7.1 8.9 2.4 6.4z" />
  </Icon>
);

export const StopIcon = (p: IconProps) => (
  <svg width={p.size ?? 16} height={p.size ?? 16} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" />
  </svg>
);

export const CloseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5" />
  </Icon>
);

export const RefreshIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M13.1 8a5.1 5.1 0 1 1-1.5-3.6" />
    <path d="M13.1 2.6v2.6h-2.6" />
  </Icon>
);

export const UpIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 12.75v-9.5M4.25 7 8 3.25 11.75 7" />
  </Icon>
);

export const ChevronDownIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.75 6.25 8 9.5l3.25-3.25" />
  </Icon>
);

export const ChevronRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.25 4.75 9.5 8l-3.25 3.25" />
  </Icon>
);

export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 8.4 6.5 11.25 12.5 4.75" />
  </Icon>
);

export const BulbIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.1 11.25h3.8M6.6 13.25h2.8" />
    <path d="M8 2.5a3.9 3.9 0 0 0-2.3 7.05c.3.22.45.5.45.85v.85h3.7v-.85c0-.35.15-.63.45-.85A3.9 3.9 0 0 0 8 2.5z" />
  </Icon>
);

export const ExternalIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.25 2.75h4v4M13.25 2.75 7.5 8.5" />
    <path d="M11.75 9.5v2.25c0 .83-.67 1.5-1.5 1.5h-6c-.83 0-1.5-.67-1.5-1.5v-6c0-.83.67-1.5 1.5-1.5H6.5" />
  </Icon>
);

export const ChevronLeftIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.75 4.75 6.5 8l3.25 3.25" />
  </Icon>
);

/** Four tiles: an overview. */
export const GridIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.25" />
    <rect x="9" y="2.5" width="4.5" height="4.5" rx="1.25" />
    <rect x="2.5" y="9" width="4.5" height="4.5" rx="1.25" />
    <rect x="9" y="9" width="4.5" height="4.5" rx="1.25" />
  </Icon>
);

export const KeyIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="5.5" cy="10.5" r="2.75" />
    <path d="M7.45 8.55 13.25 2.75M11.25 4.75l1.5 1.5M9.75 6.25l1.25 1.25" />
  </Icon>
);

export const ReceiptIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 2.25h8.5v11.5l-1.7-1.1-1.4 1.1-1.15-1.1-1.15 1.1-1.4-1.1-1.7 1.1z" />
    <path d="M6 5.5h4M6 8h4" />
  </Icon>
);

/** A circle, half filled: light or dark. */
export const ContrastIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 2.25a5.75 5.75 0 0 1 0 11.5z" fill="currentColor" stroke="none" />
  </Icon>
);

export const FlagIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 13.75V2.75" />
    <path d="M3.75 3.25h7.6l-1.6 2.75 1.6 2.75h-7.6" />
  </Icon>
);

export const CodeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5.25 4.75 2 8l3.25 3.25M10.75 4.75 14 8l-3.25 3.25M9.1 3 6.9 13" />
  </Icon>
);

export const BoltIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8.9 1.75 3.5 9h4l-.4 5.25L12.5 7h-4z" />
  </Icon>
);

export const PulseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M1.75 8.25h2.5l1.75-4 3 8 1.75-4h3.5" />
  </Icon>
);

export const LineChartIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.25 2.25v11.5h11.5" />
    <path d="M4.75 10.25 7.25 7l2 1.75 3.5-4.5" />
  </Icon>
);

export const BarsIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.25 13.75h11.5" />
    <rect x="3.25" y="7.5" width="2.25" height="4" rx=".6" />
    <rect x="6.9" y="3.25" width="2.25" height="8.25" rx=".6" />
    <rect x="10.5" y="5.75" width="2.25" height="5.75" rx=".6" />
  </Icon>
);

export const InfoIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 7.4v3.35" />
    <path d="M8 5.25h.01" strokeWidth="2" />
  </Icon>
);

export const StarIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m8 2.25 1.75 3.6 3.95.55-2.85 2.8.7 3.95L8 11.3l-3.55 1.85.7-3.95L2.3 6.4l3.95-.55z" />
  </Icon>
);

/** Filled marks for how a message went: information, success, a warning, an error. */
export function ToneIcon({ tone }: { tone: 'info' | 'ok' | 'warn' | 'error' }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false" className={`tone-icon tone-${tone}`}>
      {tone === 'error' ? (
        <rect x="3.05" y="3.05" width="9.9" height="9.9" rx="2" transform="rotate(45 8 8)" fill="currentColor" />
      ) : tone === 'warn' ? (
        <path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.4 9.5a1 1 0 0 1-.87 1.5H2.6a1 1 0 0 1-.87-1.5z" fill="currentColor" />
      ) : (
        <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      )}
      {tone === 'ok' ? (
        <path d="M5.25 8.2 7.1 10l3.65-3.9" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      ) : tone === 'info' ? (
        <path d="M8 7.4v3.35M8 5.25h.01" fill="none" stroke="var(--logo-ink)" strokeWidth="1.5" strokeLinecap="round" />
      ) : (
        <path d={tone === 'warn' ? 'M8 6.4v2.9M8 11.2h.01' : 'M8 5.4v3.1M8 10.6h.01'} fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
      )}
    </svg>
  );
}

export const HomeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.75 7.1 8 2.75l5.25 4.35v5.4c0 .69-.56 1.25-1.25 1.25H4c-.69 0-1.25-.56-1.25-1.25z" />
    <path d="M6.5 13.75V10.5h3v3.25" />
  </Icon>
);

/** A pen nib, for designing. */
export const DesignIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.25 12.25 8.25 10 12h-4L3.75 8.25z" />
    <path d="M8 2.25V7.4M6 14.25h4" />
    <circle cx="8" cy="8.6" r="1.2" />
  </Icon>
);

/** A puzzle piece, for what can be added to Diptych. */
export const ExtensionsIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 4.75h2.75a1.5 1.5 0 0 1 3 0h2.75v2.5a1.5 1.5 0 0 1 0 3V13H3z" />
  </Icon>
);

export const GearIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.81 3.56 7.13 1.81h1.74l.32 1.75A4.6 4.6 0 0 1 10.3 4.02l1.46-1.01 1.23 1.23-1.01 1.46a4.6 4.6 0 0 1 .46 1.11l1.75.32v1.74l-1.75.32a4.6 4.6 0 0 1-.46 1.11l1.01 1.46-1.23 1.23-1.46-1.01a4.6 4.6 0 0 1-1.11.46l-.32 1.75H7.13l-.32-1.75a4.6 4.6 0 0 1-1.11-.46l-1.46 1.01-1.23-1.23 1.01-1.46a4.6 4.6 0 0 1-.46-1.11l-1.75-.32V7.13l1.75-.32a4.6 4.6 0 0 1 .46-1.11L3.01 4.24l1.23-1.23 1.46 1.01a4.6 4.6 0 0 1 1.11-.46z" />
    <circle cx="8" cy="8" r="2" />
  </Icon>
);

export const GlobeIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M2.25 8h11.5M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25z" />
  </Icon>
);

export const MicIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5.75" y="2" width="4.5" height="7.5" rx="2.25" />
    <path d="M3.5 7.75a4.5 4.5 0 0 0 9 0M8 12.25V14" />
  </Icon>
);

export const DownIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 3.25v9.5M4.25 9 8 12.75 11.75 9" />
  </Icon>
);

/** A reply to a piece of text: an arrow turning toward it. */
export const QuoteIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.25 3v3.75c0 1.24 1 2.25 2.25 2.25h7.25M9.75 6 12.75 9l-3 3" />
  </Icon>
);

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7.25" cy="7.25" r="4.5" />
    <path d="m10.5 10.5 3 3" />
  </Icon>
);

/** A dashed circle: a chat that is not kept. */
export const TempChatIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.25a5.75 5.75 0 0 1 2.2.44M12.07 3.93a5.75 5.75 0 0 1 1.24 1.87M13.75 8a5.75 5.75 0 0 1-.44 2.2M12.07 12.07a5.75 5.75 0 0 1-1.87 1.24M8 13.75a5.75 5.75 0 0 1-2.2-.44M3.93 12.07a5.75 5.75 0 0 1-1.24-1.87M2.25 8a5.75 5.75 0 0 1 .44-2.2M3.93 3.93A5.75 5.75 0 0 1 5.8 2.69" />
  </Icon>
);

export const FileIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.25 2.25H5A1.25 1.25 0 0 0 3.75 3.5v9A1.25 1.25 0 0 0 5 13.75h6a1.25 1.25 0 0 0 1.25-1.25V5.25z" />
    <path d="M9.25 2.25v3h3M6 8.25h4M6 10.75h2.75" />
  </Icon>
);

/** Files going in: an arrow down into a tray. */
export const DropIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 2.25v7.5M5 6.75l3 3 3-3M2.75 10.25v1.5c0 .83.67 1.5 1.5 1.5h7.5c.83 0 1.5-.67 1.5-1.5v-1.5" />
  </Icon>
);
