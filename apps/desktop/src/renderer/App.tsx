// The window: what is on screen, kept in step with the chat service and
// diptych-core through the main process.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Preview } from '@diptych/client/files/browser.js';
import type { DiffView } from '@diptych/client/files/changes.js';
import type { TermRef } from '@diptych/client/terminal/link.js';
import type { AttachmentInput, Chat, ChatSummary, ExtensionInfo, Settings } from '@diptych/protocol/types.js';
import type { CoreAbsent, FilesAction, FilesKind, FilesState, SettingsShown, TermGroup, Tone } from '../shared/api.js';
import { api } from './api.js';
import { ActivityBar, type Activity } from './ActivityBar.js';
import { ChangesPane } from './ChangesPane.js';
import { ChatView } from './ChatView.js';
import { FilesPane } from './FilesPane.js';
import { Home, NoTerminal } from './Home.js';
import { Logo, PanelIcon, ToneIcon } from './icons.js';
import { applyDelta, draftChat, withChat } from './chats.js';
import { Sidebar, type CoreSetup } from './Sidebar.js';
import { TerminalView } from './TerminalView.js';
import { BarSlot } from './titlebar.js';
import { useSidebarHidden, useTheme } from './theme.js';

/** A section's page; the terminal section's shows the terminal open in it, if one is. */
type MainView = { kind: 'home' } | { kind: 'chat' } | { kind: 'terminal'; ref: TermRef | null };
/** The file view goes back to where it was opened from. It belongs to the terminal section. */
type View = MainView | { kind: 'files'; back: MainView };

const activityOf = (v: View): Activity => (v.kind === 'files' ? 'terminal' : v.kind);
/** The file view, with the last preview or diff kept, since those are sent only when they change. */
interface FilesShown {
  state: FilesState;
  preview: Preview | null;
  diff: DiffView | null;
}

function mergeFiles(prev: FilesShown | null, s: FilesState): FilesShown {
  const same = prev?.state.kind === s.kind && prev.state.id === s.id;
  if (s.kind === 'tree') return { state: s, preview: s.previewChanged ? s.preview : same ? (prev?.preview ?? null) : null, diff: null };
  return { state: s, preview: null, diff: s.diffChanged ? s.diff : same ? (prev?.diff ?? null) : null };
}
type Boot = { kind: 'starting' } | { kind: 'ready' } | { kind: 'failed'; message: string };
interface Notice {
  id: number;
  text: string;
  tone: Tone;
}
interface Stream {
  chatId: string;
  index: number;
  seq: number;
}

/** The terminal's size before it is drawn, for starting a program. */
const START_SIZE = { cols: 120, rows: 32 };

export function App() {
  const [boot, setBoot] = useState<Boot>({ kind: 'starting' });
  // The views put their bars in the window's top row.
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null);
  const [theme, setTheme] = useTheme();
  const [sideHidden, setSideHidden] = useSidebarHidden();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [extensions, setExtensions] = useState<ExtensionInfo[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [busyChats, setBusyChats] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState<Chat>(draftChat);
  const [streamingIndex, setStreamingIndex] = useState<number | undefined>(undefined);
  const [connected, setConnected] = useState(true);
  const [groups, setGroups] = useState<TermGroup[]>([]);
  const [coreMissing, setCoreMissing] = useState<CoreAbsent | null>(null);
  const [coreSetup, setCoreSetup] = useState<CoreSetup>({ busy: false });
  const coreMissingRef = useRef(coreMissing);
  coreMissingRef.current = coreMissing;
  const [view, setView] = useState<View>({ kind: 'home' });
  // The terminal last shown, for coming back to the terminal section.
  const lastTerm = useRef<TermRef | null>(null);
  const [files, setFiles] = useState<FilesShown | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  // Where the settings sit over this page, while they are open.
  const [settingsAt, setSettingsAt] = useState<SettingsShown | null>(null);
  useEffect(() => api.onSettings(setSettingsAt), []);
  const currentIdRef = useRef(current.id);
  const streamRef = useRef<Stream | null>(null);
  const noticeId = useRef(0);

  const notify = useCallback((text: string, tone: Tone = 'info') => {
    const id = ++noticeId.current;
    setNotices((list) => [...list.slice(-3), { id, text, tone }]);
    setTimeout(() => setNotices((list) => list.filter((n) => n.id !== id)), tone === 'error' ? 10000 : 6000);
  }, []);

  /** Whether diptych-core is there; once it is, its terminals are shown. */
  const checkCore = useCallback(async () => {
    const why = await api.terminals.missing().catch(() => coreMissingRef.current);
    setCoreMissing(why);
    if (why) return;
    // The window may have been opened again: start from what is known, then look again.
    void api.terminals.list().then(setGroups, () => undefined);
    api.terminals.refresh();
  }, []);

  const installCore = useCallback(async () => {
    setCoreSetup({ busy: true });
    try {
      const said = await api.terminals.installCore();
      setCoreSetup({ busy: false });
      notify(said, 'ok');
      await checkCore();
    } catch (err) {
      setCoreSetup({ busy: false, error: (err as Error).message });
    }
  }, [checkCore, notify]);

  /** Puts a chat on screen, with the position of its reply if one is being written. */
  const showChat = useCallback((chat: Chat, streaming?: { index: number; seq: number }) => {
    currentIdRef.current = chat.id;
    streamRef.current = streaming ? { chatId: chat.id, index: streaming.index, seq: streaming.seq } : null;
    setStreamingIndex(streaming?.index);
    setCurrent(chat);
    setView({ kind: 'chat' });
  }, []);

  /** Loads the chat again from the service, for when an update was missed. */
  const resync = useCallback(
    (id: string) => {
      api.chat.call('chat.get', { id }).then(
        (snap) => {
          if (currentIdRef.current === id) showChat(snap.chat, snap.streaming);
        },
        () => undefined,
      );
    },
    [showChat],
  );

  const load = useCallback(async () => {
    setBoot({ kind: 'starting' });
    try {
      const st = await api.chat.call('state.get', {});
      setSettings(st.settings);
      setExtensions(st.extensions);
      setChats(st.chats);
      setBusyChats(new Set(st.streaming));
      setBoot({ kind: 'ready' });
      if (st.warnings.length) notify(st.warnings.join(' '), 'error');
    } catch (err) {
      setBoot({ kind: 'failed', message: (err as Error).message });
    }
  }, [notify]);

  // ---------- Chat service ----------
  useEffect(() => {
    void load();
    const offs = [
      api.chat.onEvent((e) => {
        if (e.event === 'chat.updated') {
          const { chat, streaming } = e.params;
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
        } else if (e.event === 'chat.delta') {
          const d = e.params;
          const s = streamRef.current;
          if (!s || s.chatId !== d.chatId || d.seq <= s.seq) return;
          if (d.seq !== s.seq + 1) return resync(d.chatId);
          s.seq = d.seq;
          setCurrent((c) => (c.id === d.chatId ? applyDelta(c, d) : c));
        } else if (e.event === 'chat.deleted') {
          const { id } = e.params;
          setChats((list) => list.filter((c) => c.id !== id));
          if (id === currentIdRef.current) {
            const fresh = draftChat();
            currentIdRef.current = fresh.id;
            streamRef.current = null;
            setStreamingIndex(undefined);
            setCurrent(fresh);
          }
        } else if (e.event === 'settings.updated') setSettings(e.params.settings);
        else if (e.event === 'extensions.updated') setExtensions(e.params.extensions);
        else if (e.event === 'warning') notify(e.params.message, 'error');
      }),
      api.chat.onStatus((status) => {
        if (status === 'lost') {
          setConnected(false);
          notify('Lost the connection to the Diptych service. Reconnecting…', 'error');
          return;
        }
        setConnected(true);
        api.chat.call('state.get', {}).then((st) => {
          setSettings(st.settings);
          setExtensions(st.extensions);
          setChats(st.chats);
          setBusyChats(new Set(st.streaming));
          notify(st.warnings.length ? st.warnings.join(' ') : 'Reconnected to the Diptych service.', st.warnings.length ? 'error' : 'ok');
          const id = currentIdRef.current;
          if (st.chats.some((c) => c.id === id)) resync(id);
          else {
            streamRef.current = null;
            setStreamingIndex(undefined);
          }
        }, () => undefined);
      }),
      api.onNotice((n) => notify(n.text, n.tone)),
    ];
    return () => offs.forEach((off) => off());
  }, [load, notify, resync]);

  // ---------- Terminals ----------
  useEffect(() => {
    const offs = [
      api.terminals.onList(setGroups),
      api.terminals.onShow((ref) => setView({ kind: 'terminal', ref })),
      // Every state comes this way, a newly opened view's too, in the order it was sent.
      api.files.onState((s) => {
        if (!s) {
          setFiles(null);
          setView((v) => (v.kind === 'files' ? v.back : v));
          return;
        }
        setFiles((prev) => mergeFiles(prev, s));
      }),
      api.terminals.onInstall((p) => setCoreSetup((s) => (s.busy ? { ...s, progress: p } : s))),
    ];
    void checkCore();
    const onFocus = () => {
      // diptych-core may have been installed elsewhere in the meantime.
      if (coreMissingRef.current) void checkCore();
      else api.terminals.refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      offs.forEach((off) => off());
      window.removeEventListener('focus', onFocus);
    };
  }, [checkCore]);

  const newChat = useCallback(() => {
    const fresh = draftChat();
    showChat(fresh);
  }, [showChat]);

  const openChat = useCallback(
    (id: string) => {
      if (id === currentIdRef.current) {
        setView({ kind: 'chat' });
        return;
      }
      api.chat.call('chat.get', { id }).then(
        (snap) => showChat(snap.chat, snap.streaming),
        (err: Error) => notify(err.message, 'error'),
      );
    },
    [notify, showChat],
  );

  const deleteChat = useCallback(
    (id: string) => {
      api.chat.call('chat.delete', { id }).catch((err: Error) => notify(err.message, 'error'));
    },
    [notify],
  );

  const send = useCallback(
    async (text: string, attachments?: AttachmentInput[]): Promise<boolean> => {
      try {
        await api.chat.call('chat.send', attachments?.length ? { chatId: current.id, text, attachments } : { chatId: current.id, text });
        return true;
      } catch (err) {
        notify((err as Error).message, 'error');
        return false;
      }
    },
    [current.id, notify],
  );

  const stop = useCallback(() => {
    api.chat.call('chat.stop', { chatId: current.id }).catch(() => undefined);
  }, [current.id]);

  const newTerm = useCallback(
    async (machine: string | undefined) => {
      try {
        const ref = await api.terminals.create(machine, START_SIZE.cols, START_SIZE.rows);
        setView({ kind: 'terminal', ref });
      } catch (err) {
        notify((err as Error).message, 'error');
      }
    },
    [notify],
  );

  // Ctrl+N (⌘N on macOS) starts a chat, Ctrl+, opens the settings. A terminal with the keys keeps them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = api.platform === 'darwin' ? e.metaKey : e.ctrlKey;
      if (!mod || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        newChat();
      } else if (e.key === ',') {
        e.preventDefault();
        api.openSettings();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [newChat]);

  // Esc closes the settings, should this page have the keys while they are open.
  useEffect(() => {
    if (!settingsAt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      api.closeSettings();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsAt]);

  // ---------- Files and changes ----------
  const openFiles = useCallback(
    async (kind: FilesKind, machine: string | undefined, where?: string, select?: string) => {
      try {
        const s = await api.files.open(kind, machine, where, select);
        if (s) setView((v) => (v.kind === 'files' ? v : { kind: 'files', back: v }));
      } catch (err) {
        notify((err as Error).message, 'error');
      }
    },
    [notify],
  );
  const closeFiles = useCallback(() => setView((v) => (v.kind === 'files' ? v.back : v)), []);
  const filesAct = useCallback((action: FilesAction) => void api.files.act(action).catch((err: Error) => notify(err.message, 'error')), [notify]);
  const filesSelect = useCallback((path: string) => void api.files.select(path).catch((err: Error) => notify(err.message, 'error')), [notify]);
  const filesToggle = useCallback((path: string) => void api.files.toggle(path).catch((err: Error) => notify(err.message, 'error')), [notify]);
  // Leaving the file view stops it: nothing is watched for a view no one sees.
  const filesShown = view.kind === 'files';
  useEffect(() => {
    if (filesShown) return;
    api.files.close();
    setFiles(null);
  }, [filesShown]);

  const shownTerm = view.kind === 'terminal' ? view.ref : null;
  const shownInfo = shownTerm ? groups.find((g) => g.machine === shownTerm.machine)?.terminals.find((t) => t.id === shownTerm.id) : undefined;
  if (shownTerm) lastTerm.current = shownTerm;
  const activity = activityOf(view);
  const sideShown = activity !== 'home' && !sideHidden;

  /** A section from the strip on the left; the open one again shows or hides its list. */
  const pick = (a: Activity) => {
    if (a === activity && a !== 'home') {
      setSideHidden(!sideHidden);
      return;
    }
    if (a !== 'home') setSideHidden(false);
    if (a === 'home') setView({ kind: 'home' });
    else if (a === 'chat') setView({ kind: 'chat' });
    else {
      const last = lastTerm.current;
      const known = last && groups.some((g) => g.machine === last.machine && g.terminals.some((t) => t.id === last.id));
      setView({ kind: 'terminal', ref: known ? last : null });
    }
  };

  if (boot.kind !== 'ready' || !settings) {
    return (
      <div className="boot">
        <div className="window-drag" />
        <div className="boot-card">
          <div className="logo-tile">
            <Logo size={30} />
          </div>
          {boot.kind === 'failed' ? (
            <>
              <h1>Diptych could not start</h1>
              <p>{boot.message}</p>
              <button type="button" className="primary" onClick={() => void load()}>
                Try again
              </button>
            </>
          ) : (
            <p className="muted">Starting the Diptych service…</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`app${sideShown ? '' : ' side-hidden'}`}>
      <header className="titlebar">
        <div className="tb-side">
          <span className="tb-logo">
            <Logo />
          </span>
          {sideShown ? (
            <>
              <span className="brand-name">Diptych</span>
              <button type="button" className="icon side-toggle" onClick={() => setSideHidden(true)} title="Hide the sidebar" aria-label="Hide the sidebar">
                <PanelIcon />
              </button>
            </>
          ) : activity !== 'home' ? (
            <button type="button" className="icon side-show" onClick={() => setSideHidden(false)} title="Show the sidebar" aria-label="Show the sidebar">
              <PanelIcon />
            </button>
          ) : null}
        </div>
        <div className="tb-main" ref={setBarSlot} />
      </header>
      <ActivityBar activity={activity} onPick={pick} />
      <BarSlot.Provider value={barSlot}>
        {sideShown ? (
          <Sidebar
            activity={activity === 'chat' ? 'chat' : 'terminal'}
            groups={groups}
            coreMissing={coreMissing}
            coreSetup={coreSetup}
            onInstallCore={() => void installCore()}
            chats={chats}
            busyChats={busyChats}
            shownTerm={shownTerm}
            currentChatId={view.kind === 'chat' ? current.id : null}
            theme={theme}
            onTheme={setTheme}
            onNewChat={newChat}
            onOpenChat={openChat}
            onDeleteChat={deleteChat}
            onNewTerm={(m) => void newTerm(m)}
            onOpenTerm={(ref) => setView({ kind: 'terminal', ref })}
            onOpenFiles={(kind, machine, where) => void openFiles(kind, machine, where)}
          />
        ) : null}
        {view.kind === 'files' && files ? (
          files.state.kind === 'tree' ? (
            <FilesPane state={files.state} preview={files.preview} onAct={filesAct} onSelect={filesSelect} onToggle={filesToggle} onClose={closeFiles} />
          ) : (
            <ChangesPane state={files.state} diff={files.diff} onAct={filesAct} onSelect={filesSelect} onClose={closeFiles} />
          )
        ) : shownTerm ? (
          <TerminalView
            termRef={shownTerm}
            info={shownInfo}
            theme={theme}
            onNotice={notify}
            onClosed={() => setView({ kind: 'terminal', ref: null })}
            onOpenFiles={(kind) => void openFiles(kind, shownTerm.machine, shownInfo?.cwd)}
          />
        ) : view.kind === 'terminal' ? (
          <NoTerminal coreMissing={coreMissing} onNewTerm={() => void newTerm(undefined)} />
        ) : view.kind === 'home' ? (
          <Home
            settings={settings}
            extensions={extensions}
            chats={chats}
            busyChats={busyChats}
            groups={groups}
            coreMissing={coreMissing}
            onPick={pick}
            onNewChat={newChat}
            onOpenChat={openChat}
            onNewTerm={() => void newTerm(undefined)}
            onOpenTerm={(ref) => setView({ kind: 'terminal', ref })}
            onOpenFiles={() => void openFiles('tree', undefined)}
          />
        ) : (
          <ChatView chat={current} streamingIndex={streamingIndex} settings={settings} extensions={extensions} connected={connected} onSend={send} onStop={stop} onNotice={notify} />
        )}
      </BarSlot.Provider>
      <div className="notices" aria-live="polite">
        {notices.map((n) => (
          <div key={n.id} className={`notice ${n.tone}`}>
            <ToneIcon tone={n.tone} />
            <span className="notice-text">{n.text}</span>
          </div>
        ))}
      </div>
      {settingsAt ? (
        // The settings are drawn over this, in a page of their own; this dims the rest and closes them when clicked.
        <div
          className="scrim"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) api.closeSettings();
          }}
        >
          <div className="scrim-drag" />
          <div className="scrim-card" style={{ left: settingsAt.x, top: settingsAt.y, width: settingsAt.width, height: settingsAt.height, borderRadius: `${settingsAt.radius.top}px ${settingsAt.radius.top}px ${settingsAt.radius.bottom}px ${settingsAt.radius.bottom}px` }} />
        </div>
      ) : null}
    </div>
  );
}
