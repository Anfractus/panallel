// The file view's state for the app: a folder tree, or the changes in a git
// repository, one at a time.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoreLink } from '@diptych/client/terminal/link.js';
import { coreMissingMessage } from '@diptych/client/terminal/core.js';
import { FileBrowser, describeError } from '@diptych/client/files/browser.js';
import { ChangesView } from '@diptych/client/files/changes.js';

export interface FilesOptions {
  linkFor: (machine: string | undefined) => CoreLink | undefined;
  onMessage: (text: string, tone: 'info' | 'ok' | 'error') => void;
}

type View = FileBrowser | ChangesView;

export function useFiles(opts: FilesOptions) {
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef<View | null>(null);
  const [, setVersion] = useState(0);
  const openSeq = useRef(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  /** Shows what `make` opens on a machine (undefined for this computer); true once it shows. */
  const show = useCallback(async (machine: string | undefined, make: (link: CoreLink, onChange: () => void) => Promise<View>): Promise<boolean> => {
    const { linkFor, onMessage } = optsRef.current;
    const link = linkFor(machine);
    if (!link) {
      onMessage(machine ? `There is no machine named ${machine}.` : coreMissingMessage(), 'error');
      return false;
    }
    const seq = ++openSeq.current;
    let made: View | null = null;
    try {
      made = await make(link, () => {
        if (viewRef.current === made) setVersion((v) => v + 1);
      });
    } catch (err) {
      if (seq === openSeq.current) onMessage(describeError(err, machine), 'error');
      return false;
    }
    // Something else was asked for meanwhile.
    if (seq !== openSeq.current) {
      made.close();
      return false;
    }
    viewRef.current?.close();
    viewRef.current = made;
    setView(made);
    return true;
  }, []);

  /** Opens a folder's tree; `select` is the path to start on. */
  const open = useCallback(
    (machine: string | undefined, path: string, select?: string) => show(machine, (link, onChange) => FileBrowser.open(link, path, onChange, select)),
    [show],
  );

  /** Opens the changes in the git repository a folder is in; `select` is the file to start on. */
  const openChanges = useCallback(
    (machine: string | undefined, path: string, select?: string) => show(machine, (link, onChange) => ChangesView.open(link, path, onChange, select)),
    [show],
  );

  const close = useCallback(() => {
    openSeq.current++;
    viewRef.current?.close();
    viewRef.current = null;
    setView(null);
  }, []);

  useEffect(() => () => viewRef.current?.close(), []);

  return {
    view,
    browser: view instanceof FileBrowser ? view : null,
    changes: view instanceof ChangesView ? view : null,
    open,
    openChanges,
    close,
  };
}
