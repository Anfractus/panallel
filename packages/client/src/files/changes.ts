// What changed in a git repository on one machine, since the last commit:
// the files, and the changes in the selected one. Git runs through the
// machine's diptych-core, on a connection of its own so a slow command never
// holds up the terminals, and the view keeps up as files change.
import os from 'node:os';
import nodePath from 'node:path';
import {
  CoreChannel,
  CoreErrorCode,
  WatchStream,
  type CoreError,
  type FileReadResult,
  type WatchEvent,
} from '../terminal/core.js';
import { PREVIEW_BYTES, describeError, type BrowserLink } from './browser.js';
import { EMPTY_TREE, addedFile, gitArgv, parseDiff, parseNumstat, parseStatus, withCounts, type Change, type FileDiff } from './git.js';
import { safeText, splitLines } from './text.js';
import { isInside, joinPath, parentPath, sepOf, type Sep } from './tree.js';

/** What `command.run` answers. */
interface RunResult {
  exit_code?: number;
  timed_out: boolean;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
}

/** Changes heard of are gathered this long before git is asked again. */
const STATUS_DELAY_MS = 200;
/** Git is asked at most this often. */
const STATUS_GAP_MS = 500;
/** Git is also asked this often, for changes no watch sees, such as files in new folders. */
const POLL_MS = 5000;
/** …and this often while nothing is watched. */
const POLL_UNWATCHED_MS = 2000;
/** A diff is read this long after the selection moves, so passing over files reads nothing. */
const DIFF_DELAY_MS = 120;
const DIFF_BYTES = 4 << 20;
const STATUS_BYTES = 8 << 20;
const GIT_TIMEOUT_MS = 30000;
const WATCH_RETRY_MS = 3000;
/** The most folders watched at once. */
const MAX_WATCHED = 200;

export interface DiffView {
  /** The change it shows. */
  path: string;
  loading: boolean;
  diff?: FileDiff;
  binary?: boolean;
  /** Only the start of it is shown. */
  truncated?: boolean;
  error?: string;
  /** Why there are no lines to show, when that is no error. */
  note?: string;
  /** The first row in view. */
  scroll: number;
}

/** A path as people know it: the home folder of this computer as `~`. */
function shown(path: string, machine: string | undefined): string {
  if (machine) return path === '.' ? 'The home folder' : path;
  const home = os.homedir();
  return path === home || path.startsWith(home + nodePath.sep) ? `~${path.slice(home.length)}` : path;
}

/** Why git failed, from what it wrote, safe to show. */
function gitError(r: RunResult): string {
  if (r.timed_out) return 'Git took too long to answer.';
  const line = r.stderr.split('\n').map((s) => s.trim()).find(Boolean);
  if (!line) return `Git ended with exit code ${r.exit_code ?? 'unknown'}.`;
  const text = safeText(line.replace(/^(fatal|error):\s*/i, ''));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function describe(err: unknown, machine: string | undefined): string {
  const e = err as CoreError;
  if (e?.code === CoreErrorCode.startFailed && /^(diptych-core:\s*)?cannot find git\b/.test(String(e.message))) {
    return `Git is not installed ${machine ? `on ${machine}` : 'on this computer'}.`;
  }
  return describeError(err, machine, 'show changes');
}

/** Paths git gives are relative, with `/`, on every system. */
function nativeOf(path: string, sep: Sep): string {
  return sep === '\\' ? path.replace(/\//g, '\\') : path;
}

export class ChangesView {
  readonly sep: Sep;
  branch: string | undefined;
  /** The commit checked out; undefined before the first commit. */
  head: string | undefined;
  changes: Change[] = [];
  /** More changes than git's answer could hold. */
  truncated = false;
  /** Git was asked at least once. */
  loaded = false;
  error: string | undefined;
  selected: string | undefined;
  diff: DiffView | undefined;
  /** Changes are heard as they happen; otherwise git is asked every few seconds. */
  watching = false;
  private chan: CoreChannel;
  private emptyTree: string | undefined;
  private reading = false;
  private again = false;
  private lastRead = 0;
  private statusTimer: NodeJS.Timeout | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private diffTimer: NodeJS.Timeout | undefined;
  private diffSeq = 0;
  /** The selected file was heard to change. */
  private diffStale = false;
  private watch: WatchStream | null = null;
  private watchKey = '';
  private watchTimer: NodeJS.Timeout | undefined;
  private watchSeq = 0;
  private noWatch = false;
  /** A watch of every changed file's folder failed: only the top folders are watched. */
  private watchFew = false;
  private lastIndex = 0;
  private wanted: string | undefined;
  private closed = false;

  private constructor(
    private readonly link: BrowserLink,
    readonly root: string,
    private readonly gitDir: string,
    chan: CoreChannel,
    private readonly onChange: () => void,
  ) {
    this.sep = sepOf(root);
    this.chan = chan;
  }

  /**
   * Opens the repository `folder` is in: absolute, or relative to the
   * machine's home folder. `select` is the absolute path of a file to start on.
   */
  static async open(link: BrowserLink, folder: string, onChange: () => void, select?: string): Promise<ChangesView> {
    // The server is started, and the way to reach it is known, before a connection of its own.
    await link.connect(true);
    const chan = await CoreChannel.open(link.target(), { start: true });
    try {
      const r = await run(chan, folder, ['rev-parse', '--show-toplevel', '--absolute-git-dir']);
      if (r.exit_code !== 0) {
        if (/not a git repository/i.test(r.stderr)) {
          throw new Error(`${shown(folder, link.machine)}${link.machine ? ` on ${link.machine}` : ''} is not in a git repository.`);
        }
        throw new Error(gitError(r));
      }
      const [top, dir] = r.stdout.split('\n').map((s) => s.trim());
      // Inside the repository's own folder, or one without files.
      if (!top || !dir) throw new Error(`${shown(folder, link.machine)} is not in a git working folder.`);
      const sep = sepOf(top);
      const view = new ChangesView(link, nativeOf(top, sep), nativeOf(dir, sep), chan, onChange);
      view.wanted = select;
      await view.readStatus();
      view.schedulePoll();
      return view;
    } catch (err) {
      chan.close();
      throw err instanceof Error && !(err as CoreError).code ? err : new Error(describe(err, link.machine));
    }
  }

  get machine(): string | undefined {
    return this.link.machine;
  }

  /** A change's file, as an absolute path of its machine. */
  absolute(path: string): string {
    return joinPath(this.root, nativeOf(path, this.sep), this.sep);
  }

  /** Windows does not tell `C:\Code` from `c:\code`. */
  private samePath(a: string, b: string): boolean {
    return this.sep === '\\' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  selectedChange(): Change | undefined {
    return this.changes.find((c) => c.path === this.selected);
  }

  select(path: string): void {
    if (this.selected === path) return;
    this.selected = path;
    this.lastIndex = Math.max(0, this.changes.findIndex((c) => c.path === path));
    this.scheduleDiff();
    this.onChange();
  }

  /** Moves the selection by `delta` files. */
  move(delta: number): void {
    if (!this.changes.length) return;
    const at = this.changes.findIndex((c) => c.path === this.selected);
    const next = this.changes[Math.max(0, Math.min(this.changes.length - 1, (at < 0 ? 0 : at) + delta))]!;
    this.select(next.path);
  }

  /** Scrolls the diff by `delta` rows, of `total`. */
  scrollDiff(delta: number, total: number): void {
    const d = this.diff;
    if (!d) return;
    const scroll = Math.max(0, Math.min(Math.max(0, total - 1), d.scroll + delta));
    if (scroll === d.scroll) return;
    this.diff = { ...d, scroll };
    this.onChange();
  }

  /** Asks git again, and reads the selected file's changes again. */
  refresh(): void {
    this.diffStale = true;
    void this.readStatus();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.statusTimer);
    clearTimeout(this.pollTimer);
    clearTimeout(this.diffTimer);
    clearTimeout(this.watchTimer);
    this.watch?.close();
    this.watch = null;
    this.chan.close();
  }

  // ---------- Git ----------

  private async channel(): Promise<CoreChannel> {
    if (!this.chan.open) this.chan = await CoreChannel.open(this.link.target(), { start: false });
    return this.chan;
  }

  private async git(args: string[], maxOutput = 1 << 20): Promise<RunResult> {
    return run(await this.channel(), this.root, args, maxOutput);
  }

  /** What to compare with: the commit checked out, or nothing before the first one. */
  private async base(head: string | undefined): Promise<string> {
    if (head) return head;
    if (!this.emptyTree) {
      const r = await this.git(['rev-parse', '--show-object-format']);
      this.emptyTree = r.stdout.trim() === 'sha256' ? EMPTY_TREE.sha256 : EMPTY_TREE.sha1;
    }
    return this.emptyTree;
  }

  /** Asks git what changed; asked again while it answers, it asks once more after. */
  private async readStatus(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    try {
      do {
        this.again = false;
        this.lastRead = Date.now();
        await this.readStatusOnce();
      } while (this.again && !this.closed);
    } finally {
      this.reading = false;
    }
  }

  private async readStatusOnce(): Promise<void> {
    let changes: Change[];
    let head: string | undefined;
    let branch: string | undefined;
    let truncated: boolean;
    try {
      const s = await this.git(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--find-renames'], STATUS_BYTES);
      if (s.exit_code !== 0) throw new Error(gitError(s));
      const status = parseStatus(s.stdout);
      head = status.head;
      branch = status.branch;
      truncated = s.stdout_truncated;
      const n = await this.git(['diff', '--numstat', '-z', '--find-renames', '--no-ext-diff', '--no-textconv', await this.base(head), '--'], STATUS_BYTES);
      changes = withCounts(status.changes, n.exit_code === 0 ? parseNumstat(n.stdout) : new Map());
    } catch (err) {
      if (this.closed) return;
      this.error = err instanceof Error && !(err as CoreError).code ? err.message : describe(err, this.machine);
      this.loaded = true;
      this.onChange();
      return;
    }
    if (this.closed) return;
    const before = this.selectedChange();
    const headMoved = this.loaded && head !== this.head;
    this.error = undefined;
    this.loaded = true;
    this.head = head;
    this.branch = branch;
    this.truncated = truncated;
    this.changes = changes;
    this.keepSelection();
    const now = this.selectedChange();
    const same = before && now && before.path === now.path && JSON.stringify(before) === JSON.stringify(now);
    if (!same || headMoved || this.diffStale || this.diff?.error) {
      this.diffStale = false;
      this.scheduleDiff(!before || before.path === now?.path ? 0 : DIFF_DELAY_MS);
    }
    this.scheduleWatch();
    this.onChange();
  }

  /** The selected file went away: select the one now in its place. */
  private keepSelection(): void {
    const wanted = this.wanted;
    this.wanted = undefined;
    const pick = wanted ? this.changes.find((c) => this.samePath(this.absolute(c.path), wanted) || (c.from && this.samePath(this.absolute(c.from), wanted))) : undefined;
    if (pick) this.selected = pick.path;
    const at = this.changes.findIndex((c) => c.path === this.selected);
    if (at >= 0) {
      this.lastIndex = at;
      return;
    }
    this.selected = this.changes[Math.min(this.lastIndex, this.changes.length - 1)]?.path;
  }

  private scheduleDiff(ms = DIFF_DELAY_MS): void {
    clearTimeout(this.diffTimer);
    this.diffTimer = setTimeout(() => void this.loadDiff(), ms);
  }

  private async loadDiff(): Promise<void> {
    const c = this.selectedChange();
    if (!c) {
      if (this.diff) {
        this.diff = undefined;
        this.diffSeq++;
        this.onChange();
      }
      return;
    }
    const seq = ++this.diffSeq;
    const old = this.diff?.path === c.path ? this.diff : undefined;
    // While the same file is read again, its changes stay on screen.
    this.diff = { ...(old ?? {}), path: c.path, loading: true, scroll: old?.scroll ?? 0 };
    if (!old) this.onChange();
    let next: DiffView;
    try {
      if (c.kind === 'untracked' && c.path.endsWith('/')) {
        // Git lists a folder only when it holds a repository of its own.
        next = { path: c.path, loading: false, note: 'A folder with a git repository of its own.', scroll: 0 };
      } else if (c.kind === 'untracked') {
        // Git does not know the file yet: all of it is new.
        const ch = await this.channel();
        const r = await ch.request<FileReadResult>('file.read', { path: this.absolute(c.path), length: PREVIEW_BYTES });
        next = { path: c.path, loading: false, diff: addedFile(splitLines(r.content)), truncated: r.read < r.size, scroll: 0 };
      } else {
        const paths = c.from ? [c.from, c.path] : [c.path];
        const r = await this.git(
          ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '-U3', await this.base(this.head), '--', ...paths],
          DIFF_BYTES,
        );
        if (r.exit_code !== 0) throw new Error(gitError(r));
        const diff = parseDiff(r.stdout);
        next = { path: c.path, loading: false, diff, binary: diff.binary, truncated: r.stdout_truncated, scroll: 0 };
      }
      next.scroll = old?.scroll ?? 0;
    } catch (err) {
      const e = err as CoreError;
      next =
        e.code === CoreErrorCode.notText
          ? { path: c.path, loading: false, binary: true, scroll: 0 }
          : { path: c.path, loading: false, error: e.code ? describe(err, this.machine) : (err as Error).message, scroll: 0 };
    }
    if (this.closed || seq !== this.diffSeq) return;
    this.diff = next;
    this.onChange();
  }

  // ---------- Keeping up ----------

  private schedulePoll(): void {
    if (this.closed) return;
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(
      () => {
        void this.readStatus().finally(() => this.schedulePoll());
      },
      this.watching ? POLL_MS : POLL_UNWATCHED_MS,
    );
  }

  /** Asks git again soon, after something changed. */
  private scheduleStatus(): void {
    if (this.statusTimer || this.closed) return;
    const wait = Math.max(STATUS_DELAY_MS, this.lastRead + STATUS_GAP_MS - Date.now());
    this.statusTimer = setTimeout(() => {
      this.statusTimer = undefined;
      void this.readStatus();
    }, wait);
  }

  /**
   * The folders to watch: the top folder, git's own folder (its index and
   * branches change there), and the folder of every changed file.
   */
  private watchPaths(): string[] {
    const paths = new Set([this.root, this.gitDir]);
    if (!this.watchFew) {
      for (const c of this.changes) {
        if (paths.size >= MAX_WATCHED) break;
        if (c.kind === 'deleted') continue;
        const parent = parentPath(this.absolute(c.path), this.sep);
        if (parent && isInside(parent, this.root, this.sep)) paths.add(parent);
      }
    }
    return [...paths];
  }

  private scheduleWatch(ms = 0): void {
    if (this.noWatch || this.closed) return;
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => void this.rewatch(), ms);
  }

  private async rewatch(): Promise<void> {
    const paths = this.watchPaths();
    const key = paths.slice().sort().join('\0');
    if (this.closed || (key === this.watchKey && this.watch?.open)) return;
    const seq = ++this.watchSeq;
    let stream: WatchStream;
    try {
      ({ stream } = await WatchStream.open(this.link.target(), paths, (e) => this.onWatch(e)));
    } catch (err) {
      if (this.closed || seq !== this.watchSeq) return;
      const code = (err as CoreError).code;
      // An older diptych-core cannot watch: git is asked every few seconds instead.
      if (code === CoreErrorCode.unknownMethod) this.noWatch = true;
      else if (code === CoreErrorCode.notFound && !this.watchFew) {
        // A folder went away meanwhile; the top folders still tell of changes.
        this.watchFew = true;
        this.scheduleWatch();
      } else this.scheduleWatch(WATCH_RETRY_MS);
      if (this.watching) {
        this.watching = false;
        this.schedulePoll();
        this.onChange();
      }
      return;
    }
    if (this.closed || seq !== this.watchSeq) return stream.close();
    // The new watch is in place before the old one ends, so nothing is missed.
    const was = this.watching;
    this.watch?.close();
    this.watch = stream;
    this.watchKey = key;
    this.watchFew = false;
    this.watching = true;
    stream.onClose(() => {
      if (this.watch !== stream) return;
      this.watch = null;
      this.watchKey = '';
      this.watching = false;
      this.schedulePoll();
      this.onChange();
      this.scheduleWatch(WATCH_RETRY_MS);
    });
    // Anything may have changed while nothing watched.
    if (!was) {
      this.diffStale = true;
      this.scheduleStatus();
      this.schedulePoll();
      this.onChange();
    }
  }

  private onWatch(e: WatchEvent): void {
    if (this.closed) return;
    const selected = this.selected === undefined ? undefined : this.absolute(this.selected);
    if (e.event === 'resync' || (selected && e.paths.includes(selected))) this.diffStale = true;
    this.scheduleStatus();
  }
}

/** Runs git in `cwd` on a machine, through its diptych-core. */
function run(ch: CoreChannel, cwd: string, args: string[], maxOutput = 1 << 20): Promise<RunResult> {
  // English messages, so git's answers can be understood.
  return ch.request<RunResult>('command.run', { argv: gitArgv(args), cwd, timeout_ms: GIT_TIMEOUT_MS, max_output: maxOutput, env: { LC_ALL: 'C' } });
}

