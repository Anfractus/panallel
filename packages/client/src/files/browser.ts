// A folder tree on one machine, read through its diptych-core: open folders,
// the selected entry and a preview of it, kept up to date as files change.
import {
  CoreError,
  CoreErrorCode,
  WatchStream,
  type CoreChannel,
  type CoreTarget,
  type FileEntry,
  type FileReadResult,
  type FolderList,
  type WatchEvent,
} from '../terminal/core.js';
import { safeText, splitLines } from './text.js';
import { buildRows, folderOf, isInside, parentPath, sepOf, type Folder, type Row, type Sep } from './tree.js';

/** What a browser needs of a machine's link. */
export interface BrowserLink {
  readonly machine: string | undefined;
  connect(start: boolean): Promise<CoreChannel>;
  target(): CoreTarget;
}

/** The most of a file a preview reads. */
export const PREVIEW_BYTES = 1 << 20;
/** A preview waits this long after the selection moves, so passing over files reads nothing. */
const PREVIEW_DELAY_MS = 120;
/** Open folders are watched again this long after they change. */
const WATCH_DELAY_MS = 300;
/** Changes are gathered this long before folders are read again. */
const RELOAD_DELAY_MS = 100;
/** A watch that stopped is started again after this long. */
const WATCH_RETRY_MS = 3000;

export interface Preview {
  path: string;
  loading: boolean;
  lines?: string[];
  size?: number;
  /** Bytes of the file the lines hold, when that is not all of it. */
  partial?: number;
  /** The file is not text. */
  binary?: boolean;
  error?: string;
  /** The first line in view. */
  scroll: number;
}

/** A message for an error from diptych-core, safe to show; `what` is what it was for. */
export function describeError(err: unknown, machine: string | undefined, what = 'show files'): string {
  const e = err as CoreError;
  if (e?.code === CoreErrorCode.unknownMethod) {
    return machine
      ? `The diptych-core on ${machine} is too old to ${what}. Update it with: diptych-core machine update ${machine}`
      : `This diptych-core is too old to ${what}. Install the latest release.`;
  }
  const text = safeText(String(e?.message ?? err)).replace(/^diptych-core:\s*/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export class FileBrowser {
  readonly sep: Sep;
  readonly folders = new Map<string, Folder>();
  /** Open folders; the root is always open. */
  readonly expanded = new Set<string>();
  selected: string | undefined;
  preview: Preview | undefined;
  /** Changes are heard as they happen; otherwise only a refresh shows them. */
  watching = false;
  private watch: WatchStream | null = null;
  private watchPaths = new Set<string>();
  private watchTimer: NodeJS.Timeout | undefined;
  private watchSeq = 0;
  private noWatch = false;
  private toReload = new Set<string>();
  private reloadPreview = false;
  private reloadTimer: NodeJS.Timeout | undefined;
  private previewTimer: NodeJS.Timeout | undefined;
  private previewSeq = 0;
  /** Where the selection was among the entries, to stay near it when it goes away. */
  private lastIndex = 0;
  private closed = false;

  private constructor(
    private readonly link: BrowserLink,
    readonly root: string,
    private readonly onChange: () => void,
  ) {
    this.sep = sepOf(root);
  }

  /**
   * Opens a folder: absolute, or relative to the machine's home folder.
   * `select` is the entry to start on: in the folder, or deeper inside it,
   * when the folders on the way open.
   */
  static async open(link: BrowserLink, path: string, onChange: () => void, select?: string): Promise<FileBrowser> {
    const ch = await link.connect(true);
    const list = await ch.request<FolderList>('file.list', { path });
    // A diptych-core from before `path` was added: the path asked for still works.
    const b = new FileBrowser(link, list.path ?? path, onChange);
    b.folders.set(b.root, folderOf(list));
    b.expanded.add(b.root);
    if (select && isInside(select, b.root, b.sep)) {
      const way: string[] = [];
      for (let p = parentPath(select, b.sep); p && isInside(p, b.root, b.sep); p = parentPath(p, b.sep)) way.unshift(p);
      for (const p of way) {
        if (!b.entryRows().some((r) => r.path === p && r.folder)) break;
        b.expanded.add(p);
        await b.load(p);
      }
    }
    const rows = b.entryRows();
    // What is left of the path, when the file itself is gone.
    let near = select;
    while (near && !rows.some((r) => r.path === near)) near = parentPath(near, b.sep);
    b.selected = (rows.find((r) => r.path === near) ?? rows[0])?.path;
    b.lastIndex = Math.max(0, rows.findIndex((r) => r.path === b.selected));
    b.schedulePreview();
    b.scheduleWatch(0);
    return b;
  }

  get machine(): string | undefined {
    return this.link.machine;
  }

  rows(): Row[] {
    return buildRows(this.root, this.sep, this.folders, this.expanded);
  }

  private entryRows() {
    return this.rows().filter((r): r is Extract<Row, { kind: 'entry' }> => r.kind === 'entry');
  }

  selectedRow(): Extract<Row, { kind: 'entry' }> | undefined {
    return this.entryRows().find((r) => r.path === this.selected);
  }

  /**
   * The folder the selection is about: the selected folder, or the one the selected file is in.
   * Changes open there, so a repository further down the tree is found from it.
   */
  selectedFolder(): string {
    const row = this.selectedRow();
    if (!row) return this.root;
    return row.folder ? row.path : (parentPath(row.path, this.sep) ?? this.root);
  }

  select(path: string): void {
    if (this.selected === path) return;
    this.selected = path;
    this.schedulePreview();
    this.onChange();
  }

  /** Moves the selection by `delta` entries. */
  move(delta: number): void {
    const rows = this.entryRows();
    if (!rows.length) return;
    const at = rows.findIndex((r) => r.path === this.selected);
    const next = rows[Math.max(0, Math.min(rows.length - 1, (at < 0 ? 0 : at) + delta))]!;
    this.lastIndex = rows.indexOf(next);
    this.select(next.path);
  }

  /** →: opens the selected folder, or steps into it when it is open. */
  async right(): Promise<void> {
    const row = this.selectedRow();
    if (!row) return;
    if (row.folder && row.expanded) {
      const rows = this.entryRows();
      const next = rows[rows.findIndex((r) => r.path === row.path) + 1];
      if (next && isInside(next.path, row.path, this.sep)) this.select(next.path);
      return;
    }
    if (row.folder || row.entry.kind === 'link') await this.expand(row.path);
  }

  /** ←: closes the selected folder, or goes to the folder it is in. */
  left(): void {
    const row = this.selectedRow();
    if (!row) return;
    if (row.folder && row.expanded) return this.collapse(row.path);
    const parent = parentPath(row.path, this.sep);
    if (parent && parent !== this.root && this.expanded.has(parent)) this.select(parent);
  }

  /** enter: opens or closes a folder. */
  async activate(): Promise<void> {
    const row = this.selectedRow();
    if (!row) return;
    if (row.folder && row.expanded) this.collapse(row.path);
    else if (row.folder || row.entry.kind === 'link') await this.expand(row.path);
  }

  async expand(path: string): Promise<void> {
    const known = this.folders.get(path);
    this.expanded.add(path);
    if (known?.entries) {
      this.onChange();
      this.scheduleWatch();
      return void this.load(path);
    }
    this.folders.set(path, { loading: true });
    this.onChange();
    await this.load(path);
    this.scheduleWatch();
  }

  collapse(path: string): void {
    if (path === this.root) return;
    this.expanded.delete(path);
    // What was open inside it closes too, so it is not watched for nothing.
    for (const p of [...this.expanded]) if (isInside(p, path, this.sep)) this.expanded.delete(p);
    if (this.selected && isInside(this.selected, path, this.sep)) this.select(path);
    this.onChange();
    this.scheduleWatch();
  }

  /** Scrolls the preview by `delta` lines. */
  scrollPreview(delta: number): void {
    const p = this.preview;
    if (!p?.lines) return;
    const scroll = Math.max(0, Math.min(p.lines.length - 1, p.scroll + delta));
    if (scroll === p.scroll) return;
    this.preview = { ...p, scroll };
    this.onChange();
  }

  /** Reads the open folders and the preview again. */
  refresh(): void {
    for (const p of this.expanded) this.toReload.add(p);
    this.reloadPreview = true;
    this.flushReload();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.watchTimer);
    clearTimeout(this.reloadTimer);
    clearTimeout(this.previewTimer);
    this.watch?.close();
    this.watch = null;
  }

  private async request<T>(method: string, params: object): Promise<T> {
    const ch = await this.link.connect(true);
    return ch.request<T>(method, params);
  }

  private async load(path: string): Promise<void> {
    try {
      const list = await this.request<FolderList>('file.list', { path });
      if (this.closed) return;
      this.folders.set(path, folderOf(list));
    } catch (err) {
      if (this.closed) return;
      const e = err as CoreError;
      const entry = this.entryOf(path);
      if (entry?.kind === 'link' && e.code === CoreErrorCode.fileFailed && !this.folders.get(path)?.entries) {
        // A link to a file: it shows as one.
        this.folders.delete(path);
        this.expanded.delete(path);
        this.schedulePreview(0);
      } else if (e.code === CoreErrorCode.notFound && path !== this.root) {
        // Gone: the folder it was in is read again and shows what is there now.
        this.folders.delete(path);
        this.expanded.delete(path);
        const parent = parentPath(path, this.sep);
        if (parent) this.toReload.add(parent);
        this.scheduleReload();
      } else this.folders.set(path, { ...this.folders.get(path), loading: false, error: describeError(err, this.machine) });
    }
    this.keepSelection();
    this.onChange();
  }

  private entryOf(path: string): FileEntry | undefined {
    const parent = parentPath(path, this.sep);
    const name = parent === undefined ? undefined : path.slice(parent.length + (parent.endsWith(this.sep) ? 0 : 1));
    return parent === undefined ? undefined : this.folders.get(parent)?.entries?.find((e) => e.name === name);
  }

  /** The selected entry went away: select the one now in its place. */
  private keepSelection(): void {
    const rows = this.entryRows();
    const at = rows.findIndex((r) => r.path === this.selected);
    if (at >= 0) {
      this.lastIndex = at;
      return;
    }
    const next = rows[Math.min(this.lastIndex, rows.length - 1)];
    this.selected = next?.path;
    this.schedulePreview();
  }

  private schedulePreview(ms = PREVIEW_DELAY_MS): void {
    clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => {
      const row = this.selectedRow();
      if (!row || row.folder || row.entry.kind === 'folder') {
        if (this.preview) {
          this.preview = undefined;
          this.previewSeq++;
          this.onChange();
        }
        return;
      }
      void this.loadPreview(row.path, false);
    }, ms);
  }

  private async loadPreview(path: string, keepScroll: boolean): Promise<void> {
    const seq = ++this.previewSeq;
    const old = this.preview?.path === path ? this.preview : undefined;
    // While the same file is read again, it stays on screen.
    this.preview = { ...(old ?? {}), path, loading: true, scroll: keepScroll && old ? old.scroll : 0 };
    if (!old) this.onChange();
    let next: Preview;
    try {
      const r = await this.request<FileReadResult>('file.read', { path, length: PREVIEW_BYTES });
      const lines = splitLines(r.content);
      const scroll = Math.min(this.preview?.scroll ?? 0, Math.max(0, lines.length - 1));
      next = { path, loading: false, lines, size: r.size, partial: r.read < r.size ? r.read : undefined, scroll };
    } catch (err) {
      const e = err as CoreError;
      next =
        e.code === CoreErrorCode.notText
          ? { path, loading: false, binary: true, size: this.entryOf(path)?.size, scroll: 0 }
          : { path, loading: false, error: describeError(err, this.machine), scroll: 0 };
    }
    if (this.closed || seq !== this.previewSeq) return;
    this.preview = next;
    this.onChange();
  }

  // ---------- Watching ----------

  /** Watches the open folders again soon, after they changed. */
  private scheduleWatch(ms = WATCH_DELAY_MS): void {
    if (this.noWatch || this.closed) return;
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => void this.rewatch(), ms);
  }

  private async rewatch(): Promise<void> {
    const paths = [...this.expanded].filter((p) => this.folders.get(p)?.entries);
    const same = paths.length === this.watchPaths.size && paths.every((p) => this.watchPaths.has(p));
    if (this.closed || (same && this.watch?.open) || !paths.length) return;
    const seq = ++this.watchSeq;
    let stream: WatchStream;
    try {
      ({ stream } = await WatchStream.open(this.link.target(), paths, (e) => this.onWatch(e)));
    } catch (err) {
      if (this.closed || seq !== this.watchSeq) return;
      // An older diptych-core cannot watch: a refresh shows changes instead.
      if ((err as CoreError).code === CoreErrorCode.unknownMethod) this.noWatch = true;
      else this.scheduleWatch(WATCH_RETRY_MS);
      if (this.watching) {
        this.watching = false;
        this.onChange();
      }
      return;
    }
    // A newer watch was asked for meanwhile.
    if (this.closed || seq !== this.watchSeq) return stream.close();
    // The new watch is in place before the old one ends, so nothing is missed
    // in folders both watch. Folders new to it may have changed since they were read.
    const before = this.watchPaths;
    this.watch?.close();
    this.watch = stream;
    this.watchPaths = new Set(paths);
    this.watching = true;
    stream.onClose(() => {
      if (this.watch !== stream) return;
      this.watch = null;
      this.watchPaths = new Set();
      this.watching = false;
      this.onChange();
      this.scheduleWatch(WATCH_RETRY_MS);
    });
    for (const p of paths) if (!before.has(p)) this.toReload.add(p);
    // Anything may have changed while nothing watched.
    if (!before.size && this.preview) this.reloadPreview = true;
    this.scheduleReload();
    this.onChange();
  }

  private onWatch(e: WatchEvent): void {
    if (this.closed) return;
    if (e.event === 'resync') {
      for (const p of this.expanded) this.toReload.add(p);
      this.reloadPreview = true;
    } else {
      for (const p of e.paths) {
        if (this.expanded.has(p)) this.toReload.add(p);
        const parent = parentPath(p, this.sep);
        if (parent && this.expanded.has(parent)) this.toReload.add(parent);
        if (this.preview?.path === p) this.reloadPreview = true;
      }
    }
    this.scheduleReload();
  }

  private scheduleReload(): void {
    if (this.reloadTimer || this.closed) return;
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined;
      this.flushReload();
    }, RELOAD_DELAY_MS);
  }

  private flushReload(): void {
    const paths = [...this.toReload].filter((p) => this.expanded.has(p));
    this.toReload.clear();
    for (const p of paths) void this.load(p);
    if (this.reloadPreview && this.preview) void this.loadPreview(this.preview.path, true);
    this.reloadPreview = false;
  }
}
