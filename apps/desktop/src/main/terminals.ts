// Terminals for the window: one link per diptych-core (this computer and each
// machine), the list of terminals, and the one terminal on screen. Terminals
// live in diptych-core; closing the window leaves them running.
import os from 'node:os';
import path from 'node:path';
import { activityOf, needsAttention } from '@diptych/client/terminal/activity.js';
import { Attachment, CoreErrorCode, coreMissingMessage, findCore, type CoreCommand, type CoreError, type ProgramStatus } from '@diptych/client/terminal/core.js';
import { addToUserPath, coreAsset, coreInstallDir, coreVersion, installCommand, installCore, INSTALL_GUIDE, putCoreOnPath, type InstallProgress } from '@diptych/client/terminal/install.js';
import { CoreLink, listMachines, type Term, type TermRef } from '@diptych/client/terminal/link.js';
import { HISTORY_LINES, type AttachResult, type CoreAbsent, type TermEvent, type TermGroup, type Tone } from '../shared/api.js';

export interface HubHandlers {
  list: (groups: TermGroup[]) => void;
  term: (event: TermEvent) => void;
  notice: (text: string, tone: Tone) => void;
  /** A program in a terminal just finished, failed or started waiting for the user. */
  activity: (terminal: Term, status: ProgramStatus, shown: boolean) => void;
}

const POLL_MS = 2000;
/** The list of machines is read again this often, and at most this often when asked. */
const MACHINES_MS = 60000;
const MACHINES_AGAIN_MS = 5000;
/** Output is passed on in batches; a busy program writes many small pieces. */
const BATCH_MS = 4;
const BATCH_BYTES = 256 * 1024;

const here = (machine: string | undefined) => (machine ? ` on ${machine}` : '');

interface Shown {
  ref: TermRef;
  seq: number;
  ended: boolean;
}

export interface InstallHow {
  /** The folder with the release's files: the latest release when left out. */
  from?: string;
  onProgress?: (p: InstallProgress) => void;
  /** Reads the installed program's version; fails when it does not start. */
  version?: (file: string) => Promise<string>;
  /** Puts the install folder on the user's PATH (Windows). */
  addToPath?: (dir: string) => Promise<boolean>;
}

export class TerminalHub {
  private coreCmd: CoreCommand | undefined;
  /** diptych-core is looked for again until it is there, unless the hub was given one (or none). */
  private readonly looks: boolean;
  private installing: Promise<string> | null = null;
  private readonly links = new Map<string, CoreLink>();
  /** Per link and terminal, the newest status already seen, so each one is told once. */
  private readonly noted = new Map<string, Map<string, number>>();
  /** Per link, terminals already told about as waiting to run again. */
  private readonly waitingNoted = new Map<string, Set<string>>();
  private machinesRead = 0;
  private machinesBusy: Promise<void> | null = null;
  private shown: Shown | null = null;
  private att: Attachment | null = null;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private flushTimer: NodeJS.Timeout | undefined;
  private readonly timer: NodeJS.Timeout;
  private resuming = false;

  private readonly env: NodeJS.ProcessEnv;

  /** `core`: how to run diptych-core; found on this computer when left out, none when null. */
  constructor(
    private readonly on: HubHandlers,
    opts: { core?: CoreCommand | null; env?: NodeJS.ProcessEnv } = {},
  ) {
    this.env = opts.env ?? process.env;
    this.looks = opts.core === undefined;
    const core = this.looks ? findCore(this.env) : (opts.core ?? undefined);
    if (core) this.useCore(core);
    this.timer = setInterval(() => this.tick(), POLL_MS);
  }

  /** How diptych-core is run, when it is there. */
  get core(): CoreCommand | undefined {
    return this.coreCmd;
  }

  /** Runs terminals through `core` from now on. */
  private useCore(core: CoreCommand): void {
    this.coreCmd = core;
    // Terminals started from now on find the same diptych-core. (On Windows a
    // terminal's PATH comes from the user's saved settings, which installing
    // diptych-core updates.)
    if (this.looks) putCoreOnPath(core.file, this.env);
    this.links.set('', new CoreLink(core, undefined, (l) => this.changed(l)));
  }

  /** diptych-core turned up: show its terminals. */
  private found(core: CoreCommand): void {
    this.useCore(core);
    this.links.get('')?.refresh();
    this.on.list(this.groups());
  }

  /** Why there are no terminals, or null when diptych-core is there. Looks for it again first. */
  missing(): CoreAbsent | null {
    if (!this.coreCmd && this.looks) {
      const core = findCore(this.env);
      if (core) this.found(core);
    }
    if (this.coreCmd) return null;
    return {
      message: coreMissingMessage(this.env),
      canInstall: this.canInstall(),
      folder: coreInstallDir(this.env),
      command: installCommand(),
      guide: INSTALL_GUIDE,
    };
  }

  private canInstall(): boolean {
    return this.looks && !this.env.DIPTYCH_CORE && coreAsset() !== undefined;
  }

  /**
   * Installs diptych-core from its latest release and runs terminals through
   * it. Resolves to what to tell the user. One install at a time.
   */
  install(how: InstallHow = {}): Promise<string> {
    if (this.coreCmd) return Promise.resolve('diptych-core is already installed.');
    if (!this.canInstall()) return Promise.reject(new Error(coreMissingMessage(this.env)));
    this.installing ??= this.installNow(how).finally(() => {
      this.installing = null;
    });
    return this.installing;
  }

  private async installNow(how: InstallHow): Promise<string> {
    const { file } = await installCore({ from: how.from, env: this.env, onProgress: how.onProgress });
    const dir = path.dirname(file);
    let version: string;
    try {
      version = await (how.version ?? coreVersion)(file);
    } catch {
      throw new Error(
        process.platform === 'win32'
          ? `diptych-core is in ${dir}, but Windows did not let it start. If Smart App Control is on, it blocks diptych-core, which is not code-signed yet.`
          : `diptych-core is in ${dir}, but it did not start on this computer.`,
      );
    }
    // So diptych-core runs from any terminal too. Not having it there is no failure.
    if (!this.env.DIPTYCH_CORE_NO_PATH) await (how.addToPath ?? addToUserPath)(dir).catch(() => false);
    if (!this.coreCmd) this.found({ file });
    return `${version} is installed.`;
  }

  groups(): TermGroup[] {
    return [...this.links.values()].map((l) => ({ machine: l.machine, state: l.state, error: l.error, terminals: l.terminals }));
  }

  /** Looks for terminals again, on this computer and every machine, without starting a server. */
  refresh(): void {
    for (const link of this.links.values()) link.refresh();
    if (Date.now() - this.machinesRead >= MACHINES_AGAIN_MS) void this.loadMachines();
  }

  /** The link to a machine's diptych-core (undefined for this computer), reading the list of machines if it is new. */
  async link(machine: string | undefined): Promise<CoreLink> {
    if (!this.core) throw new Error(coreMissingMessage(this.env));
    if (machine && !this.links.has(machine)) await this.loadMachines();
    const link = this.links.get(machine ?? '');
    if (!link) throw new Error(`There is no machine named ${machine}. Add one with: diptych-core machine add user@host`);
    return link;
  }

  /** Starts a terminal: in the home folder here, or in the home folder of a machine. */
  async create(machine: string | undefined, size: { cols: number; rows: number }): Promise<TermRef> {
    const link = await this.link(machine);
    try {
      if (machine && !link.open) this.on.notice(`Connecting to ${machine}…`, 'info');
      const ch = await link.connect(true);
      const info = await ch.start(machine ? size : { ...size, cwd: os.homedir() });
      await link.readList();
      return machine ? { machine, id: info.id } : { id: info.id };
    } catch (err) {
      throw new Error(machine && link.state === 'unreachable' ? `Could not reach ${machine}: ${link.error}` : (err as Error).message);
    }
  }

  /** Puts a terminal on screen: its screen comes first, then what it writes. */
  async attach(seq: number, ref: TermRef, size: { cols: number; rows: number }): Promise<AttachResult> {
    this.detach();
    const link = this.links.get(ref.machine ?? '');
    if (!link) throw new Error(this.core ? `There is no machine named ${ref.machine}.` : coreMissingMessage(this.env));
    const shown: Shown = { ref, seq, ended: false };
    this.shown = shown;
    const listed = link.terminals.find((t) => t.id === ref.id);
    if (listed?.waiting) return { state: 'waiting', info: listed };
    const att = await Attachment.open(
      link.target(),
      ref.id,
      size,
      {
        onData: (data) => {
          if (this.shown === shown) this.queue(data);
        },
        onExit: (exitCode) => {
          if (this.shown !== shown) return;
          shown.ended = true;
          this.flush();
          this.on.term({ kind: 'exit', seq, exitCode });
        },
      },
      // What the program wrote before comes too, so the window can scroll back through it.
      { history: HISTORY_LINES },
    );
    if (this.shown !== shown) {
      att.detach();
      throw new Error('Another terminal was opened.');
    }
    this.att = att;
    att.onClose(() => {
      if (this.att !== att) return;
      this.att = null;
      if (this.shown === shown && !shown.ended) {
        this.flush();
        this.on.term({ kind: 'lost', seq });
        this.on.notice(`Lost the connection to the terminal${here(ref.machine)}.`, 'error');
      }
    });
    const info: Term = { ...att.info, machine: ref.machine };
    return info.status === 'exited' ? { state: 'ended', info, exitCode: info.exit_code ?? null } : { state: 'running', info };
  }

  input(data: string, binary: boolean): void {
    this.att?.write(binary ? Buffer.from(data, 'latin1') : data);
  }

  resize(size: { cols: number; rows: number }): void {
    this.att?.resize(size.cols, size.rows);
  }

  /** Stops showing the terminal; it keeps running. */
  detach(): void {
    this.shown = null;
    this.pending = [];
    this.pendingBytes = 0;
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const att = this.att;
    this.att = null;
    att?.detach();
  }

  /** Ends a terminal's program and removes it. */
  async kill(ref: TermRef): Promise<void> {
    const link = this.links.get(ref.machine ?? '');
    if (!link) return;
    const ch = await link.connect(false);
    if (this.isShown(ref)) this.detach();
    await ch.kill(ref.id);
    await link.readList();
    this.on.notice('Terminal closed.', 'ok');
  }

  /** Runs a terminal that came back after a restart: its program again, or a shell in its folder. */
  async resume(ref: TermRef, shell: boolean): Promise<void> {
    if (this.resuming) return;
    const link = this.links.get(ref.machine ?? '');
    if (!link) return;
    this.resuming = true;
    try {
      const ch = await link.connect(false);
      try {
        await ch.resume(ref.id, shell);
      } catch (err) {
        if ((err as CoreError).code !== CoreErrorCode.notWaiting) throw err;
      }
      await link.readList();
    } finally {
      this.resuming = false;
    }
  }

  close(): void {
    clearInterval(this.timer);
    this.detach();
    for (const link of this.links.values()) link.close();
    this.links.clear();
  }

  private isShown(ref: TermRef): boolean {
    const s = this.shown;
    return Boolean(s && s.ref.id === ref.id && s.ref.machine === ref.machine);
  }

  private queue(data: Buffer): void {
    this.pending.push(data);
    this.pendingBytes += data.length;
    if (this.pendingBytes >= BATCH_BYTES) this.flush();
    else this.flushTimer ??= setTimeout(() => this.flush(), BATCH_MS);
  }

  private flush(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const s = this.shown;
    if (!s || !this.pending.length) return;
    const data = this.pending.length === 1 ? this.pending[0]! : Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    this.on.term({ kind: 'data', seq: s.seq, data });
  }

  /** A link's list or state changed: tell about what needs the user, then pass the list on. */
  private changed(link: CoreLink): void {
    const key = link.machine ?? '';
    if (this.links.get(key) !== link) return;
    // Tell about states that started since the last look. A terminal seen for
    // the first time is only noted: what it did before is old news.
    const seen = this.noted.get(key) ?? new Map<string, number>();
    const now = new Map<string, number>();
    for (const t of link.terminals) {
      const a = activityOf(t);
      const before = seen.get(t.id);
      now.set(t.id, Math.max(before ?? 0, a?.since ?? 0));
      if (a && before !== undefined && a.since > before && needsAttention(a.state)) this.on.activity(t, a, this.isShown(t));
    }
    this.noted.set(key, now);
    const told = this.waitingNoted.get(key) ?? new Set<string>();
    const waiting = link.terminals.filter((t) => t.waiting).map((t) => t.id);
    const fresh = waiting.filter((id) => !told.has(id)).length;
    this.waitingNoted.set(key, new Set(waiting));
    if (fresh > 0) {
      const after = link.machine ? `after ${link.machine} restarted` : 'after the restart';
      this.on.notice(fresh === 1 ? `A terminal came back ${after}; open it to run it again.` : `${fresh} terminals came back ${after}; open one to run it again.`, 'info');
    }
    // The terminal on screen is no longer listed: it was closed elsewhere.
    const s = this.shown;
    if (s && (s.ref.machine ?? '') === key && link.open && !link.terminals.some((t) => t.id === s.ref.id)) {
      const seqNo = s.seq;
      this.detach();
      this.on.term({ kind: 'closed', seq: seqNo });
      this.on.notice(`The terminal${here(link.machine)} was closed.`, 'info');
    }
    this.on.list(this.groups());
  }

  private tick(): void {
    for (const link of this.links.values()) link.tick();
    if (Date.now() - this.machinesRead >= MACHINES_MS) void this.loadMachines();
  }

  /** Reads the list of machines again and keeps a link to each. */
  private loadMachines(): Promise<void> {
    const core = this.core;
    if (!core) return Promise.resolve();
    if (this.machinesBusy) return this.machinesBusy;
    this.machinesRead = Date.now();
    const busy = listMachines(core)
      .then((names) => {
        if (!names) return;
        let changed = false;
        for (const [key, link] of [...this.links]) {
          if (!key || names.includes(key)) continue;
          link.close();
          this.links.delete(key);
          this.noted.delete(key);
          this.waitingNoted.delete(key);
          changed = true;
          if (this.shown?.ref.machine === key) {
            const seqNo = this.shown.seq;
            this.detach();
            this.on.term({ kind: 'closed', seq: seqNo });
            this.on.notice(`The machine ${key} was removed.`, 'info');
          }
        }
        for (const name of names) {
          if (this.links.has(name)) continue;
          const link = new CoreLink(core, name, (l) => this.changed(l));
          this.links.set(name, link);
          changed = true;
          link.refresh();
        }
        if (changed) this.on.list(this.groups());
      })
      .finally(() => {
        this.machinesBusy = null;
      });
    this.machinesBusy = busy;
    return busy;
  }
}
