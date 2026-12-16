// One panallel-core to talk to: the one on this computer, or one on a machine
// that panallel-core reaches over SSH (`--on <machine>`). A link keeps a
// connection for requests, hears about changes, and keeps the list of terminals.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { CoreChannel, CoreError, EventStream, Mux, type CoreCommand, type CoreEvent, type CoreTarget, type TerminalInfo } from './core.js';

/** A terminal and the machine it runs on. */
export interface Term extends TerminalInfo {
  /** Set by the app: the machine's name, or undefined for this computer. */
  machine?: string;
}

/** Which terminal: the machine it runs on (undefined for this computer) and its id there. */
export interface TermRef {
  machine?: string;
  id: string;
}

/** A key for a terminal that is unique across machines. */
export function termKey(t: TermRef): string {
  return t.machine ? `${t.machine}/${t.id}` : t.id;
}

/**
 * `connecting`: the first look is still going on. `stopped`: no server is running
 * there. `unreachable`: the machine could not be reached.
 */
export type LinkState = 'connecting' | 'ready' | 'stopped' | 'unreachable';

/** The same rule panallel-core has for machine names. */
const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** With events coming in, the list is still read again this often, to be safe. */
const EVENTS_POLL_MS = 15000;
/** The least time between two looks for the server when asked to look again. */
const LOOK_AGAIN_MS = 3000;
const REMOTE_LOOK_AGAIN_MS = 10000;
/** A machine that could not be reached is tried again this often. */
const REMOTE_RETRY_MS = 30000;
/** A lost connection to a machine is tried again after this long. */
const REMOTE_LOST_MS = 2000;

export class CoreLink {
  /** How to run panallel-core for this link; see also target(). */
  readonly cmd: CoreCommand;
  terminals: Term[] = [];
  state: LinkState = 'connecting';
  /** Why the machine could not be reached. */
  error: string | undefined;
  private chan: CoreChannel | null = null;
  private events: EventStream | null = null;
  private eventsBusy = false;
  private eventsTry = 0;
  /** This panallel-core does not send events. */
  private noEvents = false;
  private lastRead = 0;
  private lastTry = 0;
  /** When to look for the server again by itself; 0 for never. */
  private retryAt = 0;
  private pending: Promise<CoreChannel> | null = null;
  private listKey = '';
  private closed = false;
  /** A machine's connections all go over one SSH connection. */
  private mux: Mux | null = null;
  /** The machine's panallel-core is too old for that: one SSH connection each. */
  private noMux = false;

  constructor(
    core: CoreCommand,
    readonly machine: string | undefined,
    private readonly onChange: (link: CoreLink) => void,
  ) {
    this.cmd = machine ? { file: core.file, args: [...(core.args ?? []), '--on', machine] } : core;
  }

  get open(): boolean {
    return Boolean(this.chan?.open);
  }

  /** Where new connections go. */
  target(): CoreTarget {
    if (!this.machine || this.noMux || this.closed) return this.cmd;
    if (!this.mux?.open) this.mux = new Mux(this.cmd);
    return this.mux;
  }

  /** Connects for requests; `start` also starts the server when it is not running. */
  connect(start: boolean): Promise<CoreChannel> {
    if (this.chan?.open) return Promise.resolve(this.chan);
    if (this.closed) return Promise.reject(new CoreError(`The machine ${this.machine} was removed.`, 'closed'));
    // One try at a time; a start waits for a look in progress, then starts if it found nothing.
    const busy = this.pending;
    if (busy) return start ? busy.catch(() => this.connect(true)) : busy;
    const attempt = this.attempt(start).finally(() => {
      if (this.pending === attempt) this.pending = null;
    });
    this.pending = attempt;
    return attempt;
  }

  private async attempt(start: boolean): Promise<CoreChannel> {
    this.lastTry = Date.now();
    let ch: CoreChannel;
    try {
      ch = await CoreChannel.open(this.target(), { start });
    } catch (err) {
      const e = err as CoreError;
      if (e.code === 'unsupported' && !this.noMux) {
        this.noMux = true;
        return this.attempt(start);
      }
      if (!this.closed) {
        const unreachable = Boolean(this.machine) && e.code !== 'not-running';
        this.state = unreachable ? 'unreachable' : 'stopped';
        this.error = unreachable ? e.message.replace(/^panallel-core:\s*/, '') : undefined;
        this.retryAt = unreachable ? Date.now() + REMOTE_RETRY_MS : 0;
        this.onChange(this);
      }
      throw err;
    }
    if (this.closed) {
      ch.close();
      throw new CoreError(`The machine ${this.machine} was removed.`, 'closed');
    }
    this.chan = ch;
    this.state = 'ready';
    this.error = undefined;
    this.retryAt = 0;
    ch.onClose(() => {
      if (this.chan !== ch) return;
      this.chan = null;
      this.events?.close();
      this.events = null;
      this.state = 'stopped';
      // The server may have stopped, or the network went away: a machine is looked at again soon.
      this.retryAt = this.machine && !this.closed ? Date.now() + REMOTE_LOST_MS : 0;
      this.setTerminals([]);
      this.onChange(this);
    });
    this.onChange(this);
    await this.readList();
    void this.openEvents();
    return ch;
  }

  /** Reads the list of terminals again. */
  async readList(): Promise<void> {
    const ch = this.chan;
    if (!ch?.open) return;
    this.lastRead = Date.now();
    try {
      this.setTerminals(await ch.list());
    } catch {
      // the channel reports its own end
    }
  }

  private setTerminals(list: TerminalInfo[]): void {
    // The machine is the link's, whatever the list says.
    const next: Term[] = list.map((t) => ({ ...t, machine: this.machine }));
    const key = JSON.stringify(next);
    if (key === this.listKey) return;
    this.listKey = key;
    this.terminals = next;
    this.onChange(this);
  }

  /** Applies an event to the list. */
  private onEvent(e: CoreEvent): void {
    if (e.event === 'resync') return void this.readList();
    const cur = this.terminals;
    if (e.event === 'terminal.removed') return this.setTerminals(cur.filter((t) => t.id !== e.id));
    const t = e.terminal;
    if (cur.some((x) => x.id === t.id)) return this.setTerminals(cur.map((x) => (x.id === t.id ? t : x)));
    // Only a start adds a terminal; a change can come late, for one already removed.
    if (e.event === 'terminal.started') this.setTerminals([...cur, t].sort((a, b) => Number(a.id) - Number(b.id)));
  }

  /** Hears about changes as they happen; older versions of panallel-core are read in turns instead. */
  private async openEvents(): Promise<void> {
    if (this.closed || this.events?.open || this.eventsBusy || this.noEvents) return;
    // Not too often: for a machine without one shared connection, each try is a new SSH connection.
    if (this.machine && Date.now() - this.eventsTry < REMOTE_RETRY_MS) return;
    this.eventsBusy = true;
    this.eventsTry = Date.now();
    try {
      const stream = await EventStream.open(this.target(), (e) => this.onEvent(e));
      if (this.closed || !this.chan?.open) return stream.close();
      this.events = stream;
      stream.onClose(() => {
        if (this.events === stream) this.events = null;
      });
      // Changes made while subscribing are in the list read after it.
      await this.readList();
    } catch (err) {
      // The list is read in turns instead.
      if ((err as CoreError).code === -32601) this.noEvents = true;
    } finally {
      this.eventsBusy = false;
    }
  }

  /** Called every couple of seconds: keeps the list fresh, and tries a lost machine again. */
  tick(now = Date.now()): void {
    if (this.closed) return;
    if (this.chan?.open) {
      if (!this.events?.open) void this.openEvents();
      if (!this.events?.open || now - this.lastRead >= EVENTS_POLL_MS) void this.readList();
      return;
    }
    if (this.retryAt && now >= this.retryAt && !this.pending) this.connect(false).catch(() => undefined);
  }

  /** Reads the list again, or looks for the server when not connected, without starting it. */
  refresh(): void {
    if (this.closed) return;
    if (this.chan?.open) return void this.readList();
    if (this.pending || Date.now() - this.lastTry < (this.machine ? REMOTE_LOOK_AGAIN_MS : LOOK_AGAIN_MS)) return;
    this.connect(false).catch(() => undefined);
  }

  close(): void {
    this.closed = true;
    this.retryAt = 0;
    this.events?.close();
    this.events = null;
    const ch = this.chan;
    this.chan = null;
    ch?.close();
    this.mux?.close();
    this.mux = null;
  }
}

/**
 * The names of the machines added with `panallel-core machine add`, in their order.
 * Undefined when they cannot be read; a panallel-core without machines has none.
 */
export function listMachines(core: CoreCommand): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    execFile(
      core.file,
      [...(core.args ?? []), 'machine', 'ls', '--json'],
      { cwd: os.homedir(), windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        // A panallel-core from before machines does not know the command.
        if (err) return resolve((err as { code?: unknown }).code === 2 ? [] : undefined);
        try {
          const list: unknown = JSON.parse(stdout);
          if (!Array.isArray(list)) return resolve(undefined);
          const names = list.map((m) => (m as { name?: unknown } | null)?.name).filter((n): n is string => typeof n === 'string' && MACHINE_NAME.test(n));
          resolve([...new Set(names)]);
        } catch {
          resolve(undefined);
        }
      },
    );
  });
}
