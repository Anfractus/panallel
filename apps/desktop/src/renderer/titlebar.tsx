// The window's top row. The page draws it, and the system's window buttons
// sit over its right end (its left on macOS). Each view puts its bar there:
// where you are and what you can do, beside the window buttons.
import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Where in the top row the shown view's bar goes. */
export const BarSlot = createContext<HTMLElement | null>(null);

export function Bar({ children }: { children: ReactNode }) {
  const slot = useContext(BarSlot);
  return slot ? createPortal(<div className="bar">{children}</div>, slot) : null;
}
