// What the window may ask of the main process, and what it hears back. The
// window has no Node: it reaches the chat service and diptych-core only
// through this, and the main process checks every request.
import type { Events, Methods } from '@diptych/protocol/rpc.js';
import type { ExtensionInfo, Settings, SettingsPatch, UsageSummary } from '@diptych/protocol/types.js';
import type { LinkState, Term, TermRef } from '@diptych/client/terminal/link.js';
import type { Preview } from '@diptych/client/files/browser.js';
import type { DiffView } from '@diptych/client/files/changes.js';
import type { Change } from '@diptych/client/files/git.js';
import type { Row, Sep } from '@diptych/client/files/tree.js';

/** Lines of a terminal's history the window keeps, and asks diptych-core for when it shows one. */
export const HISTORY_LINES = 10_000;

/** Chat service methods the window may call. Keys, sign-in and stopping the service are not among them. */
export const CHAT_METHODS = ['state.get', 'chat.list', 'chat.get', 'chat.send', 'chat.attachment', 'chat.stop', 'chat.delete', 'settings.set', 'models.list', 'usage.summary'] as const;
export type ChatMethod = (typeof CHAT_METHODS)[number];

/** Chat service events passed on to the window. */
export const CHAT_EVENTS = ['chat.updated', 'chat.delta', 'chat.deleted', 'settings.updated', 'extensions.updated', 'warning'] as const;
export type ChatEventName = (typeof CHAT_EVENTS)[number];
export type ChatEvent = { [E in ChatEventName]: { event: E; params: Events[E] } }[ChatEventName];

export type Tone = 'info' | 'ok' | 'error';

/** The terminals of this computer or of one machine. */
export interface TermGroup {
  /** Undefined for this computer. */
  machine?: string;
  state: LinkState;
  /** Why the machine could not be reached. */
  error?: string;
  terminals: Term[];
}

export type AttachResult =
  | { state: 'running'; info: Term }
  | { state: 'ended'; info: Term; exitCode: number | null }
  /** It came back after a restart and runs nothing until it is resumed: there is no screen to show. */
  | { state: 'waiting'; info: Term };

/** What happens in the terminal on screen. `seq` is the number the window gave when it asked to see it. */
export type TermEvent =
  | { kind: 'data'; seq: number; data: Uint8Array }
  | { kind: 'exit'; seq: number; exitCode: number | null }
  | { kind: 'lost'; seq: number }
  | { kind: 'closed'; seq: number };

/** A folder tree, or what changed in a git repository. */
export type FilesKind = 'tree' | 'changes';

/** What the keys do in the file view. `parent`: up a folder. `switch`: from the tree to the changes, or back. */
export const FILES_ACTIONS = ['up', 'down', 'pageUp', 'pageDown', 'first', 'last', 'left', 'right', 'enter', 'refresh', 'parent', 'switch'] as const;
export type FilesAction = (typeof FILES_ACTIONS)[number];

interface FilesBase {
  /** A new number for each view opened. */
  id: number;
  /** Undefined for this computer. */
  machine?: string;
  root: string;
  /** The root as people know it: the home folder here as `~`. */
  label: string;
  sep: Sep;
  /** Changes are heard as they happen; otherwise only a refresh, or a look every few seconds, shows them. */
  watching: boolean;
}

/** The file view as it is now. Text in it comes from files and git: show it with safeText. */
export type FilesState =
  | (FilesBase & {
      kind: 'tree';
      rows: Row[];
      selected?: string;
      /** There is a folder above the root. */
      parent: boolean;
      /** The preview is sent only when it changed; otherwise the last one stands. */
      previewChanged: boolean;
      preview: Preview | null;
    })
  | (FilesBase & {
      kind: 'changes';
      branch?: string;
      /** The commit checked out; undefined before the first commit. */
      head?: string;
      changes: Change[];
      truncated: boolean;
      /** Git answered at least once. */
      loaded: boolean;
      error?: string;
      selected?: string;
      /** The diff is sent only when it changed; otherwise the last one stands. */
      diffChanged: boolean;
      diff: DiffView | null;
    });

/** Why there are no terminals: diptych-core is not on this computer. */
export interface CoreAbsent {
  /** What to tell the user. */
  message: string;
  /** The app can install it from its latest release. */
  canInstall: boolean;
  /** Where it goes. */
  folder: string;
  /** The command that installs it from a terminal. */
  command: string;
  /** A page on installing it by hand. */
  guide: string;
}

/** How far installing diptych-core got. */
export interface InstallProgress {
  received: number;
  /** Bytes in all, when known. */
  total?: number;
}

/** The colors a window is drawn in. */
export type WindowTheme = 'light' | 'dark';

/** How tall the window's top row is: the system's window buttons fit it. */
export const TITLEBAR_HEIGHT = 46;

/** The settings window's pages. */
export const SETTINGS_PAGES = ['overview', 'accounts', 'costs', 'chats', 'appearance'] as const;
export type SettingsPageId = (typeof SETTINGS_PAGES)[number];

/** Where the settings sit over the main window's page, while they are open. */
export interface SettingsShown {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Their corners at the top and at the bottom. */
  radius: { top: number; bottom: number };
}

export interface DiptychApi {
  platform: string;
  /** Set for automated checks: the terminal is drawn so its text can be read. */
  testing: boolean;
  chat: {
    call<M extends ChatMethod>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']>;
    onEvent(fn: (e: ChatEvent) => void): () => void;
    /** The connection to the service was lost, or is back. */
    onStatus(fn: (status: 'lost' | 'back') => void): () => void;
  };
  terminals: {
    /** Why there are no terminals, when diptych-core is not installed. Looks for it again. */
    missing(): Promise<CoreAbsent | null>;
    /** Installs diptych-core from its latest release. Resolves to what to tell the user. */
    installCore(): Promise<string>;
    onInstall(fn: (p: InstallProgress) => void): () => void;
    /** The terminals as known now; changes come through onList. */
    list(): Promise<TermGroup[]>;
    onList(fn: (groups: TermGroup[]) => void): () => void;
    refresh(): void;
    create(machine: string | undefined, cols: number, rows: number): Promise<TermRef>;
    attach(seq: number, ref: TermRef, cols: number, rows: number): Promise<AttachResult>;
    onEvent(fn: (e: TermEvent) => void): () => void;
    /** Key presses and pasted text; `binary` for bytes that are not UTF-8 (some mouse reports). */
    input(data: string, binary?: boolean): void;
    resize(cols: number, rows: number): void;
    detach(): void;
    kill(ref: TermRef): Promise<void>;
    resume(ref: TermRef, shell: boolean): Promise<void>;
    /** A notification about a terminal was clicked: show it. */
    onShow(fn: (ref: TermRef) => void): () => void;
  };
  /** Files and changes: they are only read, never written. */
  files: {
    /** `where`: a folder, from the home folder when relative; the home folder when left out. `select`: an absolute path to start on. */
    open(kind: FilesKind, machine: string | undefined, where?: string, select?: string): Promise<FilesState | null>;
    /** The view as it changes; null once it is closed. */
    onState(fn: (state: FilesState | null) => void): () => void;
    select(path: string): Promise<void>;
    /** Opens or closes a folder of the tree. */
    toggle(path: string): Promise<void>;
    act(action: FilesAction): Promise<void>;
    close(): void;
  };
  onNotice(fn: (notice: { text: string; tone: Tone }) => void): () => void;
  /** Opens a web link in the browser. */
  openLink(url: string): void;
  copy(text: string): void;
  /** Opens the settings, where keys and sign-in live, at `page` when given. */
  openSettings(page?: SettingsPageId): void;
  closeSettings(): void;
  /** The settings opened (where they are) or closed (null). */
  onSettings(fn: (shown: SettingsShown | null) => void): () => void;
  /** Draws the system's window buttons in the page's colors. */
  setWindowTheme(theme: WindowTheme): void;
}

/** What the settings window may change besides keys and sign-in. */
export type PreferencesPatch = Pick<SettingsPatch, 'systemPrompt' | 'effort' | 'currency' | 'budget'>;

export interface AccountsState {
  /** The extensions added: what each is and whether it is set up. No keys. */
  extensions: ExtensionInfo[];
  settings: Settings;
  /** The extension whose sign-in is waiting for the browser, if any. */
  signingIn: string | null;
  /** The app's version. */
  version: string;
}

/** How a sign-in ended. */
export interface SignInResult {
  ok: boolean;
  /** What to tell the user. */
  message: string;
}

/**
 * The settings window's own way to the main process, separate from the main
 * window's: keys and sign-in are reachable only from here, a page that shows
 * nothing from chats, terminals or other machines.
 */
export interface SettingsApi {
  platform: string;
  state(): Promise<AccountsState>;
  onState(fn: (state: AccountsState) => void): () => void;
  /** The app asked for a page of the window, already open. */
  onPage(fn: (page: SettingsPageId) => void): () => void;
  /** Saves a key. It goes to the service once and is never sent back. Answers with what to tell the user. */
  setKey(extension: string, key: string): Promise<string>;
  signIn(extension: string): Promise<SignInResult>;
  cancelSignIn(): Promise<void>;
  signOut(extension: string): Promise<string>;
  save(patch: PreferencesPatch): Promise<Settings>;
  /** Tokens, replies and costs by day and model, counted from saved chats. No text. */
  usage(): Promise<UsageSummary>;
  openLink(url: string): void;
  /** Closes the settings. */
  close(): void;
}
