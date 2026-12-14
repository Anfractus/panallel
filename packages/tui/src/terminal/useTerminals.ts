import path from 'node:path';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStdin, useStdout } from 'ink';
import { Attachment, CoreChannel, CoreError, coreMissingMessage, findCore, type TerminalInfo } from './core.js';
import { LEAVE_KEY, TermScreen, translateInput } from './screen.js';

export type { TerminalInfo } from './core.js';

/** The terminal on screen. */
export interface ShownTerminal {
  id: string;
  info?: TerminalInfo;
  state: 'connecting' | 'running' | 'ended' | 'lost';
  exitCode?: number | null;
}

const POLL_MS = 2000;
const RETRY_MS = 3000;
const PASTE_ON = '\x1b[?2004h';
const PASTE_OFF = '\x1b[?2004l';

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
  /** ctrl+] was pressed in the terminal. */
  onLeave: () => void;
  onMessage: (text: string, tone: 'info' | 'ok' | 'error') => void;
}

export function useTerminals(opts: TerminalsOptions) {
  const core = useMemo(() => findCore(), []);
  const { stdin } = useStdin();
  const { stdout } = useStdout();
  const [list, setListState] = useState<TerminalInfo[]>([]);
  const listKey = useRef('');
  const [shown, setShown] = useState<ShownTerminal | null>(null);
  const shownRef = useRef<ShownTerminal | null>(null);
  const [frame, setFrame] = useState(0);
  const chanRef = useRef<CoreChannel | null>(null);
  const attRef = useRef<Attachment | null>(null);
  const screenRef = useRef<TermScreen | null>(null);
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
      try {
        setList(await ch.list());
      } catch {
        // the channel reports its own end
      }
    },
    [setList],
  );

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
        setList([]);
      });
      await refreshList(ch);
      return ch;
    },
    [core, refreshList, setList],
  );

  /** Looks for terminals again, without starting the server. */
  const refresh = useCallback(() => {
    if (!core) return;
    if (chanRef.current?.open) return void refreshList(chanRef.current);
    if (Date.now() - lastTry.current < RETRY_MS) return;
    connect(false).catch(() => undefined);
  }, [connect, core, refreshList]);

  /** Takes the terminal off the screen and stops following it. */
  const hide = useCallback(() => {
    showSeq.current++;
    const att = attRef.current;
    attRef.current = null;
    att?.detach();
    screenRef.current?.dispose();
    screenRef.current = null;
    if (shownRef.current) setShownBoth(null);
  }, [setShownBoth]);

  /** Puts a terminal on screen and follows its output. */
  const show = useCallback(
    async (id: string): Promise<boolean> => {
      if (!core) {
        optsRef.current.onMessage(coreMissingMessage(), 'error');
        return false;
      }
      const cur = shownRef.current;
      if (cur?.id === id && (attRef.current?.open || cur.state === 'connecting')) return true;
      hide();
      const seq = showSeq.current;
      const { cols, rows } = optsRef.current;
      const screen = new TermScreen(cols, rows);
      screenRef.current = screen;
      setShownBoth({ id, info: list.find((t) => t.id === id), state: 'connecting' });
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
    [core, hide, list, scheduleDraw, setShownBoth],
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
      if (chanRef.current?.open) void refreshList(chanRef.current);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [refreshList]);

  // A terminal on screen that is no longer listed was closed elsewhere.
  useEffect(() => {
    const s = shownRef.current;
    if (!s || s.state === 'connecting' || !chanRef.current?.open) return;
    if (!list.some((t) => t.id === s.id)) {
      hide();
      optsRef.current.onMessage('The terminal was closed.', 'info');
    }
  }, [hide, list]);

  // Follow the size of the area: the screen at once, the program a moment later.
  useEffect(() => {
    const screen = screenRef.current;
    if (!screen || (screen.cols === opts.cols && screen.rows === opts.rows)) return;
    screen.resize(opts.cols, opts.rows);
    scheduleDraw();
    clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => attRef.current?.resize(opts.cols, opts.rows), 80);
  }, [opts.cols, opts.rows, scheduleDraw, shown?.id]);

  // While the terminal has the keys, pass them on as they were typed.
  useEffect(() => {
    if (!opts.focused) return;
    const onData = (chunk: string | Buffer) => {
      let s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const leave = s.indexOf(LEAVE_KEY);
      if (leave >= 0) s = s.slice(0, leave);
      const att = attRef.current;
      const screen = screenRef.current;
      if (s && att?.open && screen && shownRef.current?.state === 'running') {
        att.write(translateInput(s, { appCursorKeys: screen.appCursorKeys, bracketedPaste: screen.bracketedPaste }));
      }
      if (leave >= 0) optsRef.current.onLeave();
    };
    stdin.on('data', onData);
    // Ask the terminal to mark pasted text, so it reaches programs that want to know.
    stdout.write(PASTE_ON);
    return () => {
      stdin.off('data', onData);
      stdout.write(PASTE_OFF);
    };
  }, [opts.focused, stdin, stdout]);

  // Leave nothing running when the app closes.
  useEffect(
    () => () => {
      clearTimeout(drawTimer.current);
      clearTimeout(resizeTimer.current);
      attRef.current?.detach();
      chanRef.current?.close();
      screenRef.current?.dispose();
    },
    [],
  );

  const lines = useMemo(
    () => screenRef.current?.render(opts.focused) ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [frame, opts.focused, opts.cols, opts.rows, shown],
  );

  return { available: Boolean(core), list, shown, lines, refresh, show, hide, create, close };
}
