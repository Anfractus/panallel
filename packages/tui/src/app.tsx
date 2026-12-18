import os from 'node:os';
import nodePath from 'node:path';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import chalk from 'chalk';
import stringWidth from 'string-width';
import open from 'open';
import {
  APP_DISPLAY_NAME,
  findExtension,
  formatCost,
  providerLook,
  shortName,
  type Chat,
  type ChatSummary,
  type Events,
  type ExtensionInfo,
  type ModelInfo,
  type ServiceState,
  type Settings,
  type SettingsPatch,
  type StreamPos,
} from '@diptych/protocol';
import { COMMAND_HELP, parseCommand, type Command } from './commands.js';
import { newChatId, type ServiceLink } from '@diptych/client/service.js';
import { buildChatLines } from './render/chatLines.js';
import { wrapLines } from './render/markdown.js';
import { TextInput, visibleInputLines } from './ui/TextInput.js';
import { termKey, terminalName, useTerminals, type MouseEvent, type Term, type TerminalInfo } from './terminal/useTerminals.js';
import { isMouseInput } from './terminal/mouse.js';
import { ACTIVITY_MARK, WAITING_MARK, activityOf, cleanText, commandText, describeActivity } from '@diptych/client/terminal/activity.js';
import { useFiles } from './files/useFiles.js';
import { cut, cutStart, formatSize, numberedLines, safeText } from './files/text.js';
import { parentPath, relativePath } from '@diptych/client/files/tree.js';
import { CHANGE_MARK, CHANGE_WORD, lineDigits, splitRows, unifiedRows, type Change } from '@diptych/client/files/git.js';
import { sideBySideLines, unifiedLines } from './files/diff.js';

type Mode = 'input' | 'sidebar' | 'picker' | 'prompt' | 'help' | 'extensions' | 'confirm' | 'login' | 'terminal' | 'files';
type Tone = 'info' | 'ok' | 'error';
type PickerItem = { kind: 'header'; label: string; hint?: string } | { kind: 'model'; model: ModelInfo };
type SideItem = {
  key: string;
  kind: 'new-chat' | 'chat' | 'new-terminal' | 'terminal';
  label: string;
  id?: string;
  term?: Term;
  /** For terminals: the machine they run on; undefined for this computer. */
  machine?: string;
};

/** The command that sets an extension up, or what it needs. */
function setupCommand(ext: ExtensionInfo): string {
  if (ext.auth.type === 'apiKey') return `/key ${shortName(ext.id)}`;
  if (ext.auth.type === 'signin') return `/login ${shortName(ext.id)}`;
  return ext.status.detail ?? 'not ready';
}

/** ' on vps' for a terminal on a machine, nothing for this computer. */
const onMachine = (machine: string | undefined) => (machine ? ` on ${machine}` : '');

function truncate(s: string, w: number): string {
  if (stringWidth(s) <= w) return s;
  let out = '';
  for (const ch of s) {
    if (stringWidth(out + ch) > w - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** Text padded with spaces to the given width. */
function padTo(s: string, w: number): string {
  return s + ' '.repeat(Math.max(0, w - stringWidth(s)));
}

/**
 * A folder of a machine (this computer when undefined), as typed: without
 * one, the folder the app was started in here, the home folder on a machine;
 * `~` is the home folder.
 */
function folderPath(machine: string | undefined, where?: string): string {
  const home = where === '~' || where?.startsWith('~/') || where?.startsWith('~\\');
  const rest = where && home ? where.slice(2) : where;
  // On a machine, diptych-core takes relative paths from the home folder.
  if (machine) return rest || '.';
  if (!where) return process.cwd();
  return home ? nodePath.join(os.homedir(), rest ?? '') : nodePath.resolve(process.cwd(), where);
}


const KIND_COLOR: Record<Change['kind'], (s: string) => string> = {
  modified: chalk.yellow,
  added: chalk.green,
  deleted: chalk.red,
  renamed: chalk.cyan,
  copied: chalk.cyan,
  untracked: chalk.green,
  conflict: chalk.red.bold,
  typechange: chalk.yellow,
};

/** A line of the changed files: its letter, its path with the folders dimmed, and its line counts. */
function changeLine(c: Change, width: number, selected: boolean, focused: boolean): string {
  const counts = c.binary ? 'bytes' : c.added !== undefined ? `+${c.added} −${c.removed}` : '';
  const room = Math.max(4, width - 2 - (counts ? stringWidth(counts) + 1 : 0));
  const name = cutStart(safeText(c.path), room);
  const pad = ' '.repeat(Math.max(0, room - stringWidth(name)));
  if (selected && focused) return chalk.inverse(padTo(`${CHANGE_MARK[c.kind]} ${name}${pad}${counts ? ` ${counts}` : ''}`, width));
  const slash = name.lastIndexOf('/');
  const shownName = chalk.gray(name.slice(0, slash + 1)) + (selected ? chalk.bold(name.slice(slash + 1)) : name.slice(slash + 1));
  const shownCounts = c.binary ? chalk.gray(counts) : counts ? `${chalk.green(`+${c.added}`)} ${chalk.red(`−${c.removed}`)}` : '';
  return `${KIND_COLOR[c.kind](CHANGE_MARK[c.kind])} ${shownName}${pad}${counts ? ` ${shownCounts}` : ''}`;
}

/** Spreads left and right text across the given width. */
function spread(left: string, right: string, width: number): string {
  const gap = width - stringWidth(left) - stringWidth(right);
  if (gap < 1) return truncate(left, Math.max(4, width - stringWidth(right) - 1)) + ' ' + right;
  return left + ' '.repeat(gap) + right;
}

/** What a terminal that came back after a restart shows until it runs again. */
function waitingLines(info: TerminalInfo | undefined, width: number, focused: boolean): string[] {
  const r = info?.resume;
  const w = Math.max(10, width - 6);
  const indent = (prefix: string, color: (s: string) => string) => (l: string) => `${prefix}${color(l)}`;
  const intro = r?.reported ? 'Before the restart, the program in this terminal asked to be started again with:' : 'Before the restart, this terminal ran:';
  const key = focused ? chalk.cyan : chalk.gray;
  const text = focused ? (s: string) => s : chalk.gray;
  return [
    '',
    ...wrapLines(intro, w).map(indent('  ', (s) => s)),
    '',
    ...wrapLines(commandText(r?.argv ?? info?.argv ?? []), w).map(indent('    ', chalk.bold)),
    ...(r?.cwd ? wrapLines(`in ${cleanText(r.cwd)}`, w).map(indent('    ', chalk.gray)) : []),
    '',
    `  ${key('enter ')}  ${text('run it again')}`,
    `  ${key('s     ')}  ${text('open a shell here instead')}`,
    `  ${key('ctrl+]')}  ${text('leave it waiting')}`,
  ];
}

/** A chat that exists only here until its first message is sent. */
function draftChat(): Chat {
  const now = new Date().toISOString();
  return { id: newChatId(), title: 'New chat', createdAt: now, updatedAt: now, messages: [] };
}

function withChat(list: ChatSummary[], chat: Chat): ChatSummary[] {
  if (!chat.messages.length) return list;
  const s: ChatSummary = { id: chat.id, title: chat.title, updatedAt: chat.updatedAt };
  return [s, ...list.filter((c) => c.id !== chat.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function applyDelta(c: Chat, d: Events['chat.delta']): Chat {
  const m = c.messages[d.index];
  if (!m) return c;
  const messages = c.messages.slice();
  messages[d.index] = {
    ...m,
    content: m.content + (d.content ?? ''),
    reasoning: d.reasoning ? (m.reasoning ?? '') + d.reasoning : m.reasoning,
  };
  return { ...c, messages };
}

function applyPatch(s: Settings, patch: SettingsPatch): Settings {
  const { currency, budget, ...rest } = patch;
  const next: Settings = { ...s, ...rest };
  if (currency === null) delete next.currency;
  else if (currency) next.currency = currency;
  if (budget === null) delete next.budget;
  else if (budget !== undefined) next.budget = budget;
  return next;
}

export function App({ link, initial, onQuit }: { link: ServiceLink; initial: ServiceState; onQuit: () => void }) {
  const { stdout } = useStdout();
  const [size, setSize] = useState({ cols: stdout.columns || 100, rows: stdout.rows || 30 });
  useEffect(() => {
    const onResize = () => setSize({ cols: stdout.columns, rows: stdout.rows });
    stdout.on('resize', onResize);
    return () => {
      stdout.off('resize', onResize);
    };
  }, [stdout]);
  const cols = Math.max(40, size.cols);
  const rows = Math.max(12, size.rows);
  const sidebarW = cols >= 90 ? 28 : 0;
  const rightW = cols - sidebarW;
  const mainH = rows - 2; // status bar + one spare row that keeps Ink from flickering
  // The terminal fills the right side: a border around it and a title line.
  const termCols = Math.max(10, rightW - 2);
  const termRows = Math.max(3, mainH - 3);

  const [settings, setSettings] = useState<Settings>(initial.settings);
  // The extensions added, kept in a ref too, so code running right after a change sees the new list.
  const extRef = useRef<ExtensionInfo[]>(initial.extensions);
  const [extensions, setExtensionsState] = useState<ExtensionInfo[]>(initial.extensions);
  const setExtensions = useCallback((list: ExtensionInfo[]) => {
    extRef.current = list;
    setExtensionsState(list);
  }, []);

  const [chats, setChats] = useState<ChatSummary[]>(initial.chats);
  const [busyChats, setBusyChats] = useState<Set<string>>(() => new Set(initial.streaming));
  const [current, setCurrent] = useState<Chat>(draftChat);
  // The chat on screen and the reply being written in it, for event handlers.
  const currentIdRef = useRef(current.id);
  const streamRef = useRef<{ chatId: string; index: number; seq: number } | null>(null);
  const [mode, setMode] = useState<Mode>('input');
  // The selected line in the list, by key, so it stays put when the list changes.
  const [sideKey, setSideKey] = useState('');
  const [closing, setClosing] = useState<Term | null>(null);
  const [input, setInput] = useState('');
  const [notice, setNotice] = useState<{ text: string; tone: Tone } | null>(null);
  const lastBell = useRef(0);
  const [streamingIndex, setStreamingIndex] = useState<number | undefined>();
  const [scroll, setScroll] = useState(0);
  const [showReasoning, setShowReasoning] = useState(false);
  const [keyPrompt, setKeyPrompt] = useState<{ ext: ExtensionInfo; value: string } | null>(null);
  const [picker, setPicker] = useState<{ loading: boolean; items: PickerItem[]; index: number }>({ loading: false, items: [], index: 0 });
  const [loginUrl, setLoginUrl] = useState<string>();
  const [loginExt, setLoginExt] = useState<ExtensionInfo>();
  const loginActiveRef = useRef(false);
  const loginWaiterRef = useRef<((r: Events['login.finished']) => void) | undefined>(undefined);
  const noticeTimer = useRef<NodeJS.Timeout | undefined>(undefined);

  const flash = useCallback((text: string, tone: Tone = 'info', ms = 6000) => {
    setNotice({ text, tone });
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), ms);
  }, []);

  const terms = useTerminals({
    cols: termCols,
    rows: termRows,
    // Inside the terminal's border, under its title line.
    origin: { x: sidebarW + 1, y: 2 },
    focused: mode === 'terminal',
    onLeave: () => leaveTerminal(),
    onFocus: () => {
      if (mode === 'sidebar' || mode === 'terminal') setMode('terminal');
    },
    onMouseOutside: (ev) => onMouseOutside(ev),
    onMessage: (text, tone) => flash(text, tone, tone === 'error' ? 10000 : 6000),
    onActivity: (t, s) => {
      // Nothing to tell about the terminal being looked at.
      if (mode === 'terminal' && terms.shown && termKey(terms.shown) === termKey(t)) return;
      const msg = s.msg ? cleanText(s.msg) : '';
      const what = `${s.state === 'error' ? '' : 'is '}${describeActivity(s, false)}`;
      flash(`"${terminalName(t)}"${onMachine(t.machine)} ${what}${msg ? `: ${msg}` : ''}`, s.state === 'done' ? 'ok' : s.state === 'error' ? 'error' : 'info', s.state === 'blocked' ? 15000 : 8000);
      // A bell, at most every few seconds.
      if (Date.now() - lastBell.current > 3000) {
        lastBell.current = Date.now();
        process.stdout.write('\x07');
      }
    },
  });
  const termView = terms.shown !== null;
  const files = useFiles({
    linkFor: terms.linkFor,
    onMessage: (text, tone) => flash(text, tone, tone === 'error' ? 10000 : 6000),
  });
  const filesView = files.view !== null;
  // The first tree line in view; it moves only as far as the selection needs.
  const treeTop = useRef(0);
  // The changes view: the first file in view, whether the diff fills the view,
  // and side by side or not (null: as wide as the view allows).
  const changesTop = useRef(0);
  const [diffWide, setDiffWide] = useState(false);
  const [diffSplit, setDiffSplit] = useState<boolean | null>(null);
  // As drawn last: rows of the diff, whether they were side by side, and whether they would be by themselves.
  const diffDrawn = useRef({ rows: 0, split: false, auto: false });
  // The file view went away: give the keys back.
  useEffect(() => {
    if (!filesView && mode === 'files') setMode(sidebarW > 0 ? 'sidebar' : 'input');
  }, [filesView, mode, sidebarW]);
  // The terminal went away (closed elsewhere, or could not be reached): give the keys back.
  useEffect(() => {
    if (!termView && mode === 'terminal') setMode(sidebarW > 0 ? 'sidebar' : 'input');
  }, [mode, sidebarW, termView]);

  const updateSettings = useCallback(
    (patch: SettingsPatch) => {
      setSettings((s) => applyPatch(s, patch));
      link.call('settings.set', { patch }).catch((err: Error) => flash(`Could not save the settings: ${err.message}`, 'error'));
    },
    [flash, link],
  );

  /** Puts a chat on screen, with the position of its reply if one is being written. */
  const showChat = useCallback((chat: Chat, streaming?: StreamPos) => {
    currentIdRef.current = chat.id;
    streamRef.current = streaming ? { chatId: chat.id, index: streaming.index, seq: streaming.seq } : null;
    setStreamingIndex(streaming?.index);
    setCurrent(chat);
    setScroll(0);
  }, []);

  /** Loads the chat again from the service, for when an update was missed. */
  const resync = useCallback(
    (id: string) => {
      link.call('chat.get', { id }).then(
        (snap) => {
          if (currentIdRef.current === id) showChat(snap.chat, snap.streaming);
        },
        () => undefined,
      );
    },
    [link, showChat],
  );

  // Damaged data files are set aside by the service; tell the user where they went.
  useEffect(() => {
    if (initial.warnings.length) flash(initial.warnings.join(' '), 'error', 20000);
  }, [flash, initial]);

  // ---------- Updates from the service ----------
  useEffect(() => {
    const offs = [
      link.on('chat.updated', ({ chat, streaming }) => {
        setChats((list) => withChat(list, chat));
        setBusyChats((set) => {
          if (Boolean(streaming) === set.has(chat.id)) return set;
          const next = new Set(set);
          if (streaming) next.add(chat.id);
          else next.delete(chat.id);
          return next;
        });
        if (chat.id !== currentIdRef.current) return;
        streamRef.current = streaming ? { chatId: chat.id, index: streaming.index, seq: streaming.seq } : null;
        setStreamingIndex(streaming?.index);
        setCurrent(chat);
      }),
      link.on('chat.delta', (d) => {
        const s = streamRef.current;
        if (!s || s.chatId !== d.chatId || d.seq <= s.seq) return;
        if (d.seq !== s.seq + 1) return resync(d.chatId);
        s.seq = d.seq;
        setCurrent((c) => (c.id === d.chatId ? applyDelta(c, d) : c));
      }),
      link.on('chat.deleted', ({ id }) => {
        setChats((list) => list.filter((c) => c.id !== id));
        if (id === currentIdRef.current) showChat(draftChat());
      }),
      link.on('settings.updated', ({ settings: s }) => setSettings(s)),
      link.on('extensions.updated', ({ extensions: list }) => setExtensions(list)),
      link.on('login.finished', (r) => loginWaiterRef.current?.(r)),
      link.on('warning', ({ message }) => flash(message, 'error', 20000)),
      link.onStatus((status) => {
        if (status === 'lost') {
          loginWaiterRef.current?.({ extension: '', ok: false, message: 'Lost the connection to the Diptych service.' });
          flash('Lost the connection to the Diptych service. Reconnecting…', 'error', 60000);
          return;
        }
        link.call('state.get', {}).then((st) => {
          setSettings(st.settings);
          setExtensions(st.extensions);
          setChats(st.chats);
          setBusyChats(new Set(st.streaming));
          flash(st.warnings.length ? st.warnings.join(' ') : 'Reconnected to the Diptych service.', st.warnings.length ? 'error' : 'ok');
          const id = currentIdRef.current;
          if (st.chats.some((c) => c.id === id)) resync(id);
          else {
            streamRef.current = null;
            setStreamingIndex(undefined);
            setCurrent((c) => (c.messages.length ? draftChat() : c));
          }
        }, () => undefined);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [flash, link, resync, setExtensions, showChat]);

  const streaming = streamingIndex !== undefined;

  // ---------- Sending messages ----------
  // The service writes the reply and sends it back as events, even if this window closes.
  const sendMessage = useCallback(
    async (text: string) => {
      if (streaming) {
        flash('Wait for the reply to finish before sending another message, or press Esc to stop it.', 'error');
        return;
      }
      setScroll(0);
      try {
        await link.call('chat.send', { chatId: current.id, text });
      } catch (err) {
        flash((err as Error).message, 'error', 10000);
      }
    },
    [current.id, flash, link, streaming],
  );

  // ---------- Model picker ----------
  const openPicker = useCallback(async () => {
    terms.hide();
    files.close();
    setMode('picker');
    setPicker({ loading: true, items: [], index: 0 });
    const items: PickerItem[] = [];
    if (!extRef.current.length) items.push({ kind: 'header', label: 'No AI models yet', hint: 'add one with /extensions add <folder>' });
    for (const ext of extRef.current) {
      if (!ext.status.configured) {
        items.push({ kind: 'header', label: ext.name, hint: `not set up · ${setupCommand(ext)}` });
        continue;
      }
      try {
        const models = await link.call('models.list', { extension: ext.id });
        items.push({ kind: 'header', label: ext.name, hint: models.length ? undefined : 'no models found' });
        for (const m of models) items.push({ kind: 'model', model: m });
      } catch (err) {
        items.push({ kind: 'header', label: ext.name, hint: (err as Error).message });
      }
    }
    const curIdx = items.findIndex((it) => it.kind === 'model' && it.model.provider === settings.provider && it.model.id === settings.model);
    const firstIdx = items.findIndex((it) => it.kind === 'model');
    setPicker({ loading: false, items, index: curIdx >= 0 ? curIdx : Math.max(0, firstIdx) });
  }, [files.close, link, settings.model, settings.provider, terms.hide]);

  const movePicker = (dir: 1 | -1) =>
    setPicker((p) => {
      let i = p.index;
      for (let n = 0; n < p.items.length; n++) {
        i = (i + dir + p.items.length) % p.items.length;
        if (p.items[i]?.kind === 'model') return { ...p, index: i };
      }
      return p;
    });

  // ---------- Setting extensions up ----------
  /**
   * After an extension is set up: chat with it right away if nothing else is
   * ready, or let the person pick one of its models.
   */
  const switchTo = useCallback(
    async (ext: ExtensionInfo, done: string) => {
      if (settings.provider === ext.id && settings.model) return flash(done, 'ok', 8000);
      if (extRef.current.find((e) => e.id === settings.provider)?.status.configured) {
        flash(`${done} Pick a model to use it.`, 'ok', 8000);
        return void openPicker();
      }
      try {
        const models = await link.call('models.list', { extension: ext.id });
        if (models[0]) {
          updateSettings({ provider: ext.id, model: models[0].id });
          return flash(`${done} You can start typing right away.`, 'ok', 8000);
        }
      } catch {
        // the picker shows why
      }
      flash(`${done} Pick a model to use it.`, 'ok', 8000);
      void openPicker();
    },
    [flash, link, openPicker, settings.model, settings.provider, updateSettings],
  );

  /** Chats move to another extension that is ready when the one in use stops being. */
  const moveOff = useCallback(
    async (id: string) => {
      if (settings.provider !== id) return;
      const other = extRef.current.find((e) => e.id !== id && e.status.configured);
      if (!other) return;
      const models = await link.call('models.list', { extension: other.id }).catch(() => []);
      if (models[0]) updateSettings({ provider: other.id, model: models[0].id });
    },
    [link, settings.provider, updateSettings],
  );

  /** The extension a /login or /logout means: the one named, or the only one with a sign-in. */
  const signInExtension = (name: string | undefined, cmd: string): ExtensionInfo | undefined => {
    const withSignIn = extRef.current.filter((e) => e.auth.type === 'signin');
    if (name) {
      const ext = findExtension(extRef.current, name);
      if (!ext) flash(`No extension named "${name}". Type /extensions to see yours.`, 'error');
      else if (ext.auth.type !== 'signin') flash(`${ext.name} has no sign-in.${ext.auth.type === 'apiKey' ? ` Set its key with /key ${shortName(ext.id)}.` : ''}`, 'error');
      else return ext;
      return undefined;
    }
    if (withSignIn.length === 1) return withSignIn[0];
    if (!withSignIn.length) flash('None of your extensions has a sign-in.', 'error');
    else flash(`Usage: /${cmd} <name>, one of: ${withSignIn.map((e) => shortName(e.id)).join(', ')}`, 'error');
    return undefined;
  };

  // The service waits for the browser to come back; this window only opens the page.
  const doLogin = useCallback(
    async (ext: ExtensionInfo) => {
      if (loginActiveRef.current) return;
      loginActiveRef.current = true;
      setLoginExt(ext);
      setLoginUrl(undefined);
      setMode('login');
      const finished = new Promise<Events['login.finished']>((resolve) => (loginWaiterRef.current = resolve));
      try {
        const { url } = await link.call('login.start', { extension: ext.id });
        setLoginUrl(url);
        open(url).catch(() => undefined);
        const r = await finished;
        if (!r.ok) throw new Error(r.message ?? `Signing in to ${ext.name} failed.`);
        const now = extRef.current.find((e) => e.id === ext.id);
        const who = r.account ? ` (${r.account})` : '';
        if (now?.status.configured) await switchTo(now, `Connected to ${ext.name}${who}.${now.status.detail ? ` ${now.status.detail}` : ''}`);
        else flash(now?.status.detail ?? `You are signed in, but ${ext.name} is not ready to chat.`, 'error', 10000);
      } catch (err) {
        flash((err as Error).message, 'error', 10000);
      } finally {
        loginActiveRef.current = false;
        loginWaiterRef.current = undefined;
        setMode('input');
      }
    },
    [flash, link, switchTo],
  );

  const doLogout = useCallback(
    async (ext: ExtensionInfo) => {
      if (!ext.status.configured && !ext.status.account) {
        flash(`You are not signed in to ${ext.name}.`);
        return;
      }
      try {
        const { revoked } = await link.call('logout', { extension: ext.id });
        await moveOff(ext.id);
        flash(
          revoked
            ? `Disconnected from ${ext.name}.`
            : `You are signed out on this computer, but ${ext.name} did not confirm it. You can also disconnect Diptych in your ${ext.name} account settings.`,
          revoked ? 'ok' : 'error',
          10000,
        );
      } catch (err) {
        flash((err as Error).message, 'error', 10000);
      }
    },
    [flash, link, moveOff],
  );

  const addExtension = useCallback(
    async (folder: string) => {
      const where = nodePath.resolve(folder === '~' || folder.startsWith('~/') || folder.startsWith('~\\') ? nodePath.join(os.homedir(), folder.slice(1)) : folder);
      try {
        const before = new Set(extRef.current.map((e) => `${e.id}@${e.version}`));
        const list = await link.call('extensions.addLocal', { path: where });
        setExtensions(list);
        const added = list.find((e) => !before.has(`${e.id}@${e.version}`));
        flash(`Added ${added?.name ?? 'the extension'}. Extensions from a folder are not reviewed: add only those you trust.`, 'ok', 10000);
      } catch (err) {
        flash((err as Error).message, 'error', 10000);
      }
    },
    [flash, link, setExtensions],
  );

  const removeExtension = useCallback(
    async (name: string) => {
      const ext = findExtension(extRef.current, name);
      if (!ext) return flash(`No extension named "${name}". Type /extensions to see yours.`, 'error');
      try {
        const list = await link.call('extensions.remove', { id: ext.id });
        setExtensions(list);
        await moveOff(ext.id);
        flash(`Removed ${ext.name}.`, 'ok');
      } catch (err) {
        flash((err as Error).message, 'error', 10000);
      }
    },
    [flash, link, moveOff, setExtensions],
  );

  // ---------- Commands ----------
  // A reply being written keeps going in the background.
  const startNewChat = useCallback(() => {
    terms.hide();
    files.close();
    showChat(draftChat());
    setMode('input');
  }, [files.close, showChat, terms.hide]);

  const newTerminal = useCallback(
    (machine?: string) => {
      void terms.create(machine).then((ok) => {
        if (!ok) return;
        files.close();
        setMode('terminal');
      });
    },
    [files.close, terms.create],
  );

  /**
   * Shows the files of a folder on a machine, or on this computer when `machine`
   * is undefined. Without a path: the folder the app was started in here, the
   * home folder on a machine. `~` is the home folder. `select` is the entry to
   * start on.
   */
  const openFiles = useCallback(
    (machine: string | undefined, where?: string, select?: string) => {
      void files.open(machine, folderPath(machine, where), select).then((ok) => {
        if (!ok) return;
        terms.hide();
        treeTop.current = 0;
        setMode('files');
      });
    },
    [files.open, terms.hide],
  );

  /** Shows what changed since the last commit in the git repository a folder is in; paths as for openFiles. */
  const openChanges = useCallback(
    (machine: string | undefined, where?: string, select?: string) => {
      void files.openChanges(machine, folderPath(machine, where), select).then((ok) => {
        if (!ok) return;
        terms.hide();
        changesTop.current = 0;
        setDiffWide(false);
        setMode('files');
      });
    },
    [files.openChanges, terms.hide],
  );

  const runCommand = useCallback(
    (cmd: Command) => {
      switch (cmd.kind) {
        case 'new':
          return startNewChat();
        case 'model':
          return void openPicker();
        case 'key': {
          const ext = findExtension(extRef.current, cmd.name);
          if (!ext) return flash(`No extension named "${cmd.name}". Type /extensions to see yours.`, 'error');
          if (ext.auth.type !== 'apiKey') return flash(`${ext.name} does not use an API key.${ext.auth.type === 'signin' ? ` Sign in with /login ${shortName(ext.id)}.` : ''}`, 'error');
          setKeyPrompt({ ext, value: '' });
          return setMode('prompt');
        }
        case 'login': {
          const ext = signInExtension(cmd.name, 'login');
          return void (ext && doLogin(ext));
        }
        case 'logout': {
          const ext = signInExtension(cmd.name, 'logout');
          return void (ext && doLogout(ext));
        }
        case 'extensions':
          if (cmd.action === 'add') return void addExtension(cmd.path);
          if (cmd.action === 'remove') return void removeExtension(cmd.name);
          terms.hide();
          files.close();
          return setMode('extensions');
        case 'thinking': {
          const v = cmd.value ?? !settings.thinking;
          updateSettings({ thinking: v });
          return flash(`Thinking ${v ? 'on' : 'off'}.`, 'ok');
        }
        case 'effort':
          updateSettings({ effort: cmd.value });
          return flash(`Thinking effort: ${cmd.value}.`, 'ok');
        case 'system':
          updateSettings({ systemPrompt: cmd.text });
          return flash(cmd.text ? 'System prompt saved.' : 'System prompt cleared.', 'ok');
        case 'currency':
          if (cmd.value === undefined) {
            const c = settings.currency;
            return flash(c ? `Costs also shown in ${c.code}: 1 USD = ${c.rate} ${c.code}` : 'Costs are shown in USD only. Example: /currency EUR 0.92');
          }
          if (cmd.value === null) {
            updateSettings({ currency: null });
            return flash('Costs are shown in USD only.', 'ok');
          }
          updateSettings({ currency: cmd.value });
          return flash(`Costs also shown in ${cmd.value.code}: 1 USD = ${cmd.value.rate} ${cmd.value.code}`, 'ok');
        case 'delete':
          if (!current.messages.length) return flash('This chat is already empty.');
          return setMode('confirm');
        case 'terminal':
          return newTerminal(cmd.machine);
        case 'files':
        case 'changes': {
          // A machine's name first, or 'local' for this computer, then the path.
          const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(cmd.args);
          const first = m?.[1];
          const machine = first && terms.groups.some((g) => g.machine === first) ? first : undefined;
          const show = cmd.kind === 'files' ? openFiles : openChanges;
          if (first === 'local' || machine) return show(machine, m?.[2]?.trim() || undefined);
          return show(undefined, cmd.args || undefined);
        }
        case 'help':
          return setMode('help');
        case 'quit':
          return onQuit();
        case 'error':
          return flash(cmd.message, 'error');
      }
    },
    [addExtension, current.messages.length, doLogin, doLogout, files.close, flash, newTerminal, onQuit, openChanges, openFiles, openPicker, removeExtension, settings.currency, settings.thinking, startNewChat, terms.groups, terms.hide, updateSettings],
  );

  const onSubmit = useCallback(
    (raw: string) => {
      const text = raw.trim();
      setInput('');
      if (!text) return;
      const cmd = parseCommand(text);
      if (cmd) return runCommand(cmd);
      void sendMessage(text);
    },
    [runCommand, sendMessage],
  );

  const saveKey = (value: string) => {
    if (!keyPrompt) return;
    const key = value.trim();
    const ext = keyPrompt.ext;
    setKeyPrompt(null);
    setMode('input');
    if (!key) return flash('No key entered.', 'error');
    // The key goes to the service once and is never sent back.
    link.call('keys.set', { extension: ext.id, apiKey: key }).then(
      (list) => {
        setExtensions(list);
        void switchTo(ext, `${ext.name} key saved.`);
      },
      (err: Error) => flash(`The key was not saved: ${err.message}`, 'error'),
    );
  };

  // ---------- Layout ----------
  // The file view fills the right side: a border, a title line, then the tree beside a preview.
  const filesInnerW = rightW - 2;
  const filesBodyH = Math.max(3, mainH - 3);
  const treeW = filesInnerW >= 60 ? Math.max(24, Math.min(44, Math.floor(filesInnerW * 0.35))) : filesInnerW;
  const previewW = filesInnerW - treeW - 1;
  const innerW = rightW - 4;
  const inputLines = mode === 'input' ? visibleInputLines(input, innerW - 2, 5) : 1;
  const inputBoxH = inputLines + 2;
  const noticeLines = notice ? wrapLines(notice.text, rightW - 1).slice(0, 3).map((l) => ` ${l}`) : [];
  const noticeH = noticeLines.length;
  const chatBoxH = Math.max(5, mainH - inputBoxH - noticeH);
  const chatInnerH = Math.max(2, chatBoxH - 3);

  const lines = useMemo(
    () => buildChatLines(current.messages, { width: innerW, showReasoning, streamingIndex, currency: settings.currency, extensions }),
    [current.messages, innerW, showReasoning, streamingIndex, settings.currency, extensions],
  );
  const maxScroll = Math.max(0, lines.length - chatInnerH);
  const effScroll = Math.min(scroll, maxScroll);
  const start = Math.max(0, lines.length - chatInnerH - effScroll);
  const visible = lines.slice(start, start + chatInnerH);

  // Terminals first (there are few): this computer's, then each machine's. Then chats.
  const sideItems = useMemo<SideItem[]>(() => {
    const out: SideItem[] = [];
    if (terms.available) {
      for (const g of terms.groups) {
        const m = g.machine;
        out.push({ key: `__newterm:${m ?? ''}`, kind: 'new-terminal', label: '+ New terminal', machine: m });
        const names = g.terminals.map(terminalName);
        g.terminals.forEach((t, i) => {
          const name = names[i]!;
          const label = names.filter((n) => n === name).length > 1 ? `${name} #${t.id}` : name;
          out.push({ key: `t:${termKey(t)}`, kind: 'terminal', id: t.id, term: t, label, machine: m });
        });
      }
    }
    out.push({ key: '__new', kind: 'new-chat', label: '+ New chat' });
    for (const c of chats) out.push({ key: c.id, kind: 'chat', id: c.id, label: c.title });
    return out;
  }, [chats, terms.available, terms.groups]);
  const currentKey = terms.shown ? `t:${termKey(terms.shown)}` : filesView ? '' : current.id;
  const sidebarIndex = Math.max(0, sideItems.findIndex((it) => it.key === sideKey));
  const selectedItem = sideItems[sidebarIndex];
  // The list's lines: section titles are lines of their own; only items can be selected.
  // With machines, each has a section of its own, and this computer's is named too.
  const withMachines = terms.groups.length > 1;
  const sideLines: { key: string; text: string; item?: number }[] = [];
  sideItems.forEach((it, i) => {
    if (it.kind === 'new-terminal') {
      if (i > 0) sideLines.push({ key: `h:gap:${it.key}`, text: ' ' });
      const g = terms.groups.find((x) => x.machine === it.machine);
      const note =
        g?.state === 'unreachable' ? chalk.red(' · not reachable') : g?.state === 'connecting' && it.machine ? chalk.gray(' · connecting…') : '';
      sideLines.push({ key: `h:${it.key}`, text: chalk.bold(withMachines ? (it.machine ?? 'This computer') : 'Terminals') + note });
    }
    if (it.kind === 'new-chat') {
      if (i > 0) sideLines.push({ key: 'h:gap', text: ' ' });
      sideLines.push({ key: 'h:c', text: chalk.bold('Chats') });
    }
    sideLines.push({ key: it.key, text: it.label, item: i });
  });
  const sideListH = mainH - 2;
  const sideSel = Math.max(0, sideLines.findIndex((l) => l.key === (mode === 'sidebar' ? selectedItem?.key : currentKey)));
  const sideFrom = Math.max(0, Math.min(sideSel - sideListH + 1, sideLines.length - sideListH));
  const focusList = () => {
    // Over files, the place in the list is their machine's.
    const near = filesView ? `__newterm:${files.view?.machine ?? ''}` : currentKey;
    setSideKey(sideItems.some((it) => it.key === near) ? near : '__new');
    setMode('sidebar');
    terms.refresh();
  };
  /** ctrl+] in a terminal: back to the list, or to the chat when the list is hidden. */
  /** esc in the file view: back to the list, or to the chat when the list is hidden. */
  const leaveFiles = () => {
    files.close();
    if (sidebarW > 0) return focusList();
    setMode('input');
  };
  const leaveTerminal = () => {
    if (sidebarW > 0) return focusList();
    terms.hide();
    setMode('input');
  };
  /** Opens what a list item stands for, as enter or a click does. */
  const activateItem = (it: SideItem) => {
    if (it.kind === 'new-chat') startNewChat();
    else if (it.kind === 'chat') {
      openChat(it.id!);
      setMode('input');
    } else if (it.kind === 'new-terminal') newTerminal(it.machine);
    else
      void terms.show({ machine: it.machine, id: it.id! }).then((ok) => {
        if (!ok) return;
        files.close();
        setMode('terminal');
      });
  };
  /** Clicks around a terminal: the list opens what was clicked, the terminal's frame gives it the keys. */
  const onMouseOutside = (ev: MouseEvent) => {
    if (ev.button !== 0 || ev.motion || ev.wheel) return;
    if (mode !== 'sidebar' && mode !== 'terminal') return;
    if (ev.x < sidebarW) {
      // Open on release, so the rest of the click is not left for the next screen.
      if (!ev.release || ev.y < 1 || ev.y > sideListH) return;
      const line = sideLines[sideFrom + ev.y - 1];
      const it = line?.item === undefined ? undefined : sideItems[line.item];
      if (!it) return;
      setSideKey(it.key);
      activateItem(it);
    } else if (!ev.release && ev.y < mainH && terms.shown) setMode('terminal');
  };
  const openChat = (id: string) => {
    terms.hide();
    files.close();
    if (id === current.id) return;
    link.call('chat.get', { id }).then(
      (snap) => showChat(snap.chat, snap.streaming),
      (err: Error) => flash(err.message, 'error'),
    );
  };

  // ---------- Keyboard ----------
  useInput((inp, key) => {
    // A terminal with the keys gets them all as typed, ctrl+c included (see useTerminals).
    if (mode === 'terminal') return;
    // Mouse reports are handled with the terminal; they are not key presses.
    if (isMouseInput(inp)) return;
    // Quitting leaves replies running in the service; they are saved when done.
    if (key.ctrl && inp === 'c') {
      onQuit();
      return;
    }
    if (mode === 'login') {
      if (key.escape) link.call('login.cancel', {}).catch(() => undefined);
      return;
    }
    if (mode === 'prompt') {
      if (key.escape) {
        setKeyPrompt(null);
        setMode('input');
      }
      return;
    }
    if (mode === 'confirm' && closing) {
      if (inp === 'y' || inp === 'Y') void terms.close(closing);
      if (inp === 'y' || inp === 'Y' || inp === 'n' || inp === 'N' || key.escape) {
        setClosing(null);
        setMode('sidebar');
      }
      return;
    }
    if (mode === 'confirm') {
      if (inp === 'y' || inp === 'Y') {
        const id = current.id;
        showChat(draftChat());
        setChats((list) => list.filter((c) => c.id !== id));
        setMode('input');
        link.call('chat.delete', { id }).then(
          () => flash('Chat deleted.', 'ok'),
          (err: Error) => flash(err.message, 'error'),
        );
      } else if (inp === 'n' || inp === 'N' || key.escape) setMode('input');
      return;
    }
    if (mode === 'help' || mode === 'extensions') {
      if (key.escape || key.return || inp === 'q') setMode('input');
      return;
    }
    if (mode === 'picker') {
      if (key.escape) setMode('input');
      else if (key.upArrow) movePicker(-1);
      else if (key.downArrow) movePicker(1);
      else if (key.return) {
        const it = picker.items[picker.index];
        if (it?.kind === 'model') {
          updateSettings({ provider: it.model.provider, model: it.model.id });
          flash(`Model: ${providerLook(it.model.provider, extensions).name} · ${it.model.label}`, 'ok');
        }
        setMode('input');
      }
      return;
    }

    if (mode === 'files' && files.changes) {
      const v = files.changes;
      const page = Math.max(1, filesBodyH - 3);
      const total = diffDrawn.current.rows;
      if (key.escape) return diffWide ? setDiffWide(false) : leaveFiles();
      if (key.shift && key.upArrow) return v.scrollDiff(-3, total);
      if (key.shift && key.downArrow) return v.scrollDiff(3, total);
      if (key.upArrow) return v.move(-1);
      if (key.downArrow) return v.move(1);
      if (key.pageUp) return v.scrollDiff(-page, total);
      if (key.pageDown) return v.scrollDiff(page, total);
      if (key.return || key.rightArrow) return setDiffWide(true);
      if (key.leftArrow) return setDiffWide(false);
      if (inp === 's') {
        // Back to what fits the view, when that is what was asked for.
        const next = !diffDrawn.current.split;
        return setDiffSplit(next === diffDrawn.current.auto ? null : next);
      }
      if (inp === 'r') return v.refresh();
      if (inp === 'f') {
        // The file in the tree; a deleted one's folder.
        const c = v.selectedChange();
        return openFiles(v.machine, v.root, c ? v.absolute(c.path) : undefined);
      }
    }

    if (mode === 'files' && files.browser) {
      const b = files.browser;
      const page = Math.max(1, filesBodyH - 2);
      if (key.escape) return leaveFiles();
      if (key.shift && key.upArrow) return b.scrollPreview(-3);
      if (key.shift && key.downArrow) return b.scrollPreview(3);
      if (key.upArrow) return b.move(-1);
      if (key.downArrow) return b.move(1);
      if (key.pageUp) return b.scrollPreview(-page);
      if (key.pageDown) return b.scrollPreview(page);
      if (key.rightArrow) return void b.right();
      if (key.leftArrow) return b.left();
      if (key.return) return void b.activate();
      if (key.backspace || key.delete) {
        const up = parentPath(b.root, b.sep);
        // On the folder it came from.
        if (up) openFiles(b.machine, up, b.root);
        return;
      }
      if (inp === 'r') return b.refresh();
      // The repository of the selected entry, which may be further down the tree.
      if (inp === 'd') return openChanges(b.machine, b.selectedFolder(), b.selected);
    }

    if (key.escape) {
      if (termView) {
        if (mode === 'sidebar') setMode('terminal');
      } else if (filesView) {
        if (mode === 'sidebar') setMode('files');
      } else if (streaming) link.call('chat.stop', { chatId: current.id }).catch(() => undefined);
      else if (mode === 'sidebar') setMode('input');
      return;
    }
    if (key.ctrl && inp === 'n') return startNewChat();
    if (key.ctrl && inp === 'p') return void openPicker();
    if (key.ctrl && inp === 't') return runCommand({ kind: 'thinking' });
    if (key.ctrl && inp === 'r') return setShowReasoning((s) => !s);
    if (key.tab && sidebarW > 0) {
      if (mode === 'sidebar') setMode(termView ? 'terminal' : filesView ? 'files' : 'input');
      else focusList();
      return;
    }
    if (termView && (key.pageUp || key.pageDown)) return terms.scrollHistory(key.pageUp ? -(termRows - 1) : termRows - 1);
    if (key.pageUp) return setScroll((s) => Math.min(maxScroll, s + Math.max(1, chatInnerH - 2)));
    if (key.pageDown) return setScroll((s) => Math.max(0, s - Math.max(1, chatInnerH - 2)));

    if (mode === 'sidebar') {
      const it = selectedItem;
      if (key.upArrow) setSideKey(sideItems[Math.max(0, sidebarIndex - 1)]?.key ?? '');
      else if (key.downArrow) setSideKey(sideItems[Math.min(sideItems.length - 1, sidebarIndex + 1)]?.key ?? '');
      else if (key.return && it) activateItem(it);
      else if (inp === 'f' && it) {
        // The files of the terminal's folder, or of its machine's home folder.
        if (it.term) openFiles(it.machine, it.term.cwd);
        else openFiles(it.machine);
      } else if (inp === 'd' && it) {
        // What changed in the git repository of the terminal's folder.
        if (it.term) openChanges(it.machine, it.term.cwd);
        else openChanges(it.machine);
      } else if ((inp === 'x' || key.delete) && it?.term) {
        setClosing(it.term);
        setMode('confirm');
      }
      return;
    }
    if (mode === 'input') {
      if (key.upArrow) setScroll((s) => Math.min(maxScroll, s + 3));
      else if (key.downArrow) setScroll((s) => Math.max(0, s - 3));
    }
  });

  // ---------- Views ----------
  const curExt = extensions.find((e) => e.id === settings.provider);
  const look = settings.provider ? providerLook(settings.provider, extensions) : undefined;
  const configured = Boolean(curExt?.status.configured);
  const modelName = look ? `${look.name}${settings.model ? ` · ${settings.model}` : ''}` : 'No model';
  const chatCost = current.messages.reduce((sum, m) => sum + (m.costUsd ?? 0), 0);
  const hasCost = current.messages.some((m) => m.costUsd !== undefined);

  const welcome = (): string[] => {
    const out: string[] = [];
    out.push('');
    out.push(chalk.bold.cyan(`  ${APP_DISPLAY_NAME}`) + chalk.gray('  ·  the AI models you choose, in one terminal'));
    out.push('');
    out.push(chalk.bold('  AI models'));
    if (!extensions.length) {
      out.push(chalk.gray('   None yet. Diptych comes without any: add the ones you want as extensions.'));
      out.push(`   ${chalk.yellow('/extensions add <folder>'.padEnd(28))}${chalk.gray('add one from a folder')}`);
    }
    for (const ext of extensions) {
      const ok = ext.status.configured;
      const extra = ok && ext.status.account ? chalk.gray(` (${ext.status.account})`) : '';
      out.push(ok ? `   ${chalk.green('✓')} ${ext.name}${extra}` : `   ${chalk.gray('○')} ${ext.name.padEnd(24)}${chalk.yellow(setupCommand(ext))}`);
    }
    out.push('');
    out.push(chalk.gray(extensions.length ? '  Type a message and press Enter. ctrl+p switches models, /help lists all commands.' : '  /help lists all commands.'));
    return out.flatMap((l) => wrapLines(l, innerW));
  };

  const helpLines = (): string[] => {
    const out = [chalk.bold.cyan('Commands'), ''];
    for (const [c, d] of COMMAND_HELP) out.push(`  ${chalk.yellow(c.padEnd(24))} ${d}`);
    out.push('', chalk.bold.cyan('Shortcuts'), '');
    const keys: [string, string][] = [
      ['enter', 'send  (alt+enter: new line)'],
      ['ctrl+p', 'pick a model'],
      ['ctrl+n', 'new chat'],
      ['ctrl+t', 'toggle thinking mode'],
      ['ctrl+r', 'show/hide the thinking'],
      ['tab', 'go to the list of chats and terminals'],
      ['ctrl+]', 'leave a terminal'],
      ['x', 'close the terminal selected in the list'],
      ['f', 'browse the files of the terminal selected in the list'],
      ['↑↓ → ← enter', 'move and open folders in the file view'],
      ['shift+↑↓ pgup pgdn', 'scroll the file shown'],
      ['backspace', 'go up a folder in the file view'],
      ['d', 'see what changed since the last git commit, from the list or the file view'],
      ['enter / s', 'in the changes: show the diff wide / side by side'],
      ['shift+pgup / wheel', 'scroll back through a terminal\'s history'],
      ['↑ ↓ / pgup pgdn', 'scroll messages'],
      ['esc', 'stop the reply / close'],
      ['ctrl+c', 'quit'],
    ];
    for (const [k, d] of keys) out.push(`  ${chalk.yellow(k.padEnd(24))} ${d}`);
    out.push('', chalk.gray('Press Esc to close'));
    return out.flatMap((l) => wrapLines(l, innerW)).slice(0, chatInnerH);
  };

  const extensionLines = (): string[] => {
    const out = [chalk.bold.cyan('Extensions'), ''];
    if (!extensions.length) out.push(chalk.gray('  No extensions yet. Each AI model comes as an extension you add.'));
    for (const ext of extensions) {
      const state = ext.status.configured ? chalk.green('ready') : chalk.yellow(`not set up · ${setupCommand(ext)}`);
      out.push(`  ${ext.status.configured ? chalk.green('✓') : chalk.gray('○')} ${ext.name.padEnd(20)} ${state}`);
      out.push(chalk.gray(`      ${ext.id} ${ext.version}${ext.local ? ' · from a folder' : ''}`));
    }
    out.push('', chalk.gray('/extensions add <folder> adds one · /extensions remove <name> removes one'), chalk.gray('Press Esc to close'));
    return out.flatMap((l) => wrapLines(l, innerW)).slice(0, chatInnerH);
  };

  const pickerLines = (): string[] => {
    if (picker.loading) return [chalk.gray('Loading models…')];
    const out: string[] = [];
    let selectedLine = 0;
    picker.items.forEach((it, i) => {
      if (it.kind === 'header') {
        if (out.length) out.push('');
        out.push(chalk.bold(it.label) + (it.hint ? chalk.gray(`  ${it.hint}`) : ''));
        return;
      }
      const m = it.model;
      const isCur = m.provider === settings.provider && m.id === settings.model;
      const label = `${isCur ? '●' : ' '} ${m.label}${m.label !== m.id ? chalk.gray(`  ${m.id}`) : ''}${m.note ? chalk.gray(` · ${m.note}`) : ''}`;
      if (i === picker.index) {
        selectedLine = out.length;
        out.push(chalk.cyan(`› ${label}`));
      } else out.push(`  ${label}`);
    });
    out.push('', chalk.gray('↑ ↓ select · enter confirm · esc close'));
    // Keep the selected line in view
    const from = Math.max(0, Math.min(selectedLine - Math.floor(chatInnerH / 2), out.length - chatInnerH));
    return out.slice(from, from + chatInnerH).map((l) => truncate(l, innerW + 20));
  };

  let panel: React.ReactNode;
  if (mode === 'help') panel = <Text>{helpLines().join('\n')}</Text>;
  else if (mode === 'extensions') panel = <Text>{extensionLines().join('\n')}</Text>;
  else if (mode === 'picker') panel = <Text>{pickerLines().join('\n')}</Text>;
  else if (mode === 'prompt' && keyPrompt) {
    const ext = keyPrompt.ext;
    const where = ext.auth.type === 'apiKey' && ext.auth.keyUrl ? ` Get one at ${ext.auth.keyUrl}` : '';
    panel = (
      <Box flexDirection="column">
        <Text bold>{`${ext.name} API key`}</Text>
        <Text color="gray">{wrapLines(`Paste your key and press Enter (Esc to cancel). The key is stored only on this computer.${where}`, innerW).join('\n')}</Text>
        <Text> </Text>
        <Box borderStyle="round" borderColor="cyan" paddingX={1} width={Math.min(innerW, 70)}>
          <TextInput
            value={keyPrompt.value}
            onChange={(v) => setKeyPrompt({ ...keyPrompt, value: v })}
            onSubmit={saveKey}
            focus
            mask
            width={Math.min(innerW, 70) - 4}
            maxLines={1}
          />
        </Box>
      </Box>
    );
  } else if (mode === 'login') {
    panel = (
      <Box flexDirection="column">
        <Text bold>{loginExt?.auth.type === 'signin' ? loginExt.auth.label : 'Sign in'}</Text>
        <Text color="gray">{wrapLines('Finish signing in on the browser page that opened. Press Esc to cancel.', innerW).join('\n')}</Text>
        <Text> </Text>
        {loginUrl ? (
          <Text>{wrapLines(chalk.gray('If your browser did not open, copy this address into it:\n') + chalk.blue(loginUrl), innerW).slice(0, chatInnerH - 4).join('\n')}</Text>
        ) : (
          <Text color="gray">Preparing…</Text>
        )}
      </Box>
    );
  } else if (mode === 'confirm' && !closing) {
    panel = (
      <Text>
        {`${chalk.bold(`Delete "${current.title}"?`)}\n\n${chalk.gray('This cannot be undone.  ')}${chalk.yellow('y')} yes · ${chalk.yellow('n')} no`}
      </Text>
    );
  } else {
    panel = <Text>{(current.messages.length ? visible : welcome()).join('\n')}</Text>;
  }

  const headerRight = modelName;
  const header = spread(chalk.bold(current.messages.length ? current.title : 'New chat'), chalk.gray(headerRight), innerW);

  const statusRight = [
    configured ? chalk.green('●') : chalk.red('●'),
    modelName,
    curExt?.thinking ? `thinking: ${settings.thinking ? `on (${settings.effort})` : 'off'}` : '',
    hasCost ? `this chat ${formatCost(chatCost, settings.currency)}` : '',
    effScroll > 0 ? chalk.yellow(`↑ ${effScroll} lines up`) : '',
  ]
    .filter(Boolean)
    .join(chalk.gray('  '));
  const hints =
    mode === 'terminal'
      ? terms.shown?.state === 'waiting'
        ? 'enter run it again · s open a shell instead · ctrl+] leave'
        : terms.historyUp !== null
        ? '↑↓ pgup pgdn scroll · esc back to live · ctrl+] leave'
        : 'ctrl+] leave the terminal · shift+pgup or wheel: history'
      : mode === 'files' && files.changes
        ? diffWide
          ? '↑↓ file · ← list · s side by side · shift+↑↓ pgup pgdn scroll · f files · r reload · esc back'
          : '↑↓ select · enter wide · s side by side · shift+↑↓ pgup pgdn scroll · f files · r reload · esc back'
      : mode === 'files'
        ? '↑↓ select · → ← open, close · shift+↑↓ pgup pgdn scroll · backspace up · d changes · r reload · esc back'
      : mode === 'sidebar'
        ? `↑↓ select · enter open · f files · d changes${selectedItem?.term ? ' · x close' : ''}${termView ? ' · pgup history' : ''} · tab back`
        : streaming && !termView
          ? 'esc stop · ctrl+r thinking'
          : 'ctrl+p model · ctrl+n new · tab list · /help';
  const toneColor = (tone: Tone) => (tone === 'error' ? chalk.red : tone === 'ok' ? chalk.green : chalk.yellow);
  // Over a terminal, messages go in the status bar so the terminal keeps its size.
  const statusLeft =
    mode === 'confirm' && closing
      ? chalk.yellow(
          `Close "${terminalName(closing)}"${onMachine(closing.machine)}?${closing.waiting ? ' It will not run again.' : closing.status === 'running' ? ' Its program will be ended.' : ''}  y yes · n no`,
        )
      : (termView || filesView) && notice
        ? toneColor(notice.tone)(notice.text)
        : chalk.gray(hints);

  let termPane: React.ReactNode = null;
  let termStatus = '';
  if (terms.shown) {
    const t = terms.shown;
    const info = terms.list.find((x) => termKey(x) === termKey(t)) ?? t.info;
    const name = info ? terminalName(info) : `Terminal ${t.id}`;
    const act = info ? activityOf(info) : undefined;
    const actColor = !act ? chalk.green : act.state === 'blocked' ? chalk.yellow : act.state === 'error' ? chalk.red : act.state === 'done' ? chalk.green : act.state === 'working' ? chalk.cyan : chalk.gray;
    const running = actColor(act ? truncate(describeActivity(act), Math.max(12, termCols - stringWidth(name) - 6)) : 'running');
    const state =
      terms.historyUp !== null
        ? chalk.yellow(`history · ${terms.historyUp} ${terms.historyUp === 1 ? 'line' : 'lines'} up`)
        : t.state === 'waiting'
          ? chalk.cyan('waiting to run again')
        : t.state === 'connecting'
        ? chalk.yellow('connecting…')
        : t.state === 'lost'
          ? chalk.red('connection lost')
          : t.state === 'ended'
            ? chalk.gray(t.exitCode === null || t.exitCode === undefined ? 'ended' : `ended · exit code ${t.exitCode}`)
            : running;
    termStatus = `${name}${onMachine(t.machine)} · ${termCols}×${termRows}`;
    termPane = (
      <Box flexDirection="column" width={rightW} height={mainH} borderStyle="round" borderColor={mode === 'terminal' ? 'cyan' : 'gray'}>
        <Text>{spread(` ${chalk.bold(name)}${chalk.gray(onMachine(t.machine))}`, `${state} `, termCols)}</Text>
        <Box height={termRows} overflow="hidden">
          <Text>{t.state === 'waiting' ? waitingLines(info, termCols, mode === 'terminal').join('\n') : terms.lines.join('\n')}</Text>
        </Box>
      </Box>
    );
  }

  let filesPane: React.ReactNode = null;
  let filesStatus = '';
  if (files.browser) {
    const b = files.browser;
    const focused = mode === 'files';
    const treeRows = b.rows();
    const sel = Math.max(0, treeRows.findIndex((r) => r.kind === 'entry' && r.path === b.selected));
    let top = Math.min(treeTop.current, Math.max(0, treeRows.length - filesBodyH));
    if (sel < top) top = sel;
    else if (sel >= top + filesBodyH) top = sel - filesBodyH + 1;
    treeTop.current = top;
    const treeLines = treeRows.slice(top, top + filesBodyH).map((r) => {
      const indent = '  '.repeat(r.depth);
      if (r.kind === 'note') return (r.error ? chalk.red : chalk.gray)(cut(`${indent}  ${r.text}`, treeW));
      const mark = r.folder ? (r.expanded ? '▾' : '▸') : ' ';
      const link = r.entry.kind === 'link' && r.entry.target ? ` → ${safeText(r.entry.target)}` : '';
      const plain = cut(`${indent}${mark} ${safeText(r.name)}${link}${r.loading ? ' …' : ''}`, treeW);
      if (r.path === b.selected) return focused ? chalk.inverse(padTo(plain, treeW)) : chalk.bold(plain);
      return r.folder ? chalk.cyan(plain) : r.name.startsWith('.') || r.entry.kind === 'link' ? chalk.gray(plain) : plain;
    });

    const previewLines: string[] = [];
    const p = b.preview?.path === b.selected ? b.preview : undefined;
    const row = b.selectedRow();
    if (previewW >= 10 && row) {
      const facts: string[] = [];
      if (p?.size !== undefined) facts.push(formatSize(p.size));
      if (p?.partial !== undefined) facts.push(`first ${formatSize(p.partial)} shown`);
      if (p?.lines) facts.push(`${p.lines.length} ${p.lines.length === 1 ? 'line' : 'lines'}`);
      const folder = row.folder ? b.folders.get(row.path) : undefined;
      if (folder?.entries) facts.push(`${folder.entries.length} ${folder.entries.length === 1 ? 'item' : 'items'}`);
      const factText = facts.join(' · ');
      const name = cut(safeText(relativePath(b.root, row.path, b.sep)), Math.max(8, previewW - stringWidth(factText) - 2));
      previewLines.push(spread(chalk.bold(name), chalk.gray(factText), previewW));
      if (row.folder) previewLines.push('', chalk.gray(row.expanded ? 'enter or ← closes the folder' : 'enter or → opens the folder'));
      else if (!p || (p.loading && !p.lines)) previewLines.push(chalk.gray('Loading…'));
      else if (p.error) previewLines.push('', ...wrapLines(p.error, previewW).map((l) => chalk.red(l)));
      else if (p.binary) previewLines.push('', chalk.gray('Not a text file.'));
      else if (p.lines) previewLines.push(...numberedLines(p.lines, p.scroll, filesBodyH - 1, previewW));
    }

    const homeDir = os.homedir();
    const rootShown = !b.machine && (b.root === homeDir || b.root.startsWith(homeDir + nodePath.sep)) ? `~${b.root.slice(homeDir.length)}` : b.root;
    const lineInfo = p?.lines?.length ? `${p.scroll + 1}–${Math.min(p.scroll + filesBodyH - 1, p.lines.length)} of ${p.lines.length}` : '';
    const where = cutStart(safeText(rootShown), Math.max(10, filesInnerW - stringWidth(lineInfo) - stringWidth(onMachine(b.machine)) - 12));
    const title = spread(` ${chalk.bold('Files')} ${chalk.gray('·')} ${where}${chalk.gray(onMachine(b.machine))}`, `${chalk.gray(lineInfo)} `, filesInnerW);
    filesStatus = b.watching ? '' : chalk.yellow('not watching for changes · r reloads');
    filesPane = (
      <Box flexDirection="column" width={rightW} height={mainH} borderStyle="round" borderColor={focused ? 'cyan' : 'gray'}>
        <Text>{title}</Text>
        <Box flexDirection="row" height={filesBodyH}>
          <Box width={treeW} height={filesBodyH} overflow="hidden">
            <Text>{treeLines.join('\n')}</Text>
          </Box>
          {previewW >= 10 && (
            <>
              <Box width={1} height={filesBodyH} overflow="hidden">
                <Text color="gray">{Array.from({ length: filesBodyH }, () => '│').join('\n')}</Text>
              </Box>
              <Box width={previewW} height={filesBodyH} overflow="hidden">
                <Text>{previewLines.slice(0, filesBodyH).join('\n')}</Text>
              </Box>
            </>
          )}
        </Box>
      </Box>
    );
  }

  let changesPane: React.ReactNode = null;
  if (files.changes) {
    const v = files.changes;
    const focused = mode === 'files';
    // The list beside the diff; the diff alone when wide, the list alone when the view is narrow.
    const listW = diffWide ? 0 : treeW;
    const diffW = diffWide ? filesInnerW : filesInnerW - treeW - 1;
    const showDiff = diffW >= 10;
    const listLines: string[] = [];
    if (listW > 0) {
      const ch = v.changes;
      const sel = Math.max(0, ch.findIndex((c) => c.path === v.selected));
      let top = Math.min(changesTop.current, Math.max(0, ch.length - filesBodyH));
      if (sel < top) top = sel;
      else if (sel >= top + filesBodyH) top = sel - filesBodyH + 1;
      changesTop.current = top;
      if (!v.loaded) listLines.push(chalk.gray('Loading…'));
      else if (v.error) listLines.push(...wrapLines(v.error, listW).map((l) => chalk.red(l)));
      else if (!ch.length) listLines.push(chalk.gray('No changes'), '', ...wrapLines('Nothing differs from the last commit.', listW).map((l) => chalk.gray(l)));
      else for (const c of ch.slice(top, top + filesBodyH)) listLines.push(changeLine(c, listW, c.path === v.selected, focused));
    }

    const diffLines: string[] = [];
    const c = v.selectedChange();
    const d = v.diff?.path === v.selected ? v.diff : undefined;
    const auto = diffW >= 120;
    const split = diffSplit ?? auto;
    const sideRows = d?.diff && split ? splitRows(d.diff) : [];
    const oneRows = d?.diff && !split ? unifiedRows(d.diff) : [];
    const drawn = split ? sideRows.length : oneRows.length;
    diffDrawn.current = { rows: drawn, split, auto };
    const bodyH = filesBodyH - 1;
    const scroll = Math.min(d?.scroll ?? 0, Math.max(0, drawn - 1));
    if (showDiff && c) {
      const facts: string[] = [CHANGE_WORD[c.kind]];
      if (c.added !== undefined && (c.added || c.removed)) facts.push(`${chalk.green(`+${c.added}`)} ${chalk.red(`−${c.removed}`)}`);
      if (d?.truncated) facts.push('only the start shown');
      if (drawn > bodyH) facts.push(`${scroll + 1}–${Math.min(scroll + bodyH, drawn)} of ${drawn}`);
      const factText = facts.join(chalk.gray(' · '));
      const name = safeText(c.from ? `${c.from} → ${c.path}` : c.path);
      diffLines.push(spread(chalk.bold(cutStart(name, Math.max(8, diffW - stringWidth(factText) - 2))), factText, diffW));
      if (!d || (d.loading && !d.diff && !d.binary && !d.error && !d.note)) diffLines.push(chalk.gray('Loading…'));
      else if (d.error) diffLines.push('', ...wrapLines(d.error, diffW).map((l) => chalk.red(l)));
      else if (d.binary) diffLines.push('', chalk.gray('Not a text file.'));
      else if (d.note) diffLines.push('', chalk.gray(d.note));
      else if (!drawn) diffLines.push('', chalk.gray(c.kind === 'untracked' || c.kind === 'added' ? 'An empty file.' : 'No line changed.'));
      else {
        const digits = d.diff ? lineDigits(d.diff) : 1;
        diffLines.push(...(split ? sideBySideLines(sideRows, scroll, bodyH, diffW, digits) : unifiedLines(oneRows, scroll, bodyH, diffW, digits)));
      }
    } else if (showDiff && listW === 0) diffLines.push(chalk.gray(v.loaded ? 'No changes' : 'Loading…'));

    const homeDir = os.homedir();
    const rootShown = !v.machine && (v.root === homeDir || v.root.startsWith(homeDir + nodePath.sep)) ? `~${v.root.slice(homeDir.length)}` : v.root;
    const branch = v.branch ?? (v.head ? `detached at ${v.head.slice(0, 7)}` : v.loaded && !v.error ? 'no commits yet' : '');
    let added = 0;
    let removed = 0;
    for (const x of v.changes) {
      added += x.added ?? 0;
      removed += x.removed ?? 0;
    }
    const n = v.changes.length;
    const totals = n ? `${n}${v.truncated ? '+' : ''} ${n === 1 ? 'file' : 'files'}  ${chalk.green(`+${added}`)} ${chalk.red(`−${removed}`)}` : '';
    const label = ` ${chalk.bold('Changes')}${branch ? ` ${chalk.gray('·')} ${safeText(branch)}` : ''} ${chalk.gray('·')} `;
    const where = cutStart(safeText(rootShown), Math.max(10, filesInnerW - stringWidth(label) - stringWidth(totals) - stringWidth(onMachine(v.machine)) - 3));
    const title = spread(`${label}${where}${chalk.gray(onMachine(v.machine))}`, `${totals} `, filesInnerW);
    changesPane = (
      <Box flexDirection="column" width={rightW} height={mainH} borderStyle="round" borderColor={focused ? 'cyan' : 'gray'}>
        <Text>{title}</Text>
        <Box flexDirection="row" height={filesBodyH}>
          {listW > 0 && (
            <Box width={listW} height={filesBodyH} overflow="hidden">
              <Text>{listLines.join('\n')}</Text>
            </Box>
          )}
          {listW > 0 && showDiff && (
            <Box width={1} height={filesBodyH} overflow="hidden">
              <Text color="gray">{Array.from({ length: filesBodyH }, () => '│').join('\n')}</Text>
            </Box>
          )}
          {showDiff && (
            <Box width={diffW} height={filesBodyH} overflow="hidden">
              <Text>{diffLines.slice(0, filesBodyH).join('\n')}</Text>
            </Box>
          )}
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={cols} height={rows - 1}>
      <Box flexDirection="row" height={mainH}>
        {sidebarW > 0 && (
          <Box flexDirection="column" width={sidebarW} borderStyle="round" borderColor={mode === 'sidebar' ? 'cyan' : 'gray'} paddingX={1}>
            {sideLines.slice(sideFrom, sideFrom + sideListH).map((l) => {
              if (l.item === undefined) {
                return (
                  <Text key={l.key} wrap="truncate">
                    {l.text}
                  </Text>
                );
              }
              const it = sideItems[l.item]!;
              const isCurrent = it.key === currentKey;
              const waiting = it.term?.waiting === true;
              const ended = it.term?.status === 'exited' && !waiting;
              const label = truncate(ended ? `${it.label} (ended)` : it.label, sidebarW - 7);
              // What the terminal's programs report: ◌ working, ! waiting for you, ✓ done, ✗ failed.
              const act = it.term ? activityOf(it.term) : undefined;
              // ◌ also marks chats with a reply being written in the background.
              // ↻ marks a terminal that came back after a restart and waits to run again.
              const mark = isCurrent ? '●' : it.kind === 'chat' && busyChats.has(it.id!) ? '◌' : waiting ? WAITING_MARK : act ? ACTIVITY_MARK[act.state] : ' ';
              const text = `${mark} ${label}`;
              if (mode === 'sidebar' && l.item === sidebarIndex) return <Text key={l.key} inverse wrap="truncate">{text}</Text>;
              const color =
                it.kind === 'new-chat' || it.kind === 'new-terminal' || waiting
                  ? 'cyan'
                  : act?.state === 'blocked'
                    ? 'yellow'
                    : act?.state === 'error'
                      ? 'red'
                      : act?.state === 'done'
                        ? 'green'
                        : isCurrent
                          ? 'white'
                          : 'gray';
              return (
                <Text key={l.key} wrap="truncate" color={color}>
                  {text}
                </Text>
              );
            })}
          </Box>
        )}
        {termPane ?? filesPane ?? changesPane ?? (
        <Box flexDirection="column" width={rightW}>
          <Box flexDirection="column" height={chatBoxH} borderStyle="round" borderColor="gray" paddingX={1}>
            <Text>{header}</Text>
            <Box flexDirection="column" height={chatInnerH} overflow="hidden">
              {panel}
            </Box>
          </Box>
          {notice && (
            <Text color={notice.tone === 'error' ? 'red' : notice.tone === 'ok' ? 'green' : 'yellow'}>{noticeLines.join('\n')}</Text>
          )}
          <Box borderStyle="round" borderColor={mode === 'input' ? 'cyan' : 'gray'} paddingX={1} height={inputBoxH}>
            <Text color="cyan">{'› '}</Text>
            <Box flexGrow={1}>
            <TextInput
              value={input}
              onChange={setInput}
              onSubmit={onSubmit}
              focus={mode === 'input'}
              width={innerW - 2}
              maxLines={5}
              placeholder={
                configured && look
                  ? `Message ${look.name}… (/ for commands)`
                  : curExt
                    ? `Type ${setupCommand(curExt)} to get started`
                    : extensions.length
                      ? 'Press ctrl+p to pick a model'
                      : 'Add an AI model with /extensions to get started'
              }
            />
            </Box>
          </Box>
        </Box>
        )}
      </Box>
      <Text>{spread(` ${statusLeft}`, `${termView ? chalk.gray(termStatus) : filesView ? filesStatus : statusRight} `, cols)}</Text>
    </Box>
  );
}
