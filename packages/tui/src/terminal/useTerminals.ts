import path from 'node:path';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStdin, useStdout } from 'ink';
import { activityOf, needsAttention } from './activity.js';
import { Attachment, CoreError, CoreErrorCode, coreMissingMessage, findCore, type ProgramStatus, type TerminalInfo } from './core.js';
import { CoreLink, listMachines, type LinkState, type Term, type TermRef } from './link.js';
import { MOUSE_OFF, encodeMouse, mouseOn, splitMouse, type MouseEvent } from './mouse.js';
import { LEAVE_KEY, TermScreen, translateInput } from './screen.js';

export type { ProgramStatus, ResumeInfo, TerminalInfo } from './core.js';
export { termKey, type Term, type TermRef } from './link.js';
export type { MouseEvent } from './mouse.js';

/** The terminal on screen. */
export interface ShownTerminal {
  id: string;
  /** The machine it runs on; undefined for this computer. */
  machine?: string;
  info?: Term;
  /** `waiting`: it came back after a restart and runs nothing until it is resumed. */
  state: 'connecting' | 'running' | 'ended' | 'lost' | 'waiting';
  exitCode?: number | null;
}

/** The terminals of this computer or of one machine. */
export interface TermGroup {
  /** Undefined for this computer. */
  machine?: string;
  state: LinkState;
  /** Why the machine could not be reached. */
  error?: string;
  terminals: Term[];
}

const POLL_MS = 2000;
/** The list of machines is read again this often, and at most this often when asked. */
const MACHINES_MS = 60000;
const MACHINES_AGAIN_MS = 5000;
const PASTE_ON = '\x1b[?2004h';
const PASTE_OFF = '\x1b[?2004l';
/** Lines of history fetched when scrolling back. */
const HISTORY_LINES = 10000;
/** Lines moved by one turn of the mouse wheel. */
const WHEEL_LINES = 3;
const SHIFT_PGUP = '\x1b[5;2~';
/** Keys while scrolling through history; anything else goes back to the program. */
const HISTORY_KEYS: Record<string, 'up' | 'down' | 'pgup' | 'pgdn' | 'top' | 'live'> = {
  '\x1b[A': 'up',
  '\x1bOA': 'up',
  '\x1b[B': 'down',
  '\x1bOB': 'down',
  '\x1b[5~': 'pgup',
  [SHIFT_PGUP]: 'pgup',
  '\x1b[6~': 'pgdn',
  '\x1b[6;2~': 'pgdn',
  '\x1b[H': 'top',
  '\x1bOH': 'top',
  '\x1b[1~': 'top',
  '\x1b[F': 'live',
  '\x1bOF': 'live',
  '\x1b[4~': 'live',
  '\x1b': 'live',
  q: 'live',
};
const KEY_TOKENS = /\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z]|\x1b|[\s\S]/g;

/** A short name for a terminal: its name, else its title, else its program. */
export function terminalName(t: TerminalInfo): string {
  const base = (s: string) => path.basename(s.replace(/\\/g, '/')).replace(/\.exe$/i, '');
  if (t.name) return t.name;
  if (t.title) return path.isAbsolute(t.title) || path.win32.isAbsolute(t.title) ? base(t.title) : t.title;
  if (t.argv[0]) return base(t.argv[0]);
  return `Terminal ${t.id}`;
}

export interface TerminalsOptions {
  /** Size of the area the terminal is drawn in. */
  cols: number;
  rows: number;
  /** Key presses go to the terminal. */
  focused: boolean;
  /** Screen position of the area's top left corner, counted from 0, for the mouse. */
  origin: { x: number; y: number };
  /** ctrl+] was pressed in the terminal. */
  onLeave: () => void;
  /** The terminal was clicked while it did not have the keys. */
  onFocus: () => void;
  /** A mouse report outside the terminal. */
  onMouseOutside: (ev: MouseEvent) => void;
  onMessage: (text: string, tone: 'info' | 'ok' | 'error') => void;
  /** A program in a terminal just finished, failed or started waiting for the user. */
  onActivity?: (terminal: Term, status: ProgramStatus) => void;
}

const here = (machine: string | undefined) => (machine ? ` on ${machine}` : '');

export function useTerminals(opts: TerminalsOptions) {
  const core = useMemo(() => findCore(), []);
  const { stdin } = useStdin();
  const { stdout } = useStdout();
  // One link per diptych-core: '' for this computer, then each machine by name.
  const links = useRef(new Map<string, CoreLink>());
  const [linksVersion, setLinksVersion] = useState(0);
  // Per link and terminal, the newest status already seen, so each one is told once.
  const noted = useRef(new Map<string, Map<string, number>>());
  // Per link, terminals already told about as waiting to run again.
  const waitingNoted = useRef(new Map<string, Set<string>>());
  const machinesRead = useRef(0);
  const machinesBusy = useRef<Promise<void> | null>(null);
  const resuming = useRef(false);
  const [shown, setShown] = useState<ShownTerminal | null>(null);
  const shownRef = useRef<ShownTerminal | null>(null);
  const [frame, setFrame] = useState(0);
  const attRef = useRef<Attachment | null>(null);
  const screenRef = useRef<TermScreen | null>(null);
  // History shown in place of the live screen, read from diptych-core.
  const historyRef = useRef<TermScreen | null>(null);
  const historySeq = useRef(0);
  const historyBusy = useRef(false);
  const [historyUp, setHistoryUp] = useState<number | null>(null);
  const showSeq = useRef(0);
  const drawTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const resizeTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const linkFor = useCallback((machine: string | undefined) => links.current.get(machine ?? ''), []);
  const findTerm = useCallback((ref: TermRef) => linkFor(ref.machine)?.terminals.find((t) => t.id === ref.id), [linkFor]);
  /** The terminal is the one on screen. */
  const isShown = useCallback((ref: TermRef) => {
    const s = shownRef.current;
    return Boolean(s && s.id === ref.id && s.machine === ref.machine);
  }, []);

  /** A link's list or state changed: tell about what needs the user, then draw again. */
  const onLinkChange = useCallback((link: CoreLink) => {
    const key = link.machine ?? '';
    if (links.current.get(key) !== link) return;
    // Tell about states that started since the last look. A terminal seen for
    // the first time is only noted: what it did before is old news.
    const seen = noted.current.get(key) ?? new Map<string, number>();
    const now = new Map<string, number>();
    for (const t of link.terminals) {
      const a = activityOf(t);
      const before = seen.get(t.id);
      now.set(t.id, Math.max(before ?? 0, a?.since ?? 0));
      if (a && before !== undefined && a.since > before && needsAttention(a.state)) optsRef.current.onActivity?.(t, a);
    }
    noted.current.set(key, now);
    const told = waitingNoted.current.get(key) ?? new Set<string>();
    const waiting = link.terminals.filter((t) => t.waiting).map((t) => t.id);
    const fresh = waiting.filter((id) => !told.has(id)).length;
    waitingNoted.current.set(key, new Set(waiting));
    if (fresh > 0) {
      const after = link.machine ? `after ${link.machine} restarted` : 'after the restart';
      const what = fresh === 1 ? `A terminal came back ${after}; open it to run it again.` : `${fresh} terminals came back ${after}; open one to run it again.`;
      optsRef.current.onMessage(what, 'info');
    }
    setLinksVersion((v) => v + 1);
  }, []);

  // This computer's link, made once.
  if (core && !links.current.has('')) links.current.set('', new CoreLink(core, undefined, onLinkChange));

  const setShownBoth = useCallback((next: ShownTerminal | null | ((s: ShownTerminal | null) => ShownTerminal | null)) => {
    const value = typeof next === 'function' ? next(shownRef.current) : next;
    shownRef.current = value;
    setShown(value);
  }, []);

  /** Redraws soon; output often comes in many small pieces. */
  const scheduleDraw = useCallback(() => {
    if (drawTimer.current) return;
    drawTimer.current = setTimeout(() => {
      drawTimer.current = undefined;
      setFrame((f) => f + 1);
    }, 30);
  }, []);

  /** Back to the live screen. */
  const closeHistory = useCallback(() => {
    historySeq.current++;
    historyBusy.current = false;
    historyRef.current?.dispose();
    historyRef.current = null;
    setHistoryUp(null);
  }, []);

  /** Shows the terminal's history, `up` lines above the bottom. */
  const openHistory = useCallback(
    async (up: number) => {
      const s = shownRef.current;
      const live = screenRef.current;
      if (!s || !live || historyRef.current || historyBusy.current) return;
      // A program using the whole screen has no history; it scrolls by itself.
      if (live.altScreen) return;
      historyBusy.current = true;
      const seq = ++historySeq.current;
      try {
        const link = linkFor(s.machine);
        if (!link) return;
        const ch = await link.connect(false);
        const r = await ch.request<{ text: string }>('terminal.read', { id: s.id, format: 'vt', lines: HISTORY_LINES });
        if (seq !== historySeq.current || !isShown(s)) return;
        const { cols, rows } = optsRef.current;
        const screen = new TermScreen(cols, rows, { scrollback: HISTORY_LINES + rows });
        await new Promise<void>((done) => screen.write(r.text.replace(/\r?\n/g, '\r\n'), done));
        if (seq !== historySeq.current) return screen.dispose();
        if (screen.history.lines === 0) {
          screen.dispose();
          return optsRef.current.onMessage('There is no history above this screen yet.', 'info');
        }
        screen.scroll(-up);
        historyRef.current = screen;
        setHistoryUp(screen.history.up);
      } catch (err) {
        if (seq === historySeq.current) optsRef.current.onMessage((err as Error).message, 'error');
      } finally {
        if (seq === historySeq.current) historyBusy.current = false;
      }
    },
    [isShown, linkFor],
  );

  /** Scrolls through the history; going past the bottom returns to the live screen. */
  const scrollHistory = useCallback(
    (lines: number | 'top') => {
      const h = historyRef.current;
      if (!h) {
        if (lines === 'top') return void openHistory(HISTORY_LINES);
        if (lines < 0) void openHistory(-lines);
        return;
      }
      if (lines === 'top') h.scrollToTop();
      else h.scroll(lines);
      if (h.history.up <= 0) return closeHistory();
      setHistoryUp(h.history.up);
    },
    [closeHistory, openHistory],
  );

  /** Takes the terminal off the screen and stops following it. */
  const hide = useCallback(() => {
    closeHistory();
    showSeq.current++;
    const att = attRef.current;
    attRef.current = null;
    att?.detach();
    screenRef.current?.dispose();
    screenRef.current = null;
    if (shownRef.current) setShownBoth(null);
  }, [closeHistory, setShownBoth]);

  /** Puts a terminal on screen and follows its output. */
  const show = useCallback(
    async (ref: TermRef): Promise<boolean> => {
      const { id, machine } = ref;
      const link = linkFor(machine);
      if (!core || !link) {
        optsRef.current.onMessage(core ? `There is no machine named ${machine}.` : coreMissingMessage(), 'error');
        return false;
      }
      const cur = shownRef.current;
      const info = link.terminals.find((t) => t.id === id);
      if (cur && isShown(ref) && (attRef.current?.open || cur.state === 'connecting' || (cur.state === 'waiting' && info?.waiting))) return true;
      hide();
      // Nothing runs in it yet: there is no screen to follow until it is resumed.
      if (info?.waiting) {
        setShownBoth({ id, machine, info, state: 'waiting' });
        return true;
      }
      const seq = showSeq.current;
      const { cols, rows } = optsRef.current;
      const screen = new TermScreen(cols, rows);
      screenRef.current = screen;
      setShownBoth({ id, machine, info, state: 'connecting' });
      const mine = (s: ShownTerminal | null) => Boolean(s && s.id === id && s.machine === machine);
      try {
        const att = await Attachment.open(link.target(), id, { cols, rows }, {
          onData: (data) => {
            if (screenRef.current === screen) screen.write(data, scheduleDraw);
          },
          // May come before the attach reply is handled, for a program that already ended.
          onExit: (exitCode) => {
            if (seq !== showSeq.current) return;
            setShownBoth((s) => (s && mine(s) ? { ...s, state: 'ended', exitCode } : s));
            const why = exitCode === null ? 'The program ended.' : `The program ended with exit code ${exitCode}.`;
            optsRef.current.onMessage(why, exitCode ? 'error' : 'info');
          },
        });
        if (seq !== showSeq.current) {
          att.detach();
          return false;
        }
        attRef.current = att;
        att.onClose(() => {
          if (attRef.current !== att) return;
          attRef.current = null;
          if (shownRef.current?.state !== 'ended') {
            setShownBoth((s) => (s && mine(s) ? { ...s, state: 'lost' } : s));
            optsRef.current.onMessage(`Lost the connection to the terminal${here(machine)}.`, 'error');
          }
        });
        const attached: Term = { ...att.info, machine };
        setShownBoth((s) => {
          if (!s || !mine(s)) return s;
          if (s.state === 'ended') return { ...s, info: attached };
          return { ...s, info: attached, state: attached.status === 'exited' ? 'ended' : 'running', exitCode: attached.exit_code };
        });
        // The window may have changed size while connecting.
        const now = optsRef.current;
        if (now.cols !== cols || now.rows !== rows) {
          screen.resize(now.cols, now.rows);
          att.resize(now.cols, now.rows);
        }
        return true;
      } catch (err) {
        if (seq === showSeq.current) {
          hide();
          optsRef.current.onMessage((err as Error).message, 'error');
        }
        return false;
      }
    },
    [core, hide, isShown, linkFor, scheduleDraw, setShownBoth],
  );

  /** Reads the list of machines again and keeps a link to each. */
  const loadMachines = useCallback((): Promise<void> => {
    if (!core) return Promise.resolve();
    if (machinesBusy.current) return machinesBusy.current;
    machinesRead.current = Date.now();
    const busy = listMachines(core)
      .then((names) => {
        // Unreadable for now: keep what is known.
        if (!names) return;
        const map = links.current;
        let changed = false;
        for (const [key, link] of [...map]) {
          if (!key || names.includes(key)) continue;
          link.close();
          map.delete(key);
          noted.current.delete(key);
          waitingNoted.current.delete(key);
          changed = true;
          if (shownRef.current?.machine === key) {
            hide();
            optsRef.current.onMessage(`The machine ${key} was removed.`, 'info');
          }
        }
        for (const name of names) {
          if (map.has(name)) continue;
          const link = new CoreLink(core, name, onLinkChange);
          map.set(name, link);
          changed = true;
          link.refresh();
        }
        if (changed) setLinksVersion((v) => v + 1);
      })
      .finally(() => {
        machinesBusy.current = null;
      });
    machinesBusy.current = busy;
    return busy;
  }, [core, hide, onLinkChange]);

  /** Looks for terminals again, on this computer and every machine, without starting a server. */
  const refresh = useCallback(() => {
    for (const link of links.current.values()) link.refresh();
    if (Date.now() - machinesRead.current >= MACHINES_AGAIN_MS) void loadMachines();
  }, [loadMachines]);

  /**
   * Starts a new terminal and shows it: here in the folder the app was started
   * from, on a machine in its home folder.
   */
  const create = useCallback(
    async (machine?: string): Promise<boolean> => {
      if (!core) {
        optsRef.current.onMessage(coreMissingMessage(), 'error');
        return false;
      }
      // The machine may have been added since the list was read.
      if (machine && !linkFor(machine)) await loadMachines();
      const link = linkFor(machine);
      if (!link) {
        optsRef.current.onMessage(`There is no machine named ${machine}. Add one with: diptych-core machine add user@host`, 'error');
        return false;
      }
      try {
        if (machine && !link.open) optsRef.current.onMessage(`Connecting to ${machine}…`, 'info');
        const ch = await link.connect(true);
        const { cols, rows } = optsRef.current;
        const info = await ch.start(machine ? { cols, rows } : { cols, rows, cwd: process.cwd() });
        await link.readList();
        return await show({ machine, id: info.id });
      } catch (err) {
        const why = machine && link.state === 'unreachable' ? `Could not reach ${machine}: ${link.error}` : (err as Error).message;
        optsRef.current.onMessage(why, 'error');
        return false;
      }
    },
    [core, linkFor, loadMachines, show],
  );

  /** Runs a terminal that came back after a restart: its program again, or a shell in its folder. */
  const resume = useCallback(
    async (ref: TermRef, shell: boolean) => {
      if (resuming.current) return;
      const link = linkFor(ref.machine);
      if (!link) return;
      resuming.current = true;
      try {
        const ch = await link.connect(false);
        try {
          await ch.resume(ref.id, shell);
        } catch (err) {
          // Already resumed from somewhere else: show it running.
          if ((err as CoreError).code !== CoreErrorCode.notWaiting) throw err;
        }
        await link.readList();
        if (isShown(ref)) await show(ref);
      } catch (err) {
        optsRef.current.onMessage((err as Error).message, 'error');
      } finally {
        resuming.current = false;
      }
    },
    [isShown, linkFor, show],
  );

  /** Ends a terminal's program and removes it. */
  const close = useCallback(
    async (ref: TermRef) => {
      const link = linkFor(ref.machine);
      if (!link) return;
      try {
        const ch = await link.connect(false);
        if (isShown(ref)) hide();
        await ch.kill(ref.id);
        await link.readList();
        optsRef.current.onMessage('Terminal closed.', 'ok');
      } catch (err) {
        optsRef.current.onMessage((err as Error).message, 'error');
      }
    },
    [hide, isShown, linkFor],
  );

  // Look for terminals and machines at start, without starting a server.
  useEffect(() => {
    refresh();
  }, [refresh]);

  // Keep the lists fresh: terminals can be started and ended elsewhere, and machines added.
  useEffect(() => {
    const timer = setInterval(() => {
      for (const link of links.current.values()) link.tick();
      if (Date.now() - machinesRead.current >= MACHINES_MS) void loadMachines();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [loadMachines]);

  const groups = useMemo<TermGroup[]>(
    () => [...links.current.values()].map((l) => ({ machine: l.machine, state: l.state, error: l.error, terminals: l.terminals })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [linksVersion],
  );
  const list = useMemo(() => groups.flatMap((g) => g.terminals), [groups]);

  // A terminal on screen that is no longer listed was closed elsewhere.
  useEffect(() => {
    const s = shownRef.current;
    if (!s || s.state === 'connecting' || !linkFor(s.machine)?.open) return;
    if (!findTerm(s)) {
      hide();
      optsRef.current.onMessage(`The terminal${here(s.machine)} was closed.`, 'info');
    }
  }, [findTerm, hide, linkFor, groups]);

  // A terminal on screen that started or stopped waiting elsewhere is shown again as it is now.
  useEffect(() => {
    const s = shownRef.current;
    if (!s || s.state === 'connecting') return;
    const t = findTerm(s);
    if (!t) return;
    const stale = s.state === 'waiting' ? !t.waiting : t.waiting && (s.state === 'ended' || s.state === 'lost');
    if (stale) void show(s);
  }, [findTerm, groups, show]);

  // Follow the size of the area: the screen at once, the program a moment later.
  useEffect(() => {
    const screen = screenRef.current;
    if (!screen || (screen.cols === opts.cols && screen.rows === opts.rows)) return;
    closeHistory();
    screen.resize(opts.cols, opts.rows);
    scheduleDraw();
    clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => attRef.current?.resize(opts.cols, opts.rows), 80);
  }, [closeHistory, opts.cols, opts.rows, scheduleDraw, shown?.id]);

  /** Key presses while the terminal has the keys. */
  const onKeys = useCallback(
    (chunk: string) => {
      const leave = chunk.indexOf(LEAVE_KEY);
      let s = leave >= 0 ? chunk.slice(0, leave) : chunk;
      const shownNow = shownRef.current;
      if (shownNow?.state === 'waiting') {
        // Only a key on its own starts something, never one inside pasted text.
        if (s === '\r' || s === '\n') void resume(shownNow, false);
        else if (s === 's' || s === 'S') void resume(shownNow, true);
        if (leave >= 0) optsRef.current.onLeave();
        return;
      }
      const live = screenRef.current;
      if (historyRef.current) {
        // Keys move through the history until one that is not for scrolling.
        const page = Math.max(1, optsRef.current.rows - 1);
        let rest = '';
        for (const m of s.matchAll(KEY_TOKENS)) {
          const action = HISTORY_KEYS[m[0]];
          if (!action) {
            closeHistory();
            rest = s.slice(m.index);
            break;
          }
          if (action === 'live') {
            closeHistory();
            break;
          }
          scrollHistory(action === 'up' ? -1 : action === 'down' ? 1 : action === 'pgup' ? -page : action === 'pgdn' ? page : 'top');
          if (!historyRef.current) break;
        }
        s = rest;
      } else if (live && !live.altScreen && s.includes(SHIFT_PGUP)) {
        s = s.split(SHIFT_PGUP).join('');
        void openHistory(Math.max(1, optsRef.current.rows - 1));
      }
      const att = attRef.current;
      if (s && att?.open && live && shownRef.current?.state === 'running') {
        att.write(translateInput(s, { appCursorKeys: live.appCursorKeys, bracketedPaste: live.bracketedPaste }));
      }
      if (leave >= 0) optsRef.current.onLeave();
    },
    [closeHistory, openHistory, resume, scrollHistory],
  );

  /** Mouse reports: to the program when it wants them, otherwise the wheel scrolls history. */
  const onMouse = useCallback(
    (ev: MouseEvent) => {
      const o = optsRef.current;
      const x = ev.x - o.origin.x;
      const y = ev.y - o.origin.y;
      if (x < 0 || y < 0 || x >= o.cols || y >= o.rows) return o.onMouseOutside(ev);
      const live = screenRef.current;
      const att = attRef.current;
      const running = Boolean(live && att?.open && shownRef.current?.state === 'running');
      const toProgram = () => {
        const bytes = running && live ? encodeMouse(ev, x + 1, y + 1, live.mouseMode, live.mouseEncoding) : null;
        if (bytes) att!.write(bytes);
      };
      if (ev.wheel) {
        if (historyRef.current) return scrollHistory(ev.wheel === 'up' ? -WHEEL_LINES : WHEEL_LINES);
        if (running && live && live.mouseMode !== 'none') return toProgram();
        // Like other terminals: over a full-screen program the wheel sends cursor keys.
        if (running && live?.altScreen) {
          const key = ev.wheel === 'up' ? 'A' : 'B';
          return att!.write((live.appCursorKeys ? `\x1bO${key}` : `\x1b[${key}`).repeat(WHEEL_LINES));
        }
        if (ev.wheel === 'up') void openHistory(WHEEL_LINES);
        return;
      }
      if (!ev.release && !ev.motion && !o.focused) o.onFocus();
      if (!historyRef.current && live && live.mouseMode !== 'none') toProgram();
    },
    [openHistory, scrollHistory],
  );

  // While a terminal is on screen, the mouse is reported to the app, and key
  // presses go to the terminal as typed when it has the keys.
  const termShown = shown !== null;
  useEffect(() => {
    if (!termShown) return;
    const onData = (chunk: string | Buffer) => {
      const { keys, events } = splitMouse(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      for (const ev of events) onMouse(ev);
      if (keys && optsRef.current.focused) onKeys(keys);
    };
    stdin.on('data', onData);
    return () => {
      stdin.off('data', onData);
    };
  }, [onKeys, onMouse, stdin, termShown]);

  // Turn on every mouse move only when the program asks for it.
  const anyMotion = screenRef.current?.mouseMode === 'any';
  useEffect(() => {
    if (!termShown) return;
    stdout.write(mouseOn(anyMotion));
    return () => {
      stdout.write(MOUSE_OFF);
    };
  }, [anyMotion, stdout, termShown]);

  // Ask the terminal to mark pasted text, so it reaches programs that want to know.
  useEffect(() => {
    if (!opts.focused) return;
    stdout.write(PASTE_ON);
    return () => {
      stdout.write(PASTE_OFF);
    };
  }, [opts.focused, stdout]);

  // Leave nothing running when the app closes.
  useEffect(
    () => () => {
      clearTimeout(drawTimer.current);
      clearTimeout(resizeTimer.current);
      attRef.current?.detach();
      for (const link of links.current.values()) link.close();
      screenRef.current?.dispose();
      historyRef.current?.dispose();
    },
    [],
  );

  const lines = useMemo(
    () => (historyRef.current ? historyRef.current.render(false) : (screenRef.current?.render(opts.focused) ?? [])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [frame, historyUp, opts.focused, opts.cols, opts.rows, shown],
  );

  return {
    available: Boolean(core),
    /** The link to a machine's diptych-core (undefined for this computer), if there is one. */
    linkFor,
    /** This computer's terminals first, then each machine's. */
    groups,
    /** Every terminal, of every machine. */
    list,
    shown,
    lines,
    /** Lines the history view is scrolled up, or null on the live screen. */
    historyUp,
    scrollHistory,
    closeHistory,
    refresh,
    show,
    hide,
    create,
    resume,
    close,
  };
}
