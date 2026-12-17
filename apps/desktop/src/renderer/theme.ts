// Light or dark, chosen in the sidebar and kept on this computer. Every
// Diptych window follows the choice, the settings window too.
import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

const THEME_KEY = 'diptych.theme';
const SIDEBAR_KEY = 'diptych.sidebar';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not kept; the window still follows it
  }
}

/** The page's way to the main process, in the main window or the settings. */
interface Frame {
  platform: string;
  /** Only the main window has the system's buttons and a background to paint. */
  setWindowTheme?(theme: Theme): void;
}

function frame(): Frame | undefined {
  const w = window as unknown as { diptych?: Frame; diptychSettings?: Frame };
  return w.diptych ?? w.diptychSettings;
}

export function savedTheme(): Theme {
  return read(THEME_KEY) === 'dark' ? 'dark' : 'light';
}

/**
 * Sets the colors before anything is drawn, so a window never flashes the
 * other theme, and has the system's window buttons drawn in them too.
 */
export function applyTheme(theme: Theme = savedTheme()): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  const f = frame();
  if (!f) return;
  root.dataset.platform = f.platform;
  f.setWindowTheme?.(theme);
}

export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  useEffect(() => applyTheme(theme), [theme]);
  // Changed in another window.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY) setTheme(savedTheme());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const choose = useCallback((next: Theme) => {
    write(THEME_KEY, next);
    setTheme(next);
  }, []);
  return [theme, choose];
}

/** Whether the sidebar is hidden, kept between visits. */
export function useSidebarHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => read(SIDEBAR_KEY) === 'hidden');
  const choose = useCallback((next: boolean) => {
    write(SIDEBAR_KEY, next ? 'hidden' : 'shown');
    setHidden(next);
  }, []);
  return [hidden, choose];
}
