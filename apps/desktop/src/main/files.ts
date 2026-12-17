// The file view for the window: a folder tree with a preview, or what changed
// in a git repository, one at a time, on this computer or on a machine. It
// only reads; nothing here writes a file.
import os from 'node:os';
import nodePath from 'node:path';
import { FileBrowser, describeError, type BrowserLink } from '@diptych/client/files/browser.js';
import { ChangesView } from '@diptych/client/files/changes.js';
import { parentPath } from '@diptych/client/files/tree.js';
import type { FilesAction, FilesKind, FilesState } from '../shared/api.js';

type View = FileBrowser | ChangesView;

/** While a view keeps changing, the window hears of it at most this often. */
const SEND_MS = 16;
/** Entries moved by page up and page down. */
const PAGE = 20;

/**
 * Where a view opens. A machine's diptych-core takes paths from its home
 * folder. Here, `~` is the home folder, and so is no path at all: a window
 * has no folder it was started in.
 */
export function folderPath(machine: string | undefined, where: string | undefined, home = os.homedir()): string {
  const fromHome = where === '~' || where?.startsWith('~/') || where?.startsWith('~\\');
  const rest = where && fromHome ? where.slice(2) : where;
  if (machine) return rest || '.';
  if (!where) return home;
  return fromHome ? nodePath.join(home, rest ?? '') : nodePath.resolve(home, where);
}

/** A folder as people know it: the home folder here as `~`. */
export function folderLabel(root: string, machine: string | undefined, home = os.homedir()): string {
  if (machine) return root;
  return root === home || root.startsWith(home + nodePath.sep) ? `~${root.slice(home.length)}` : root;
}

export class FilesHub {
  private view: View | null = null;
  private id = 0;
  private openSeq = 0;
  /** What the window last got, so a long preview or diff is sent only when it changed. */
  private sentPreview: unknown = undefined;
  private sentDiff: unknown = undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly linkOf: (machine: string | undefined) => Promise<BrowserLink>,
    private readonly send: (state: FilesState | null) => void,
    private readonly home = os.homedir(),
  ) {}

  /**
   * Opens a folder's tree, or the changes in the git repository it is in. `select` is an
   * absolute path to start on. Answers with the view, or null when something else was asked for meanwhile.
   */
  async open(kind: FilesKind, machine: string | undefined, where: string | undefined, select?: string): Promise<FilesState | null> {
    const seq = ++this.openSeq;
    const link = await this.linkOf(machine);
    const path = folderPath(machine, where, this.home);
    let made: View | null = null;
    const onChange = () => {
      if (made && this.view === made) this.schedule();
    };
    try {
      made = kind === 'tree' ? await FileBrowser.open(link, path, onChange, select) : await ChangesView.open(link, path, onChange, select);
    } catch (err) {
      // Something else was asked for meanwhile: this answer is old news.
      if (seq !== this.openSeq) return null;
      throw new Error(describeError(err, machine, kind === 'tree' ? 'show files' : 'show changes'));
    }
    if (seq !== this.openSeq) {
      made.close();
      return null;
    }
    this.view?.close();
    this.view = made;
    this.id++;
    this.sentPreview = undefined;
    this.sentDiff = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    const state = this.snapshot();
    if (state) this.send(state);
    return state;
  }

  select(path: string): void {
    this.view?.select(path);
  }

  /** Opens or closes a folder of the tree, selecting it. */
  async toggle(path: string): Promise<void> {
    const v = this.view;
    if (!(v instanceof FileBrowser)) return;
    v.select(path);
    const row = v.selectedRow();
    if (!row) return;
    if (row.folder && row.expanded) v.collapse(path);
    else if (row.folder || row.entry.kind === 'link') await v.expand(path);
  }

  async act(action: FilesAction): Promise<void> {
    const v = this.view;
    if (!v) return;
    const moves: Partial<Record<FilesAction, number>> = { up: -1, down: 1, pageUp: -PAGE, pageDown: PAGE, first: -Infinity, last: Infinity };
    const by = moves[action];
    if (by !== undefined) return v.move(Number.isFinite(by) ? by : by < 0 ? -1e9 : 1e9);
    if (action === 'refresh') return v.refresh();
    if (v instanceof FileBrowser) {
      if (action === 'left') return v.left();
      if (action === 'right') return v.right();
      if (action === 'enter') return v.activate();
      // Up a folder, with the folder it came from selected.
      if (action === 'parent') {
        const up = parentPath(v.root, v.sep);
        if (up) await this.open('tree', v.machine, up, v.root);
        return;
      }
      // The changes in the repository of the selected entry, starting on it.
      if (action === 'switch') await this.open('changes', v.machine, v.selectedFolder(), v.selected);
      return;
    }
    // The selected file in the folder tree.
    if (action === 'switch') {
      const c = v.selectedChange();
      await this.open('tree', v.machine, v.root, c ? v.absolute(c.path) : undefined);
    }
  }

  close(): void {
    this.openSeq++;
    clearTimeout(this.timer);
    this.timer = undefined;
    const v = this.view;
    this.view = null;
    if (v) {
      v.close();
      this.send(null);
    }
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => this.flush(), SEND_MS);
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const state = this.snapshot();
    if (state) this.send(state);
  }

  private snapshot(): FilesState | null {
    const v = this.view;
    if (!v) return null;
    const base = { id: this.id, machine: v.machine, root: v.root, label: folderLabel(v.root, v.machine, this.home), sep: v.sep, watching: v.watching };
    if (v instanceof FileBrowser) {
      const changed = v.preview !== this.sentPreview;
      this.sentPreview = v.preview;
      return {
        ...base,
        kind: 'tree',
        rows: v.rows(),
        selected: v.selected,
        parent: parentPath(v.root, v.sep) !== undefined,
        previewChanged: changed,
        preview: changed ? (v.preview ?? null) : null,
      };
    }
    const changed = v.diff !== this.sentDiff;
    this.sentDiff = v.diff;
    return {
      ...base,
      kind: 'changes',
      branch: v.branch,
      head: v.head,
      changes: v.changes,
      truncated: v.truncated,
      loaded: v.loaded,
      error: v.error,
      selected: v.selected,
      diffChanged: changed,
      diff: changed ? (v.diff ?? null) : null,
    };
  }
}
