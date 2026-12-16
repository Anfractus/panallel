// The file view's state for the app: at most one folder tree open at a time.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoreLink } from '../terminal/link.js';
import { coreMissingMessage } from '../terminal/core.js';
import { FileBrowser, describeError } from './browser.js';

export interface FilesOptions {
  linkFor: (machine: string | undefined) => CoreLink | undefined;
  onMessage: (text: string, tone: 'info' | 'ok' | 'error') => void;
}

export function useFiles(opts: FilesOptions) {
  const [browser, setBrowser] = useState<FileBrowser | null>(null);
  const browserRef = useRef<FileBrowser | null>(null);
  const [, setVersion] = useState(0);
  const openSeq = useRef(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  /** Opens a folder on a machine (undefined for this computer); true once it shows. */
  const open = useCallback(async (machine: string | undefined, path: string, select?: string): Promise<boolean> => {
    const { linkFor, onMessage } = optsRef.current;
    const link = linkFor(machine);
    if (!link) {
      onMessage(machine ? `There is no machine named ${machine}.` : coreMissingMessage(), 'error');
      return false;
    }
    const seq = ++openSeq.current;
    let made: FileBrowser | null = null;
    try {
      made = await FileBrowser.open(
        link,
        path,
        () => {
          if (browserRef.current === made) setVersion((v) => v + 1);
        },
        select,
      );
    } catch (err) {
      if (seq === openSeq.current) onMessage(describeError(err, machine), 'error');
      return false;
    }
    // Another folder was asked for meanwhile.
    if (seq !== openSeq.current) {
      made.close();
      return false;
    }
    browserRef.current?.close();
    browserRef.current = made;
    setBrowser(made);
    return true;
  }, []);

  const close = useCallback(() => {
    openSeq.current++;
    browserRef.current?.close();
    browserRef.current = null;
    setBrowser(null);
  }, []);

  useEffect(() => () => browserRef.current?.close(), []);

  return { browser, open, close };
}
