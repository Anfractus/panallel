import path from 'node:path';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStdin, useStdout } from 'ink';
import { activityOf, needsAttention } from './activity.js';
import { Attachment, CoreChannel, CoreError, CoreErrorCode, EventStream, coreMissingMessage, findCore, type CoreEvent, type ProgramStatus, type TerminalInfo } from './core.js';
import { MOUSE_OFF, encodeMouse, mouseOn, splitMouse, type MouseEvent } from './mouse.js';
import { LEAVE_KEY, TermScreen, translateInput } from './screen.js';

export type { ProgramStatus, ResumeInfo, TerminalInfo } from './core.js';
export type { MouseEvent } from './mouse.js';

/** The terminal on screen. */
export interface ShownTerminal {
  id: string;
  info?: TerminalInfo;
  /** `waiting`: it came back after a restart and runs nothing until it is resumed. */
  state: 'connecting' | 'running' | 'ended' | 'lost' | 'waiting';
  exitCode?: number | null;
}

const POLL_MS = 2000;
/** With events coming in, the list is still read again this often, to be safe. */
const EVENTS_POLL_MS = 15000;
const RETRY_MS = 3000;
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
  onActivity?: (terminal: TerminalInfo, status: ProgramStatus) => void;
}

export function useTerminals(opts: TerminalsOptions) {
  const core = useMemo(() => findCore(), []);
  const { stdin } = useStdin();
  const { stdout } = useStdout();
  const [list, setListState] = useState<TerminalInfo[]>([]);
  const listKey = useRef('');
  const listRef = useRef<TerminalInfo[]>([]);
  // Per terminal, the newest status already seen, so each one is told once.
  const noted = useRef(new Map<string, number>());
  // Terminals already told about as waiting to run again.
  const waitingNoted = useRef(new Set<string>());
  const resuming = useRef(false);
  const eventsRef = useRef<EventStream | null>(null);
  const eventsBusy = useRef(false);
  /** This panallel-core does not send events. */
  const noEvents = useRef(false);
  const lastRead = useRef(0);
  const [shown, setShown] = useState<ShownTerminal | null>(null);
  const shownRef = useRef<ShownTerminal | null>(null);
  const [frame, setFrame] = useState(0);
  const chanRef = useRef<CoreChannel | null>(null);
  const attRef = useRef<Attachment | null>(null);
  const screenRef = useRef<TermScreen | null>(null);
  // History shown in place of the live screen, read from panallel-core.
  const historyRef = useRef<TermScreen | null>(null);
  const historySeq = useRef(0);
  const historyBusy = useRef(false);
  const [historyUp, setHistoryUp] = useState<number | null>(null);
  const showSeq = useRef(0);
  const lastTry = useRef(0);
  const drawTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const resizeTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const setList = useCallback((next: TerminalInfo[]) => {
    const key = JSON.stringify(next);
    if (key === listKey.current) return;
    listKey.current = key;
    listRef.current = next;
    // Tell about states that started since the last look. A terminal seen for
    // the first time is only noted: what it did before is old news.
    const seen = noted.current;
    const now = new Map<string, number>();
    for (const t of next) {
      const a = activityOf(t);
      const before = seen.get(t.id);
      now.set(t.id, Math.max(before ?? 0, a?.since ?? 0));
      if (a && before !== undefined && a.since > before && needsAttention(a.state)) optsRef.current.onActivity?.(t, a);
    }
    noted.current = now;
    const waiting = next.filter((t) => t.waiting).map((t) => t.id);
    const fresh = waiting.filter((id) => !waitingNoted.current.has(id)).length;
    waitingNoted.current = new Set(waiting);
    if (fresh > 0) {
      const what = fresh === 1 ? 'A terminal came back after the restart; open it to run it again.' : `${fresh} terminals came back after the restart; open one to run it again.`;
      optsRef.current.onMessage(what, 'info');
    }
    setListState(next);
  }, []);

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

  const refreshList = useCallback(
    async (ch: CoreChannel) => {
      lastRead.current = Date.now();
      try {
        setList(await ch.list());
      } catch {
        // the channel reports its own end
      }
    },
    [setList],
  );

  /** Applies an event to the list. */
  const onEvent = useCallback(
    (e: CoreEvent) => {
      if (e.event === 'resync') {
        if (chanRef.current?.open) void refreshList(chanRef.current);
        return;
      }
      const cur = listRef.current;
      if (e.event === 'terminal.removed') return setList(cur.filter((t) => t.id !== e.id));
      const t = e.terminal;
      if (cur.some((x) => x.id === t.id)) return setList(cur.map((x) => (x.id === t.id ? t : x)));
      // Only a start adds a terminal; a change can come late, for one already removed.
      if (e.event === 'terminal.started') setList([...cur, t].sort((a, b) => Number(a.id) - Number(b.id)));
    },
    [refreshList, setList],
  );

  /** Hears about changes as they happen; older versions of panallel-core are read in turns instead. */
  const openEvents = useCallback(async () => {
    if (!core || eventsRef.current?.open || eventsBusy.current || noEvents.current) return;
    eventsBusy.current = true;
    try {
      const stream = await EventStream.open(core, onEvent);
      eventsRef.current = stream;
      stream.onClose(() => {
        if (eventsRef.current === stream) eventsRef.current = null;
      });
      // Changes made while subscribing are in the list read after it.
      if (chanRef.current?.open) await refreshList(chanRef.current);
    } catch (err) {
      // The list is read in turns instead.
      if ((err as CoreError).code === -32601) noEvents.current = true;
    } finally {
      eventsBusy.current = false;
    }
  }, [core, onEvent, refreshList]);

  /** Connects for requests; `start` also starts the server when it is not running. */
  const connect = useCallback(
    async (start: boolean): Promise<CoreChannel> => {
      if (chanRef.current?.open) return chanRef.current;
      if (!core) throw new CoreError(coreMissingMessage(), 'spawn');
      lastTry.current = Date.now();
      const ch = await CoreChannel.open(core, { start });
      if (chanRef.current?.open) {
        ch.close();
        return chanRef.current;
      }
      chanRef.current = ch;
      ch.onClose(() => {
        if (chanRef.current !== ch) return;
        chanRef.current = null;
        eventsRef.current?.close();
        eventsRef.current = null;
        setList([]);
      });
      await refreshList(ch);
      void openEvents();
      return ch;
    },
    [core, openEvents, refreshList, setList],
  );

  /** Looks for terminals again, without starting the server. */
  const refresh = useCallback(() => {
    if (!core) return;
    if (chanRef.current?.open) return void refreshList(chanRef.current);
    if (Date.now() - lastTry.current < RETRY_MS) return;
    connect(false).catch(() => undefined);
  }, [connect, core, refreshList]);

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
        const ch = await connect(false);
        const r = await ch.request<{ text: string }>('terminal.read', { id: s.id, format: 'vt', lines: HISTORY_LINES });
        if (seq !== historySeq.current || shownRef.current?.id !== s.id) return;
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
    [connect],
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
    async (id: string): Promise<boolean> => {
      if (!core) {
        optsRef.current.onMessage(coreMissingMessage(), 'error');
        return false;
      }
      const cur = shownRef.current;
      const info = listRef.current.find((t) => t.id === id);
      if (cur?.id === id && (attRef.current?.open || cur.state === 'connecting' || (cur.state === 'waiting' && info?.waiting))) return true;
      hide();
      // Nothing runs in it yet: there is no screen to follow until it is resumed.
      if (info?.waiting) {
        setShownBoth({ id, info, state: 'waiting' });
        return true;
      }
      const seq = showSeq.current;
      const { cols, rows } = optsRef.current;
      const screen = new TermScreen(cols, rows);
      screenRef.current = screen;
      setShownBoth({ id, info, state: 'connecting' });
      try {
        const att = await Attachment.open(core, id, { cols, rows }, {
          onData: (data) => {
            if (screenRef.current === screen) screen.write(data, scheduleDraw);
          },
          // May come before the attach reply is handled, for a program that already ended.
          onExit: (exitCode) => {
            if (seq !== showSeq.current) return;
            setShownBoth((s) => (s && s.id === id ? { ...s, state: 'ended', exitCode } : s));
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
            setShownBoth((s) => (s && s.id === id ? { ...s, state: 'lost' } : s));
            optsRef.current.onMessage('Lost the connection to the terminal.', 'error');
          }
        });
        setShownBoth((s) => {
          if (!s || s.id !== id) return s;
          if (s.state === 'ended') return { ...s, info: att.info };
          return { ...s, info: att.info, state: att.info.status === 'exited' ? 'ended' : 'running', exitCode: att.info.exit_code };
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
    [core, hide, scheduleDraw, setShownBoth],
  );

  /** Starts a new terminal in the folder the app was started from and shows it. */
  const create = useCallback(async (): Promise<boolean> => {
    if (!core) {
      optsRef.current.onMessage(coreMissingMessage(), 'error');
      return false;
    }
    try {
      const ch = await connect(true);
      const { cols, rows } = optsRef.current;
      const info = await ch.start({ cols, rows, cwd: process.cwd() });
      await refreshList(ch);
      return await show(info.id);
    } catch (err) {
      optsRef.current.onMessage((err as Error).message, 'error');
      return false;
    }
  }, [connect, core, refreshList, show]);

  /** Runs a terminal that came back after a restart: its program again, or a shell in its folder. */
  const resume = useCallback(
    async (id: string, shell: boolean) => {
      if (resuming.current) return;
      resuming.current = true;
      try {
        const ch = await connect(false);
        try {
          await ch.resume(id, shell);
        } catch (err) {
          // Already resumed from somewhere else: show it running.
          if ((err as CoreError).code !== CoreErrorCode.notWaiting) throw err;
        }
        await refreshList(ch);
        if (shownRef.current?.id === id) await show(id);
      } catch (err) {
        optsRef.current.onMessage((err as Error).message, 'error');
      } finally {
        resuming.current = false;
      }
    },
    [connect, refreshList, show],
  );

  /** Ends a terminal's program and removes it. */
  const close = useCallback(
    async (id: string) => {
      try {
        const ch = await connect(false);
        if (shownRef.current?.id === id) hide();
        await ch.kill(id);
        await refreshList(ch);
        optsRef.current.onMessage('Terminal closed.', 'ok');
      } catch (err) {
        optsRef.current.onMessage((err as Error).message, 'error');
      }
    },
    [connect, hide, refreshList],
  );

  // Look for terminals at start, without starting the server.
  useEffect(() => {
    refresh();
  }, [refresh]);

  // Keep the list fresh: terminals can be started and ended elsewhere.
  useEffect(() => {
    const timer = setInterval(() => {
      const ch = chanRef.current;
      if (!ch?.open) return;
      if (!eventsRef.current?.open) void openEvents();
      if (!eventsRef.current?.open || Date.now() - lastRead.current >= EVENTS_POLL_MS) void refreshList(ch);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [openEvents, refreshList]);

  // A terminal on screen that is no longer listed was closed elsewhere.
  useEffect(() => {
    const s = shownRef.current;
    if (!s || s.state === 'connecting' || !chanRef.current?.open) return;
    if (!list.some((t) => t.id === s.id)) {
      hide();
      optsRef.current.onMessage('The terminal was closed.', 'info');
    }
  }, [hide, list]);

  // A terminal on screen that started or stopped waiting elsewhere is shown again as it is now.
  useEffect(() => {
    const s = shownRef.current;
    if (!s || s.state === 'connecting') return;
    const t = list.find((x) => x.id === s.id);
    if (!t) return;
    const stale = s.state === 'waiting' ? !t.waiting : t.waiting && (s.state === 'ended' || s.state === 'lost');
    if (stale) void show(s.id);
  }, [list, show]);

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
        if (s === '\r' || s === '\n') void resume(shownNow.id, false);
        else if (s === 's' || s === 'S') void resume(shownNow.id, true);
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
      eventsRef.current?.close();
      chanRef.current?.close();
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
