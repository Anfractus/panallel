// The terminal on screen, drawn by xterm.js. Its program runs in diptych-core;
// this shows the screen, sends key presses and follows the window's size.
import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import { ACTIVITY_MARK, activityOf, cleanText, commandText, describeActivity } from '@diptych/client/terminal/activity.js';
import type { Term, TermRef } from '@diptych/client/terminal/link.js';
import { terminalName } from '@diptych/client/terminal/names.js';
import { HISTORY_LINES, type FilesKind } from '../shared/api.js';
import { api } from './api.js';
import { ChangesIcon, FolderIcon } from './icons.js';

type State = 'connecting' | 'running' | 'ended' | 'lost' | 'closed' | 'waiting';

interface Props {
  termRef: TermRef;
  /** The terminal as listed now; undefined until the list has it. */
  info: Term | undefined;
  onNotice: (text: string, tone: 'info' | 'ok' | 'error') => void;
  onClosed: () => void;
  /** Files or changes in the terminal's folder. */
  onOpenFiles: (kind: FilesKind) => void;
}

const THEME = {
  background: '#101114',
  foreground: '#d9dbe1',
  cursor: '#d9dbe1',
  cursorAccent: '#101114',
  selectionBackground: '#3a4a7a',
  black: '#1d1f24',
  red: '#ef6b6b',
  green: '#4ec98a',
  yellow: '#e5b35a',
  blue: '#6d9cff',
  magenta: '#c08cf0',
  cyan: '#56c2d6',
  white: '#d9dbe1',
  brightBlack: '#5c5f6a',
  brightRed: '#ff8a8a',
  brightGreen: '#72dfa5',
  brightYellow: '#f2ca7d',
  brightBlue: '#93b6ff',
  brightMagenta: '#d6acf7',
  brightCyan: '#7fd6e6',
  brightWhite: '#f4f5f7',
};

const HIDE_CURSOR = '\x1b[?25l';

const sameRef = (a: TermRef, b: TermRef) => a.id === b.id && a.machine === b.machine;

export function TerminalView({ termRef, info, onNotice, onClosed, onOpenFiles }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const termRefCurrent = useRef(termRef);
  termRefCurrent.current = termRef;
  const xterm = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // Numbers start from the clock, so they differ from any a page loaded earlier used.
  const seqRef = useRef(Date.now());
  /** The attachment, by its number, already heard that the program ended. */
  const endedSeq = useRef(-1);
  const [state, setState] = useState<State>('connecting');
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [attachTry, setAttachTry] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;

  // One xterm for as long as the view is open.
  useEffect(() => {
    const box = boxRef.current!;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, "DejaVu Sans Mono", monospace',
      fontSize: 13,
      lineHeight: 1.15,
      scrollback: HISTORY_LINES,
      theme: THEME,
      macOptionIsMeta: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.open(box);
    // Drawn on the GPU when it can be; the plain renderer otherwise, and in automated checks so the text can be read.
    if (!api.testing) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch {
        // the plain renderer stays
      }
    }
    xterm.current = term;
    fitRef.current = fit;
    try {
      fit.fit();
    } catch {
      // not laid out yet
    }

    term.onData((data) => api.terminals.input(data));
    term.onBinary((data) => api.terminals.input(data, true));
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const mac = api.platform === 'darwin';
      const mod = mac ? e.metaKey : e.ctrlKey;
      const key = e.key.toLowerCase();
      // Copy: Ctrl+C copies when text is selected, and interrupts the program otherwise. Ctrl+Shift+C always copies.
      if (mod && key === 'c' && (mac || e.shiftKey || term.hasSelection())) {
        if (term.hasSelection()) {
          api.copy(term.getSelection());
          term.clearSelection();
        }
        return false;
      }
      // Paste: the browser pastes, and the terminal sends it as pasted text.
      if (mod && key === 'v') return false;
      return true;
    });

    // The program hears the new size a moment after the window stops changing.
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    term.onResize(({ cols, rows }) => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => api.terminals.resize(cols, rows), 60);
    });
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        if (box.clientWidth > 0 && box.clientHeight > 0) fit.fit();
      }, 30);
    });
    observer.observe(box);

    const off = api.terminals.onEvent((ev) => {
      if (ev.seq !== seqRef.current) return;
      if (ev.kind === 'data') term.write(ev.data);
      else if (ev.kind === 'exit') {
        endedSeq.current = ev.seq;
        // Nothing reads keys any more: no cursor.
        term.write(HIDE_CURSOR);
        setExitCode(ev.exitCode);
        setState('ended');
      } else if (ev.kind === 'lost') setState('lost');
      else setState('closed');
    });

    return () => {
      off();
      observer.disconnect();
      clearTimeout(resizeTimer);
      clearTimeout(fitTimer);
      api.terminals.detach();
      term.dispose();
      xterm.current = null;
      fitRef.current = null;
    };
  }, []);

  // Show the terminal asked for: a fresh screen, then what diptych-core sends.
  const key = `${termRef.machine ?? ''}/${termRef.id}`;
  useEffect(() => {
    const term = xterm.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    const seq = ++seqRef.current;
    setConfirming(false);
    setState('connecting');
    setExitCode(null);
    term.reset();
    try {
      fit.fit();
    } catch {
      // keep the last size
    }
    api.terminals.attach(seq, termRefCurrent.current, term.cols, term.rows).then(
      (r) => {
        if (seq !== seqRef.current) return;
        if (r.state === 'waiting') {
          setState('waiting');
          return;
        }
        if (r.state === 'ended' || endedSeq.current === seq) {
          setState('ended');
          term.write(HIDE_CURSOR);
          if (r.state === 'ended') setExitCode(r.exitCode);
        } else setState('running');
        term.focus();
      },
      (err: Error) => {
        if (seq !== seqRef.current) return;
        setState('lost');
        noticeRef.current(err.message, 'error');
      },
    );
  }, [key, attachTry]);

  // Started or stopped waiting elsewhere: show it as it is now.
  const waitingNow = info?.waiting === true;
  useEffect(() => {
    if (state === 'waiting' && info && !waitingNow) setAttachTry((n) => n + 1);
    else if ((state === 'ended' || state === 'lost') && waitingNow) setAttachTry((n) => n + 1);
  }, [info, state, waitingNow]);

  const t = info;
  const name = t ? cleanText(terminalName(t)) : `Terminal ${termRef.id}`;
  const activity = t ? activityOf(t) : undefined;
  const where = [termRef.machine ? `on ${termRef.machine}` : '', t?.cwd ? cleanText(t.cwd) : ''].filter(Boolean).join(' · ');
  const status =
    state === 'connecting'
      ? 'Connecting…'
      : state === 'ended'
        ? exitCode === null
          ? 'Ended'
          : `Ended with exit code ${exitCode}`
        : state === 'lost'
          ? 'Connection lost'
          : state === 'closed'
            ? 'Closed'
            : state === 'waiting'
              ? 'Waiting to run again'
              : activity
                ? cleanText(describeActivity(activity))
                : '';

  const kill = async () => {
    setConfirming(false);
    try {
      await api.terminals.kill(termRef);
      onClosed();
    } catch (err) {
      onNotice((err as Error).message, 'error');
    }
  };
  const resume = async (shell: boolean) => {
    try {
      await api.terminals.resume(termRef, shell);
      if (sameRef(termRefCurrent.current, termRef)) setAttachTry((n) => n + 1);
    } catch (err) {
      onNotice((err as Error).message, 'error');
    }
  };

  const closeWarning = t?.waiting ? 'It will not run again.' : t?.status === 'running' && state !== 'ended' ? 'Its program will be ended.' : '';
  return (
    <main className="view terminal">
      <header className="bar">
        <div className="term-title">
          {activity ? <span className={`mark state-${activity.state}`}>{ACTIVITY_MARK[activity.state]}</span> : null}
          <h1 className="title">{name}</h1>
          {where ? <span className="sub">{where}</span> : null}
        </div>
        <div className="bar-right">
          {status ? <span className={`status state-${state}`}>{status}</span> : null}
          {t?.cwd && !confirming ? (
            <>
              <button type="button" className="ghost with-icon" onClick={() => onOpenFiles('tree')} title="Files in its folder">
                <FolderIcon /> Files
              </button>
              <button type="button" className="ghost with-icon" onClick={() => onOpenFiles('changes')} title="What changed in its folder since the last commit">
                <ChangesIcon /> Changes
              </button>
            </>
          ) : null}
          {confirming ? (
            <span className="confirm">
              Close “{name}”?{closeWarning ? ` ${closeWarning}` : ''}
              <button type="button" className="danger" onClick={() => void kill()}>
                Close
              </button>
              <button type="button" className="ghost" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </span>
          ) : (
            <button type="button" className="ghost" onClick={() => setConfirming(true)} disabled={state === 'closed'}>
              Close terminal
            </button>
          )}
        </div>
      </header>
      <div className="term-area">
        <div className="term-box" ref={boxRef} data-state={state} />
        {state === 'waiting' && t ? (
          <div className="waiting">
            <div className="card">
              <div className="eyebrow">↻ Came back after a restart</div>
              <p>It runs nothing until you start it again.</p>
              <code className="command">{t.resume ? cleanText(commandText(t.resume.argv)) : cleanText(commandText(t.argv))}</code>
              {t.resume?.cwd || t.cwd ? <div className="folder">in {cleanText(t.resume?.cwd ?? t.cwd ?? '')}</div> : null}
              <div className="actions">
                <button type="button" className="primary" autoFocus onClick={() => void resume(false)}>
                  Run it again
                </button>
                <button type="button" onClick={() => void resume(true)}>
                  Open a shell there instead
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {state === 'lost' ? (
          <div className="banner">
            Lost the connection to this terminal.
            <button type="button" onClick={() => setAttachTry((n) => n + 1)}>
              Connect again
            </button>
          </div>
        ) : null}
        {state === 'closed' ? <div className="banner">This terminal was closed.</div> : null}
      </div>
    </main>
  );
}
